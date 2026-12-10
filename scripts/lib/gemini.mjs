// Gemini Interactions API 的最小客户端（无第三方依赖）
// 文档：https://ai.google.dev/api/interactions-api
import { sleep } from './util.mjs';

const ENDPOINT = process.env.GEMINI_ENDPOINT || 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';

export async function generateJson({ apiKey, model, system, input, schema, thinkingLevel, deadline = Infinity }) {
  const body = {
    model,
    input,
    system_instruction: system,
    // "off" 表示不传思考参数（例如 gemini-2.5-flash-lite 默认不思考，也不支持 minimal）
    generation_config: thinkingLevel && thinkingLevel !== 'off' ? { thinking_level: thinkingLevel } : {},
    response_format: { type: 'text', mime_type: 'application/json', schema },
    store: false, // 不在服务端保存对话
  };

  let lastErr;
  const MAX_ATTEMPTS = 3;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let res, json;
    const t0 = Date.now();
    // 硬性截止：到点就不再发请求，交给调用方保存进度（避免整个任务被 GitHub 强制终止、结果全丢）
    const left = deadline - t0;
    if (left < 15_000) throw Object.assign(new Error('已到本次运行的截止时间'), { transient: true, deadline: true });
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Api-Revision': API_REVISION,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.min(90_000, left)),
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 60_000) : 2 ** attempt * 5000;
        lastErr = new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
        console.warn(`  ↻ [${model}] ${lastErr.message.slice(0, 140)}（${attempt + 1}/${MAX_ATTEMPTS}）`);
        if (attempt < MAX_ATTEMPTS - 1) await sleep(Math.min(wait, Math.max(0, deadline - Date.now() - 15_000)));
        continue;
      }
      if (!res.ok) {
        const msg = (await res.text()).slice(0, 500);
        // 404 / "model not found / no longer available"：这个模型用不了，调用方应换模型而不是重试
        const modelUnavailable = res.status === 404 || /model[\s\S]{0,80}(not found|no longer available|not supported)/i.test(msg);
        throw Object.assign(new Error(`Gemini HTTP ${res.status}: ${msg}`), { fatal: true, modelUnavailable });
      }
      json = await res.json();
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e;
      console.warn(`  ↻ [${model}] 请求异常（${Math.round((Date.now() - t0) / 1000)}s）：${String(e.message || e).slice(0, 140)}（${attempt + 1}/${MAX_ATTEMPTS}）`);
      if (attempt < MAX_ATTEMPTS - 1) await sleep(2 ** attempt * 3000);
      continue;
    }
    const text = (json.steps || [])
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content || [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('');
    const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
    const usage = json.usage || {};
    return {
      data: JSON.parse(cleaned),
      usage: {
        input: usage.total_input_tokens || 0,
        output: usage.total_output_tokens || 0,
        thought: usage.total_thought_tokens || 0,
        cached: usage.total_cached_tokens || 0,
      },
    };
  }
  // 重试用尽仍是 429 / 5xx / 网络错误：属于服务端临时问题，调用方可以换模型或下次再试
  lastErr.transient = true;
  throw lastErr;
}
