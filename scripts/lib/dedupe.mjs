// 跨信息源合并"同一件事"：比如官方博客发布 + OpenRouter 上架 + 更新日志各抓到一条。
// 先用规则粗筛候选（同厂商、前后几天内、标题相似），再让 AI 判断是否真是同一件事，避免误合并
// （同系列不同版本、"发布"和"下线"、同一模型的不同功能都不算）。
// 合并后保留最官方的一条为主，其他来源记在主条目的 also 里，网页上显示为"也见于"。

// 来源可信度：官方博客 > 更新日志 / 发布说明 > 模型平台上架 > 社区
const RANK_BLOG = new Set(['openai-news', 'anthropic-news', 'deepmind-blog', 'google-ai-blog', 'google-dev-blog', 'mistral-news', 'qwen-blog']);
// 开源权重（Hugging Face）比平台上架（OpenRouter）更像"发布"本身，排在前面
export const sourceRank = (src) => (RANK_BLOG.has(src) ? 3 : src === 'hf' ? 1.5 : src === 'openrouter' ? 1 : src === 'hn' ? 0 : 2);

const bigrams = (s) => {
  const t = String(s || '').toLowerCase().replace(/[\s\-_·:：，,。、（）()\[\]【】"'“”]/g, '');
  const b = new Set();
  for (let i = 0; i < t.length - 1; i++) b.add(t.slice(i, i + 2));
  return b;
};
const overlap = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.max(1, Math.min(a.size, b.size)); };

/**
 * 找出需要 AI 判断的组：每条还没检查过的条目（dd 不为 1），和"已检查过的、或比它更早的"同厂商条目比较。
 * 返回 { groups: [{ item, cands: [...] }], clean: [没有任何候选、可以直接标记为已检查的条目] }
 */
export function findGroups(items, { windowDays = 4, minSim = 0.45, maxCands = 4 } = {}) {
  const win = windowDays * 86400000;
  const pool = items.filter((x) => x.category !== 'status' && !x.community);
  const bg = new Map(pool.map((x) => [x.id, bigrams(x.title)]));
  const groups = [], clean = [];
  const ordered = [...pool].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt)); // 从旧到新
  const pos = new Map(ordered.map((x, i) => [x.id, i]));
  ordered.forEach((x, idx) => {
    if (x.dd) return;
    const t = Date.parse(x.publishedAt);
    const cands = pool
      .filter((y) => y !== x && y.vendor === x.vendor && y.source !== x.source && (y.dd || pos.get(y.id) < idx))
      .filter((y) => Math.abs(Date.parse(y.publishedAt) - t) <= win)
      .map((y) => ({ y, s: overlap(bg.get(x.id), bg.get(y.id)) }))
      .filter((c) => c.s >= minSim)
      .sort((a, b) => b.s - a.s)
      .slice(0, maxCands)
      .map((c) => c.y);
    if (cands.length) groups.push({ item: x, cands });
    else clean.push(x);
  });
  // 新的排前面：每次检查数量有上限，先处理首页上看得见的
  groups.sort((a, b) => b.item.publishedAt.localeCompare(a.item.publishedAt));
  return { groups, clean };
}

const SYSTEM = `你是 AI 资讯网站的编辑，负责去重。输入是若干组，每组有一条"新条目"和几条"候选"，都是中文标题 + 摘要。
判断新条目和哪条候选报道的是同一件事——同一个模型 / 产品 / 功能的同一次发布、上架、开源或正式可用。
- 同一件事的不同报道渠道要合并：官方博客宣布 + OpenRouter 上架 + 更新日志记录 + Hugging Face 开源权重 → 同一件事
- 以下都不算同一件事：同系列的不同版本（如 1.5 和 1.6、Flash 和 Pro）；"发布"和"下线 / 弃用"；预览版首发和几周后的正式版；同一模型的另一项新功能；一篇文章同时宣布多件事而另一条只是其中一件以外的事
- 不确定时不要合并，dupOf 填空字符串
输出每组一个结果：id 是新条目的 id，dupOf 是同一件事的候选 id，没有就填空字符串。`;

const SCHEMA = {
  type: 'object',
  properties: { results: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, dupOf: { type: 'string' } }, required: ['id', 'dupOf'] } } },
  required: ['results'],
};

/** 让 AI 判断一批组，返回 Map(新条目 id → 同一件事的候选 id) */
export async function judgeGroups(groups, ai) {
  const brief = (x) => ({ id: x.id, source: x.sourceName || x.source, time: x.publishedAt.slice(0, 16), title: x.title, summary: String(x.summary || '').slice(0, 160) });
  const input = JSON.stringify(groups.map((g) => ({ item: brief(g.item), candidates: g.cands.map(brief) })));
  const { data } = await ai({ system: SYSTEM, input, schema: SCHEMA });
  const out = new Map();
  for (const r of data?.results || []) {
    const g = groups.find((x) => x.item.id === r.id);
    if (g && r.dupOf && g.cands.some((c) => c.id === r.dupOf)) out.set(r.id, r.dupOf);
  }
  return out;
}

/**
 * 按判断结果合并：pairs 是 [a, b] 对（同一件事），用并查集聚成组，每组保留来源最官方的一条
 * 返回新的 items 数组（被合并掉的条目移除，主条目带上 also / mergedIds）
 */
export function applyMerges(items, pairs) {
  if (!pairs.length) return { items, merged: 0 };
  const byId = new Map(items.map((x) => [x.id, x]));
  const parent = new Map();
  const find = (a) => { while (parent.has(a) && parent.get(a) !== a) a = parent.get(a); return a; };
  for (const [a, b] of pairs) { if (byId.has(a) && byId.has(b)) parent.set(find(a), find(b)); }
  const clusters = new Map();
  const involved = new Set(pairs.flat().filter((id) => byId.has(id)));
  for (const id of involved) { const r = find(id); if (!clusters.has(r)) clusters.set(r, []); clusters.get(r).push(byId.get(id)); }
  const drop = new Set();
  let merged = 0;
  for (const members of clusters.values()) {
    if (members.length < 2) continue;
    // 主条目：来源最官方；同级取较早发布的那条（新闻首发）
    members.sort((a, b) => sourceRank(b.source) - sourceRank(a.source) || a.publishedAt.localeCompare(b.publishedAt));
    const [main, ...rest] = members;
    const also = [...(main.also || [])];
    const ids = new Set(main.mergedIds || []);
    for (const r of rest) {
      for (const a of [{ source: r.source, sourceName: r.sourceName, url: r.url, originalTitle: r.originalTitle, publishedAt: r.publishedAt }, ...(r.also || [])]) {
        if (a.url && a.url !== main.url && !also.some((z) => z.url === a.url)) also.push(a);
      }
      ids.add(r.id);
      for (const m of r.mergedIds || []) ids.add(m);
      main.importance = Math.max(main.importance, r.importance);
      drop.add(r.id);
      merged++;
    }
    main.also = also.sort((a, b) => sourceRank(b.source) - sourceRank(a.source));
    main.mergedIds = [...ids];
  }
  return { items: items.filter((x) => !drop.has(x.id)), merged };
}
