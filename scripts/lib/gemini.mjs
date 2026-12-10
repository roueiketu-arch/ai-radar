// Gemini Interactions API 的最小客户端（无第三方依赖）
// 文档：https://ai.google.dev/api/interactions-api
import { sleep } from './util.mjs';

const ENDPOINT = process.env.GEMINI_ENDPOINT || 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';

export async function generateJson({ apiKey, model, system, input, schema, thinkingLevel }) {
  const body = {
    model,
    input,
    system_instruction: system,
    generation_config: thinkingLevel ? { thinking_level: thinkingLevel } : {},
    response_format: { type: 'text', mime_type: 'application/json', schema },
    store: false, // 不在服务端保存对话
  };

  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    let res;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Api-Revision': API_REVISION,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (e) {
      lastErr = e;
      await sleep(2 ** attempt * 3000);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get('retry-after'));
      lastErr = new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 5000);
      continue;
    }
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);

    const json = await res.json();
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
  throw lastErr;
}
