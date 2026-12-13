// 社区热议：Hacker News、V2EX、GitHub 趋势榜、Hugging Face 热门里和 AI 相关、正在被热议的内容。
// 和官方动态分开放（网页上明确标"社区内容，非官方"），不进头条、不进 Telegram 推送。
// 每次更新都重新抓一遍"现在热的"，热度数字随之刷新；中文标题和"大家在讨论什么"由 AI 写，按条目缓存，不重复花钱。
import { fetchText, fetchJson, htmlToText, decodeEntities, truncate, toIso, mapLimit, DAY } from './util.mjs';

// 粗筛：标题 / 简介里有这些词才算 AI 相关（之后 AI 还会再判断一次）
const AI_WORDS = /\b(ai|a\.i\.|llms?|gpts?|chatgpt|openai|anthropic|claude|gemini|deepseek|qwen|llama|mistral|grok|kimi|agents?|agentic|copilot|cursor|codex|models?|inference|transformers?|diffusion|rag|embeddings?|fine-?tun\w*|prompts?|mcp|neural|machine learning|deep learning)\b/i;
const AI_WORDS_ZH = /(大模型|模型|智能体|人工智能|AI|提示词|推理|训练|微调|编程助手|算力|显卡)/;
// 明显不该出现的内容（成人、赌博等），直接排除
const BLOCK = /(hentai|porn|nsfw|成人|色情|赌|博彩|casino)/i;
// Hugging Face 热门里同一模型的量化版、改版很多，只留原版
const HF_VARIANT = /(gguf|awq|gptq|mlx|exl2|fp8|int4|int8|bnb|4bit|8bit|quant|uncensored|abliterated|distill-|-onnx|-comfy)/i;

const SRC = {
  hn: 'Hacker News',
  v2ex: 'V2EX',
  github: 'GitHub 趋势',
  hf: 'Hugging Face',
};

/** Hacker News：近 24 小时、30 分以上的帖子里和 AI 相关的，按分数 + 评论数排 */
async function fetchHn(now) {
  const since = Math.floor((now - DAY) / 1000);
  const url = `https://hn.algolia.com/api/v1/search?tags=story&numericFilters=${encodeURIComponent(`created_at_i>${since},points>30`)}&hitsPerPage=200`;
  const { hits = [] } = await fetchJson(url);
  return hits
    .filter((h) => h.title && AI_WORDS.test(h.title) && !BLOCK.test(h.title))
    .map((h) => ({
      id: `hn:${h.objectID}`,
      src: 'hn',
      kind: 'discussion',
      title: h.title,
      text: truncate(htmlToText(h.story_text || ''), 400),
      url: `https://news.ycombinator.com/item?id=${h.objectID}`,
      link: h.url || '',
      metric: { up: h.points || 0, comments: h.num_comments || 0 },
      score: (h.points || 0) + 2 * (h.num_comments || 0),
      publishedAt: toIso(h.created_at),
    }));
}

/** V2EX：AI 相关节点的新帖 + 全站热门里和 AI 相关的，按回复数排（只看近 2 天发的） */
async function fetchV2ex(now) {
  const nodes = ['openai', 'claude', 'gemini', 'deepseek'];
  const lists = await mapLimit(['hot', ...nodes], 3, async (n) => {
    const url = n === 'hot' ? 'https://www.v2ex.com/api/topics/hot.json' : `https://www.v2ex.com/api/topics/show.json?node_name=${n}`;
    try { return (await fetchJson(url)).map((t) => ({ ...t, fromHot: n === 'hot' })); } catch { return []; }
  });
  const seen = new Set();
  return lists
    .flat()
    .filter((t) => t && t.id && !seen.has(t.id) && seen.add(t.id))
    .filter((t) => now - t.created * 1000 < 2 * DAY)
    .filter((t) => !BLOCK.test(t.title) && (!t.fromHot || AI_WORDS.test(t.title) || AI_WORDS_ZH.test(t.title)))
    .map((t) => ({
      id: `v2ex:${t.id}`,
      src: 'v2ex',
      kind: 'discussion',
      title: t.title,
      text: truncate(htmlToText(t.content || ''), 400),
      url: t.url,
      link: '',
      metric: { comments: t.replies || 0 },
      score: (t.replies || 0) * 4 + (t.fromHot ? 60 : 0), // 上了全站热门的额外加分
      publishedAt: toIso(new Date(t.created * 1000)),
    }));
}

/** GitHub 趋势榜（今日）：和 AI 相关的仓库，按今日新增星标排 */
async function fetchGithub(now) {
  const html = await fetchText('https://github.com/trending?since=daily');
  const out = [];
  for (const [, b] of html.matchAll(/<article class="Box-row">([\s\S]*?)<\/article>/g)) {
    const name = (b.match(/<h2[^>]*>\s*<a[^>]*href="\/([^"?]+)"/) || [])[1];
    if (!name) continue;
    const desc = decodeEntities(((b.match(/<p class="col-9[^"]*">([\s\S]*?)<\/p>/) || [])[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const today = Number(((b.match(/([\d,]+) stars today/) || [])[1] || '0').replace(/,/g, ''));
    const total = Number(((b.match(/href="\/[^"]+\/stargazers"[^>]*>[\s\S]*?([\d,]+)\s*<\/a>/) || [])[1] || '0').replace(/,/g, ''));
    if (BLOCK.test(name + desc) || !(AI_WORDS.test(`${name.replace(/[-_/]/g, ' ')} ${desc}`) || AI_WORDS_ZH.test(desc))) continue;
    out.push({
      id: `github:${name.toLowerCase()}`,
      src: 'github',
      kind: 'repo',
      title: `${name}${desc ? `：${desc}` : ''}`,
      text: desc,
      url: `https://github.com/${name}`,
      link: '',
      metric: { stars: today, total },
      score: today,
      publishedAt: new Date(now).toISOString(),
    });
  }
  return out;
}

/** Hugging Face：热门模型（去掉量化版等变体）+ 近 3 天的热门论文 */
async function fetchHf(now) {
  const [models, papers] = await Promise.all([
    fetchJson('https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=40').catch(() => []),
    fetchJson('https://huggingface.co/api/daily_papers?limit=50').catch(() => []),
  ]);
  const out = [];
  const bases = new Set();
  for (const m of models) {
    if (!m.id || HF_VARIANT.test(m.id) || BLOCK.test(m.id)) continue;
    const base = m.id.split('/')[1].toLowerCase().replace(/[-_.](instruct|chat|base|it|preview|dev)$/, '');
    if (bases.has(base)) continue;
    bases.add(base);
    out.push({
      id: `hf:model:${m.id}`,
      src: 'hf',
      kind: 'model',
      title: `${m.id}${m.pipeline_tag ? `（${m.pipeline_tag}）` : ''}`,
      text: `Hugging Face 热门模型，${m.likes || 0} 个赞，${m.downloads || 0} 次下载`,
      url: `https://huggingface.co/${m.id}`,
      link: '',
      metric: { likes: m.likes || 0, trend: Math.round(m.trendingScore || 0) },
      score: m.trendingScore || 0,
      publishedAt: toIso(m.createdAt) || new Date(now).toISOString(),
    });
  }
  for (const p of papers) {
    const paper = p.paper || {};
    if (!paper.id || now - Date.parse(p.publishedAt || paper.publishedAt || 0) > 3 * DAY) continue;
    out.push({
      id: `hf:paper:${paper.id}`,
      src: 'hf',
      kind: 'paper',
      title: p.title || paper.title,
      text: truncate((p.summary || paper.summary || '').replace(/\s+/g, ' '), 400),
      url: `https://huggingface.co/papers/${paper.id}`,
      link: '',
      metric: { up: paper.upvotes || 0, comments: p.numComments || 0 },
      score: (paper.upvotes || 0) * 40, // 论文点赞数量级小，换算一下再参与各自来源内的排名
      publishedAt: toIso(p.publishedAt || paper.publishedAt),
    });
  }
  return out;
}

const FETCH = { hn: fetchHn, v2ex: fetchV2ex, github: fetchGithub, hf: fetchHf };

const SYSTEM = `你是 AI 资讯网站"社区热议"板块的编辑。输入是一批来自 Hacker News、V2EX、GitHub 趋势榜、Hugging Face 的热门内容。
对每一条输出：
- keep：是否和 AI / 大模型 / AI 产品或工具 直接相关、且适合放上一个面向普通中文读者的 AI 资讯站。纯技术八卦、政治、成人、广告、求购、和 AI 只是沾边（比如标题里有 model 但讲的是汽车型号）→ false
- titleZh：不超过 28 个汉字的中文标题，直接说清是什么；模型名、产品名、仓库名保留英文原文
- why：一句话（不超过 40 个汉字）说明大家在讨论什么、为什么火，比如"网友实测新模型写代码更省额度"；只能依据输入，不要编造数字
输出每条一个结果，id 原样带回。`;
const SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, keep: { type: 'boolean' }, titleZh: { type: 'string' }, why: { type: 'string' } },
        required: ['id', 'keep', 'titleZh', 'why'],
      },
    },
  },
  required: ['results'],
};

/**
 * 重新抓一遍，算热度，给新条目写中文。cache：AI 写过的结果（存在 state/，不对外发布），按条目编号缓存。
 * ai：带备用模型的单次调用（没有可用模型时传 null，新条目先显示原标题）
 */
export async function updateHot({ now, ai, cache: prevCache, maxItems = 40, log = console.log }) {
  const cache = { ...(prevCache || {}) };
  const sources = {};
  const all = [];
  for (const [k, fn] of Object.entries(FETCH)) {
    try {
      const its = await fn(now);
      sources[k] = { ok: true, count: its.length };
      // 每个来源内部按自己的指标排名，换算成 0~1 的热度，再跨来源比较
      const max = Math.max(...its.map((x) => x.score), 1);
      its.sort((a, b) => b.score - a.score).slice(0, 15).forEach((x) => all.push({ ...x, heat: Math.round((x.score / max) * 1000) / 1000 }));
    } catch (e) {
      sources[k] = { ok: false, error: String(e.message || e).slice(0, 160) };
      log(`⚠ 社区热议 ${k} 抓取失败：${sources[k].error}`);
    }
  }

  // 新条目交给 AI 判断是否相关、写中文标题和一句话（一次最多 30 条）
  const fresh = all.filter((x) => !cache[x.id]);
  if (fresh.length && ai) {
    for (let i = 0; i < Math.min(fresh.length, 60); i += 30) {
      const batch = fresh.slice(i, i + 30);
      try {
        const { data } = await ai({
          system: SYSTEM,
          input: JSON.stringify(batch.map((x) => ({ id: x.id, source: SRC[x.src], kind: x.kind, title: x.title, text: x.text }))),
          schema: SCHEMA,
        });
        for (const r of data?.results || []) {
          if (batch.some((x) => x.id === r.id)) cache[r.id] = { keep: !!r.keep, titleZh: truncate(r.titleZh || '', 40), why: truncate(r.why || '', 60), t: now };
        }
      } catch (e) {
        log(`⚠ 社区热议 AI 整理失败，下次再试：${String(e.message || e).slice(0, 160)}`);
        break;
      }
    }
  }

  const items = all
    .filter((x) => cache[x.id]?.keep !== false) // AI 判为不相关的不要；还没判断过的先留着（显示原标题）
    .map((x) => ({
      id: x.id,
      src: x.src,
      source: SRC[x.src],
      kind: x.kind,
      title: x.title,
      titleZh: cache[x.id]?.titleZh || '',
      why: cache[x.id]?.why || '',
      url: x.url,
      link: x.link,
      metric: x.metric,
      heat: x.heat,
      publishedAt: x.publishedAt,
    }))
    .sort((a, b) => b.heat - a.heat)
    .slice(0, maxItems);

  // 缓存只留近 7 天的，免得越来越大
  for (const [k, v] of Object.entries(cache)) if (now - (v.t || 0) > 7 * DAY) delete cache[k];
  log(`✓ 社区热议：${items.length} 条（${Object.entries(sources).map(([k, v]) => `${SRC[k]} ${v.ok ? v.count : '失败'}`).join('，')}）${fresh.length ? (ai ? `，AI 整理新条目 ${fresh.length} 条` : `，${fresh.length} 条新条目等有可用模型时再整理`) : ''}`);
  return { hot: { updatedAt: new Date(now).toISOString(), sources, items }, cache };
}
