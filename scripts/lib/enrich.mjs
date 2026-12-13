// 用 AI 把抓到的原始条目整理成中文资讯：筛选、分类、写标题摘要、识别"额度重置"
import { generateJson as geminiJson } from './gemini.mjs';
import { generateJson as deepseekJson } from './deepseek.mjs';
import { truncate } from './util.mjs';

/** 按模型名选择服务商：deepseek-* 走 DeepSeek，其余走 Gemini */
export const providerOf = (model) => (model.startsWith('deepseek') ? 'deepseek' : 'gemini');

// 五个分类：模型发布 / 功能更新 / 额度与价格 / 官方动态 / 服务状态
export const CATEGORIES = ['model', 'feature', 'quota', 'statement', 'status'];
export const VENDORS = [
  'OpenAI', 'Anthropic', 'Google', 'DeepSeek', 'Qwen', 'Mistral',
  'Moonshot', 'Zhipu', 'MiniMax', 'xAI', 'Meta', 'Other',
];

const SYSTEM = `你是一个面向中文读者的 AI 行业资讯编辑，负责整理各大 AI 厂商的官方动态。
你会收到一个 JSON 数组，每个元素是一条抓取到的原始信息（i 是编号）。对每一条输出一个结果，规则如下：

keep（是否收录）：
- 与 AI / 大模型 / AI 产品无关的内容 → false
- 招聘、活动报名、纯营销软文、客户案例 → false
- 软件版本更新（Claude Code、Codex CLI、Gemini CLI 等的 release）：更新说明里有新增功能、新命令、新选项、新设置（Added / New / 新增 / 支持）→ keep=true，importance 给 2（小更新）；只有 bug 修复、性能改进，或更新说明为空、只有版本号 → false
- community=true 的社区来源：只有实用技巧/教程，或明确提到厂商重置了用户额度时才收录，其余一律 false
- 模型上架类（OpenRouter / Hugging Face）：主流厂商的新模型 → true；量化版、微调小变体、非文本主线的小工具 → false
- categoryHint 为 status 的条目（官方状态页的故障记录）一律 keep=true

category（只能从这五类里选）：
- model：新模型发布、新版本、开源权重、模型上架
- feature：产品 / API / 客户端的新功能与版本更新
- quota：额度、速率限制、价格、套餐的变化（免费额度调整、降价涨价、额度上调、新套餐等）
- statement：公司公告、官方观点、研究成果、政策、合作、人事、教程与使用技巧
- status：服务故障与恢复；categoryHint 为 status 的条目一律归此类，titleZh 写成"某产品 + 出了什么问题"，summaryZh 说明影响范围和当前是否已恢复

titleZh：不超过 30 个汉字的中文标题，直接点明发生了什么。模型名、产品名、版本号保留英文原文。
summaryZh：2–4 句、80–200 个汉字，让读者不点原文也能明白具体内容。尽量写清：
  1）具体发布/更新了什么：功能点、模型名、关键数字（价格、上下文长度、基准成绩、额度、版本号）；
  2）谁能用、从什么时候、在哪里用（哪些套餐/地区/平台、是否测试版）；
  3）对用户的实际影响或用法。
  不要写"提升体验""更加强大"这类空话；软件版本更新要列出 2–3 个最重要的变化。
  只能依据输入内容，不得编造输入里没有的数字、日期或功能；输入信息确实很少时可以写短一些。
importance（1–5）：5 = 主流厂商旗舰模型发布、或影响大量用户的额度/价格变化；4 = 重要新功能、重要模型、大范围服务故障；3 = 一般更新；2 = 小更新、局部小故障；1 = 琐碎。
  打分要克制：大部分条目应是 3 分；4 分和 5 分合计一般不超过本批的 20%，5 分只给真正的大事。
vendor：从给定列表中选；不确定时用 vendorHint，仍不确定用 Other。

quotaReset（额度重置识别）：
- 只有当内容明确说厂商"重置了用户的使用额度 / 速率限制 / usage limits / rate limits"时 isReset=true
- 故障报告、额度政策调整、涨价降价、新的套餐 都不算重置；上调 / 翻倍额度或速率上限（如 "raised rate limits"、"doubling the rate limits"）也属于政策调整，不算重置
- 软件更新日志里"修复额度显示/计时的 bug"（例如 "limit reported as reached after it had already reset"）、新增查看额度的功能、/reset 之类的命令，都不算重置
- product 从给定的产品 ID 中选，无法对应时填 none；confidence 为 0–1；evidence 引用原文中的关键句（不超过 120 字），不是重置时填空字符串。`;

function schema(productIds) {
  return {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            i: { type: 'integer' },
            keep: { type: 'boolean' },
            category: { type: 'string', enum: CATEGORIES },
            vendor: { type: 'string', enum: VENDORS },
            titleZh: { type: 'string' },
            summaryZh: { type: 'string' },
            importance: { type: 'integer', minimum: 1, maximum: 5 },
            quotaReset: {
              type: 'object',
              properties: {
                isReset: { type: 'boolean' },
                product: { type: 'string', enum: [...productIds, 'none'] },
                confidence: { type: 'number' },
                evidence: { type: 'string' },
              },
              required: ['isReset', 'product', 'confidence', 'evidence'],
            },
          },
          required: ['i', 'keep', 'category', 'vendor', 'titleZh', 'summaryZh', 'importance', 'quotaReset'],
        },
      },
    },
    required: ['results'],
  };
}

export async function enrichBatch(items, { apiKey, model, thinkingLevel, products, deadline }) {
  const input = JSON.stringify(
    items.map((it, i) => ({
      i,
      source: it.sourceId,
      community: it.community,
      vendorHint: it.vendorHint,
      categoryHint: it.categoryHint,
      title: it.title,
      url: it.url,
      date: it.publishedAt,
      text: it.text,
    })),
  );
  const productText = products.map((p) => `${p.id}（${p.vendor} ${p.name}）`).join('；');
  const generateJson = providerOf(model) === 'deepseek' ? deepseekJson : geminiJson;
  const { data, usage } = await generateJson({
    apiKey,
    model,
    thinkingLevel,
    deadline,
    system: `${SYSTEM}\n\n可选产品 ID：${productText}\n可选 vendor：${VENDORS.join(', ')}`,
    input,
    schema: schema(products.map((p) => p.id)),
  });
  return { results: data.results || [], usage };
}

/**
 * 通用的"带备用模型"调用：按 chain 顺序尝试，拥堵 / 模型不可用就换下一个。
 * 周刊精选等单次调用用这个；批量整理在 run.mjs 里有自己的切换逻辑。
 */
export async function callJsonWithFallback({ chain, keys, levelFor, system, input, schema, deadline }) {
  let lastErr;
  for (const m of chain) {
    const gen = providerOf(m) === 'deepseek' ? deepseekJson : geminiJson;
    try {
      const r = await gen({ apiKey: keys[providerOf(m)], model: m, thinkingLevel: levelFor(m), system, input, schema, deadline });
      return { ...r, model: m };
    } catch (e) {
      lastErr = e;
      if (e.deadline || (!e.transient && !e.modelUnavailable)) throw e;
      console.warn(`⚠ ${m} 不可用，换下一个模型`);
    }
  }
  throw lastErr || new Error('没有可用的模型');
}

/** 不调用 AI 的模拟结果，用于本地调试页面和流程 */
export function mockEnrich(items) {
  return {
    results: items.map((it, i) => {
      const resetLike = /\breset\b/i.test(it.title + it.text) && /\b(limit|usage|quota)/i.test(it.title + it.text);
      return {
        i,
        keep: !it.community || resetLike,
        category: it.categoryHint || 'statement',
        vendor: VENDORS.includes(it.vendorHint) ? it.vendorHint : 'Other',
        titleZh: truncate(it.title, 60),
        summaryZh: truncate((it.text || '').replace(/\s+/g, ' '), 180),
        importance: it.categoryHint === 'model' ? 4 : 3,
        quotaReset: resetLike
          ? { isReset: true, product: 'none', confidence: 0.6, evidence: truncate(it.title, 100) }
          : { isReset: false, product: 'none', confidence: 0, evidence: '' },
      };
    }),
    usage: { input: 0, output: 0, thought: 0, cached: 0 },
  };
}
