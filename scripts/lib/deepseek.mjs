// DeepSeek 客户端（OpenAI 兼容的 Chat Completions 接口），作为 Gemini 拥堵时的备用
// 文档：https://api-docs.deepseek.com/zh-cn/
// 接口和 gemini.mjs 的 generateJson 保持一致：返回 { data, usage }，错误带 transient / modelUnavailable / deadline 标记
import { sleep } from './util.mjs';

const ENDPOINT = process.env.DEEPSEEK_ENDPOINT || 'https://api.deepseek.com/chat/completions';

/** 把 JSON Schema 转成一份"样例输出"，DeepSeek 的 JSON 模式要求提示词里给出样例 */
function exampleOf(schema) {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.enum) return schema.enum.includes('none') ? 'none' : schema.enum[0]; // 样例别引导模型乱填产品
  switch (schema.type) {
    case 'object':
      return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, v]) => [k, exampleOf(v)]));
    case 'array':
      return [exampleOf(schema.items)];
    case 'integer':
      return schema.minimum ?? 0;
    case 'number':
      return 0;
    case 'boolean':
      return false;
    default:
      return '';
  }
}

export async function generateJson({ apiKey, model, system, input, schema, deadline = Infinity }) {
  const body = {
    model,
    messages: [
      {
        role: 'system',
        content: `${system}\n\n只输出一个 json 对象，不要输出任何其他文字。字段结构和取值范围与下面的样例一致（样例中的值仅示意）：\n${JSON.stringify(exampleOf(schema))}`,
      },
      { role: 'user', content: input },
    ],
    response_format: { type: 'json_object' },
    thinking: { type: 'disabled' }, // 关闭思考模式：整理摘要不需要推理，还能省输出费用
    max_tokens: 8192,
    stream: false,
  };

  let lastErr;
  const MAX_ATTEMPTS = 3;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const t0 = Date.now();
    const left = deadline - t0;
    if (left < 15_000) throw Object.assign(new Error('已到本次运行的截止时间'), { transient: true, deadline: true });
    let res, json;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.min(120_000, left)),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        console.warn(`  ↻ [${model}] ${lastErr.message.slice(0, 140)}（${attempt + 1}/${MAX_ATTEMPTS}）`);
        if (attempt < MAX_ATTEMPTS - 1) await sleep(Math.min(2 ** attempt * 5000, Math.max(0, deadline - Date.now() - 15_000)));
        continue;
      }
      if (!res.ok) {
        const msg = (await res.text()).slice(0, 300);
        // 401 key 错误、402 余额不足：这个备用用不了，交给调用方换模型
        const modelUnavailable = res.status === 401 || res.status === 402 || res.status === 404;
        throw Object.assign(new Error(`DeepSeek HTTP ${res.status}: ${msg}`), { fatal: true, modelUnavailable });
      }
      json = await res.json();
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e;
      console.warn(`  ↻ [${model}] 请求异常（${Math.round((Date.now() - t0) / 1000)}s）：${String(e.message || e).slice(0, 140)}（${attempt + 1}/${MAX_ATTEMPTS}）`);
      if (attempt < MAX_ATTEMPTS - 1) await sleep(Math.min(2 ** attempt * 3000, Math.max(0, deadline - Date.now() - 15_000)));
      continue;
    }
    const content = (json.choices?.[0]?.message?.content || '').trim();
    const u = json.usage || {};
    const usage = {
      input: u.prompt_tokens || 0,
      output: u.completion_tokens || 0,
      thought: 0, // OpenAI 格式的 completion_tokens 已包含推理 token，这里不重复计算
      cached: u.prompt_cache_hit_tokens || 0,
    };
    // 文档提示：JSON 模式偶尔返回空内容，重试一次
    if (!content) {
      lastErr = new Error('DeepSeek 返回了空内容');
      continue;
    }
    return { data: JSON.parse(content.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '')), usage };
  }
  lastErr.transient = true;
  throw lastErr;
}
