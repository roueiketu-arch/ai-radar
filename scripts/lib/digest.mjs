// 周刊：从一段时间的动态里挑出最值得关注的 5 条，写导语和"为什么值得关注"
//   - 滚动精选（近 7 天）：site/data/digest.json，首页右栏用，每 12 小时更新一次
//   - 每周一期：site/data/weekly/<周一日期>.json，周一（北京时间）生成上一周的
import { DAY } from './util.mjs';

const SYSTEM = `你是一份中文 AI 周刊的编辑，读者是重度使用 Claude、Codex、Gemini 等 AI 工具的开发者和创作者。
你会收到一段时间内整理好的 AI 厂商动态（JSON 数组，每条有 id、日期、厂商、分类、重要程度、标题、摘要）。

任务：
1. 挑出最值得关注的 5 条。优先级：重要模型发布 > 影响大量用户的额度 / 价格变化 > 重要功能更新 > 大范围服务故障 > 其他。
   同一件事的多条报道只选一条；尽量覆盖不同厂商。
2. 为每条写 why：一句话说明它为什么值得关注、对读者有什么影响，不超过 40 个汉字。
3. 写 intro：用不超过 80 个汉字概括这段时间的整体动向。
只能依据输入内容，不得编造；id 必须原样使用输入里的 id。`;

const SCHEMA = {
  type: 'object',
  properties: {
    intro: { type: 'string' },
    picks: {
      type: 'array',
      items: { type: 'object', properties: { id: { type: 'string' }, why: { type: 'string' } }, required: ['id', 'why'] },
    },
  },
  required: ['intro', 'picks'],
};

/** 北京时间的周一 00:00（时间戳）和日期字符串 */
export function beijingWeekStart(t) {
  const d = new Date(t + 8 * 3600 * 1000); // 平移到北京时间再取 UTC 字段
  const dow = (d.getUTCDay() + 6) % 7; // 周一 = 0
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow));
  const date = monday.toISOString().slice(0, 10);
  return { date, ts: Date.parse(`${date}T00:00:00+08:00`) };
}

/**
 * 生成一份精选。ai 为 null 时（dry 模式或没有可用模型）按重要程度兜底挑选。
 * @param ai async ({system, input, schema}) => {data, model}
 */
export async function buildDigest({ items, start, end, ai }) {
  const pool = items
    .filter((x) => {
      const t = Date.parse(x.publishedAt);
      return t >= start && t < end && (x.category !== 'status' || x.importance >= 4);
    })
    .sort((a, b) => b.importance - a.importance || b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, 60);
  if (pool.length < 3) return null;

  let res = null;
  if (ai) {
    try {
      res = await ai({
        system: SYSTEM,
        input: JSON.stringify(
          pool.map((x) => ({
            id: x.id,
            date: x.publishedAt.slice(0, 10),
            vendor: x.vendor,
            category: x.category,
            importance: x.importance,
            title: x.title,
            summary: x.summary,
          })),
        ),
        schema: SCHEMA,
      });
    } catch (e) {
      console.warn(`⚠ 周刊精选的 AI 调用失败，改用重要程度兜底：${String(e.message || e).slice(0, 160)}`);
    }
  }

  const byId = new Map(pool.map((x) => [x.id, x]));
  const picks = [];
  for (const p of res?.data?.picks || []) if (byId.has(p.id) && !picks.some((x) => x.id === p.id) && picks.length < 5) picks.push(p);
  for (const x of pool) if (picks.length < 5 && !picks.some((p) => p.id === x.id)) picks.push({ id: x.id, why: '' });

  return {
    generatedAt: new Date().toISOString(),
    rangeStart: new Date(start).toISOString(),
    rangeEnd: new Date(end).toISOString(),
    total: pool.length,
    intro: res?.data?.intro || '',
    model: res?.model || null,
    items: picks.map((p) => {
      const x = byId.get(p.id);
      return {
        id: x.id,
        title: x.title,
        summary: x.summary,
        url: x.url,
        vendor: x.vendor,
        category: x.category,
        importance: x.importance,
        publishedAt: x.publishedAt,
        why: p.why,
      };
    }),
  };
}

export const WEEK = 7 * DAY;
