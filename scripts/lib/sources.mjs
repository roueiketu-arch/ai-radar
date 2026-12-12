// 各类信息源的抓取器。每个抓取器返回统一格式的条目：
// { id, sourceId, vendorHint, categoryHint, title, url, publishedAt, text, community }
import { fetchText, fetchJson, htmlToText, decodeEntities, truncate, toIso, sha, mapLimit, DAY } from './util.mjs';

const TEXT_LIMIT = 3000;
const ARTICLE_LIMIT = 4000;

/** 抓文章页正文（优先 <main>，其次 <article>），用于让 AI 写更具体的摘要；失败返回空字符串 */
export async function fetchArticleText(url) {
  try {
    const html = await fetchText(url, { timeout: 20000 });
    const block = (html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<article[\s\S]*?<\/article>/i) || [''])[0];
    return truncate(htmlToText(block), ARTICLE_LIMIT);
  } catch {
    return '';
  }
}

// ---------- RSS / Atom ----------
function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}

export function parseFeed(xml) {
  const items = [];
  for (const [b] of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    items.push({
      title: htmlToText(tag(b, 'title')),
      url: htmlToText(tag(b, 'link')),
      guid: htmlToText(tag(b, 'guid')),
      date: htmlToText(tag(b, 'pubDate') || tag(b, 'dc:date') || tag(b, 'published') || tag(b, 'updated')),
      html: tag(b, 'content:encoded') || tag(b, 'description'),
    });
  }
  for (const [b] of xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)) {
    const link =
      (b.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i) || b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '';
    items.push({
      title: htmlToText(tag(b, 'title')),
      url: decodeEntities(link),
      guid: htmlToText(tag(b, 'id')),
      date: htmlToText(tag(b, 'published') || tag(b, 'updated')),
      html: tag(b, 'content') || tag(b, 'summary'),
    });
  }
  return items;
}

async function rss(src) {
  const xml = await fetchText(src.url);
  const exclude = src.exclude ? new RegExp(src.exclude, 'i') : null;
  const include = src.include ? new RegExp(src.include, 'i') : null;
  return parseFeed(xml)
    .filter((x) => x.title && (!exclude || !exclude.test(x.title)) && (!include || include.test(x.title)))
    .map((x) => ({
      id: `${src.id}:${sha(x.guid || x.url || x.title)}`,
      sourceId: src.id,
      vendorHint: src.vendor || null,
      categoryHint: src.category || null,
      title: src.label ? `${src.label} ${x.title.replace(/^release\s+/i, '')}` : x.title,
      url: x.url,
      publishedAt: toIso(x.date),
      text: truncate(htmlToText(x.html), TEXT_LIMIT),
      community: !!src.community,
    }));
}

// ---------- 状态页（只展示，不走 AI） ----------
async function status(src) {
  const xml = await fetchText(src.url);
  const filter = src.filter ? new RegExp(src.filter, 'i') : null;
  const byTitle = new Map();
  for (const x of parseFeed(xml)) {
    const body = htmlToText(x.html);
    if (filter && !filter.test(`${x.title}\n${body}`)) continue;
    // Google 的订阅标题形如 "RESOLVED: **Title**\n实际标题\n**Description** …"
    const prefix = (x.title.match(/^(RESOLVED|UPDATE|MITIGATED|INVESTIGATING)\s*:/i) || [])[1] || '';
    const title = x.title.replace(/^\w+\s*:\s*/, '').replace(/\*\*Title\*\*\s*/i, '').trim().split('\n')[0];
    const item = {
      title,
      url: (x.url || src.page || '').replace(/([^:/])\/{2,}/g, '$1/'),
      publishedAt: toIso(x.date),
      resolved: /resolved|mitigated/i.test(prefix) || /\bresolved\b/i.test(body) || /\bcompleted\b/i.test(body),
    };
    const prev = byTitle.get(title); // 同一事件的多次更新只保留最新一条
    if (!prev || (item.publishedAt || '') > (prev.publishedAt || '')) byTitle.set(title, item);
  }
  return [...byTitle.values()].sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
}

// ---------- 额度重置追踪（claude-resets.com 汇总了各家官方人员在 X 上的重置公告） ----------
async function resetTracker(src) {
  const data = await fetchJson(src.url);
  const out = [];
  for (const [provider, product] of Object.entries(src.providers)) {
    for (const e of data.providers?.[provider]?.events || []) {
      if (e.kind !== 'reset' || !e.date) continue;
      out.push({
        product,
        at: toIso(e.date),
        url: e.url || '',
        note: truncate((e.note || '').replace(/\s+/g, ' ').trim(), 200),
        scope: e.scope || '', // 原样保留（all = 明确全员；空 = 没写范围），网页上据此区分
        type: e.resetType === 'banked' ? 'banked' : '', // banked：存入账户、需要自己领取的重置次数
        usableUntil: e.usableUntil || '',
        via: src.via,
        trackerId: `${provider}:${e.id}`,
      });
    }
  }
  return out;
}

// ---------- 额度重置追踪（网页版）：只有网页、没有数据接口的追踪站，比如 codex-resets.com ----------
// 作为 claude-resets.com 的备用：两边谁先收录就用谁的。trackerId 和上面一样用"产品:X 帖子编号"，
// 同一条公告两边都收录时会被认出来，不会重复。
// 页面里每条记录是 <li class="log-item" data-tweet-id="…">，含时间（data-datetime）、原话、X 原帖链接。
// 编号带 "observed-" 前缀的是追踪站根据现象推断的重置时间，不是官方公告，跳过（只记有官方原帖的）。
async function resetTrackerHtml(src) {
  const html = await fetchText(src.url);
  const out = [];
  for (const [, id, body] of html.matchAll(/<li class="log-item"[^>]*data-tweet-id="(\d+)"[^>]*>([\s\S]*?)<\/li>/g)) {
    const at = (body.match(/data-datetime="([^"]+)"/) || [])[1];
    if (!at || !Number.isFinite(Date.parse(at))) continue;
    const text = htmlToText((body.match(/<p class="log-item-text"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '').replace(/\s+/g, ' ').trim();
    const url = (body.match(/href="(https:\/\/(?:x|twitter)\.com\/[^"/]+\/status\/\d+)"/) || [])[1] || '';
    out.push({ product: src.product, at: toIso(at), url, note: truncate(text, 200), scope: '', via: src.via, trackerId: `${src.provider || src.product}:${id}` });
  }
  // 一条都没解析出来，多半是网站改版了：报错，让"数据源异常"提醒能发现，而不是悄悄失效
  if (!out.length) throw new Error('没有解析到任何重置记录，页面结构可能变了');
  return out;
}

// ---------- 额度重置追踪（时间线 JSON）：claudereset.org，Claude 的备用 ----------
// /api/v1/timeline.json 的 events[]：id（X 帖子编号）、ts、scope、kind（regular / banked）、url、summary、origin。
// 只收 origin 为官方帖子的（不收推断出来的）。
async function resetTrackerTimeline(src) {
  const data = await fetchJson(src.url);
  const out = [];
  for (const e of data.events || []) {
    if (!e.id || !e.ts || !e.url || (e.origin && e.origin !== 'official_post')) continue;
    out.push({
      product: src.product,
      at: toIso(e.ts),
      url: e.url,
      note: truncate(String(e.summary || '').replace(/\s+/g, ' ').trim(), 200),
      scope: String(e.scope || '').replace(/\+/g, ', '),
      type: e.kind === 'banked' ? 'banked' : '',
      via: src.via,
      trackerId: `${src.provider || src.product}:${e.id}`,
    });
  }
  if (!out.length) throw new Error('没有解析到任何重置记录，接口格式可能变了');
  return out;
}

// ---------- 额度重置追踪（CSV）：gemini-resets.com，Gemini 的备用 ----------
// /api/v1/resets.csv 的列：id（X 帖子编号）,date,type,scope,author,url；没有原话，原话由主数据源补上
/** 解析一行 CSV：支持双引号包起来、里面带逗号的字段（"" 表示一个引号） */
function csvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
async function resetTrackerCsv(src) {
  const [head, ...rows] = (await fetchText(src.url)).trim().split(/\r?\n/);
  const cols = csvLine(head).map((c) => c.trim());
  const col = (row, name) => row[cols.indexOf(name)]?.trim() || '';
  const out = [];
  for (const line of rows) {
    const row = csvLine(line);
    const id = col(row, 'id'), date = col(row, 'date'), url = col(row, 'url');
    if (!/^\d+$/.test(id) || !Number.isFinite(Date.parse(date)) || !/^https:\/\/(x|twitter)\.com\//.test(url)) continue;
    const scope = col(row, 'scope');
    out.push({ product: src.product, at: toIso(date), url, note: '', scope, via: src.via, trackerId: `${src.provider || src.product}:${id}` });
  }
  if (!out.length) throw new Error('没有解析到任何重置记录，CSV 格式可能变了');
  return out;
}

// ---------- OpenRouter 模型列表：新出现的模型 ID = 新模型上架 ----------
async function openrouter(src, ctx) {
  const { data } = await fetchJson('https://openrouter.ai/api/v1/models');
  const prefixes = src.vendors; // { "anthropic": "Anthropic", ... }
  const seenBase = new Set();
  const out = [];
  for (const m of data) {
    const base = m.id.split(':')[0];
    const vendor = prefixes[base.split('/')[0]];
    if (!vendor || seenBase.has(base)) continue;
    seenBase.add(base);
    const price = m.pricing
      ? `输入 $${(Number(m.pricing.prompt) * 1e6).toFixed(2)}/M，输出 $${(Number(m.pricing.completion) * 1e6).toFixed(2)}/M`
      : '';
    out.push({
      id: `openrouter:${base}`,
      sourceId: src.id,
      vendorHint: vendor,
      categoryHint: 'model',
      title: `${m.name}（OpenRouter 上架）`,
      url: `https://openrouter.ai/${base}`,
      publishedAt: toIso((m.created || 0) * 1000) || new Date(ctx.now).toISOString(),
      text: truncate(
        [m.description, m.context_length ? `上下文 ${m.context_length} tokens` : '', price].filter(Boolean).join('\n'),
        TEXT_LIMIT,
      ),
      community: false,
    });
  }
  return out;
}

// ---------- Hugging Face：厂商组织下的新开源权重 ----------
async function huggingface(src, ctx) {
  const exclude = src.exclude ? new RegExp(src.exclude, 'i') : null;
  const limit = ctx.backfillDays ? 100 : 30;
  const lists = await mapLimit(Object.entries(src.orgs), 3, async ([org, vendor]) => {
    const models = await fetchJson(
      `https://huggingface.co/api/models?author=${encodeURIComponent(org)}&sort=createdAt&direction=-1&limit=${limit}`,
    );
    return models
      .filter((m) => !exclude || !exclude.test(m.id))
      .map((m) => ({
        id: `hf:${m.id}`,
        sourceId: src.id,
        vendorHint: vendor,
        categoryHint: 'model',
        title: `${m.id}（Hugging Face 开源权重）`,
        url: `https://huggingface.co/${m.id}`,
        publishedAt: toIso(m.createdAt),
        text: truncate(`类型：${m.pipeline_tag || '未知'}\n标签：${(m.tags || []).slice(0, 15).join(', ')}`, TEXT_LIMIT),
        community: false,
      }));
  });
  return lists.flat();
}

// ---------- 无 RSS 的新闻列表页：抓链接 → 新链接再抓文章元信息 ----------
function metaContent(html, key) {
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? decodeEntities(m[1]).trim() : '';
}

const MONTH_DATE =
  /(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.? \d{1,2}, \d{4}/;

async function htmlLinks(src, ctx) {
  const html = await fetchText(src.url);
  const siteDesc = metaContent(html, 'og:description') || metaContent(html, 'description'); // 全站通用简介，文章页里要剔除
  const pattern = new RegExp(src.linkPattern);
  const exclude = new Set(src.excludePaths || []);
  const links = [];
  for (const [, href] of html.matchAll(/href="([^"#?]+)"/g)) {
    const path = href.startsWith(src.base) ? href.slice(src.base.length) : href;
    if (pattern.test(path) && !exclude.has(path) && !links.includes(path)) links.push(path);
  }
  const fresh = links.filter((l) => !ctx.isSeen(`${src.id}:${l}`)).slice(0, ctx.backfillDays ? 60 : src.maxNew || 10);
  const items = await mapLimit(fresh, 3, async (path) => {
    const url = src.base + path;
    const id = `${src.id}:${path}`;
    try {
      const page = await fetchText(url);
      const title = metaContent(page, 'og:title') || htmlToText(tag(page, 'title'));
      let desc = metaContent(page, 'og:description') || metaContent(page, 'description');
      if (desc === siteDesc) desc = '';
      const body = htmlToText((page.match(/<main[\s\S]*?<\/main>/i) || page.match(/<article[\s\S]*?<\/article>/i) || [''])[0]);
      // 只认文章自己的发布日期（meta 或正文里的 "Published …"）；分类页/导航页没有，标记为已看过但不收录
      const dateRaw =
        metaContent(page, 'article:published_time') ||
        (body.match(new RegExp(`Published\\s+(${MONTH_DATE.source})`)) || [])[1];
      const publishedAt = toIso(dateRaw);
      if (!publishedAt) return { id, skip: true };
      return {
        id,
        sourceId: src.id,
        vendorHint: src.vendor || null,
        categoryHint: src.category || null,
        title,
        url,
        publishedAt,
        text: truncate([desc, body].filter(Boolean).join('\n'), TEXT_LIMIT),
        community: false,
      };
    } catch (e) {
      return null; // 单篇失败不影响整体，下次再试
    }
  });
  return items.filter(Boolean);
}

// ---------- 按日期分段的更新日志页面 ----------
async function datedSections(src, ctx) {
  const html = await fetchText(src.url);
  const heading = new RegExp(src.heading, 'g');
  const marks = [...html.matchAll(heading)].map((m) => ({ date: m[1], start: m.index, bodyStart: m.index + m[0].length }));
  const maxSections = ctx.backfillDays ? 200 : src.maxSections || 4;
  const out = [];
  for (let i = 0; i < Math.min(marks.length, maxSections); i++) {
    const section = html.slice(marks[i].bodyStart, marks[i + 1]?.start ?? marks[i].bodyStart + 20000);
    const publishedAt = toIso(Date.parse(`${marks[i].date} UTC`) + 12 * 3600 * 1000);
    let notes = [];
    if (src.note) {
      notes = [...section.matchAll(new RegExp(src.note, 'g'))].map((m) => ({
        title: decodeEntities(m[1]),
        text: htmlToText(m[2]),
      }));
    } else if (src.split === 'markdown-bullets') {
      const md = decodeEntities(section).split(/\n\*\s+/).slice(1);
      notes = md.map((chunk) => {
        const t = (chunk.match(/\*\*(.+?)\*\*/) || [])[1] || chunk.slice(0, 60);
        const text = chunk
          .replace(/\{%[^%]*%\}/g, '')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // [文字](链接) → 文字
          .replace(/[`*]/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        return { title: t.replace(/[`*]/g, '').replace(/:$/, ''), text };
      });
    }
    if (!notes.length) notes = [{ title: `${src.name} ${marks[i].date}`, text: htmlToText(section) }];
    for (const n of notes) {
      out.push({
        id: `${src.id}:${marks[i].date}:${sha(n.title)}`,
        sourceId: src.id,
        vendorHint: src.vendor || null,
        categoryHint: src.category || null,
        title: n.title,
        url: src.url,
        publishedAt,
        text: truncate(n.text, TEXT_LIMIT),
        community: false,
      });
    }
  }
  return out;
}

// ---------- Hacker News 热门讨论（社区来源：只收技巧和额度相关） ----------
async function hn(src, ctx) {
  const since = Math.floor((ctx.now - (src.days || 3) * DAY) / 1000);
  const lists = await mapLimit(src.queries, 3, async (q) => {
    const url =
      `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=story` +
      `&numericFilters=${encodeURIComponent(`points>=${src.minPoints || 100},created_at_i>${since}`)}&hitsPerPage=30`;
    return (await fetchJson(url)).hits || [];
  });
  const seen = new Set();
  return lists
    .flat()
    .filter((h) => !seen.has(h.objectID) && seen.add(h.objectID))
    .map((h) => ({
      id: `hn:${h.objectID}`,
      sourceId: src.id,
      vendorHint: null,
      categoryHint: null,
      title: h.title,
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      publishedAt: toIso(h.created_at),
      text: truncate(
        [`Hacker News ${h.points} 分，${h.num_comments || 0} 条评论`, htmlToText(h.story_text || '')].filter(Boolean).join('\n'),
        TEXT_LIMIT,
      ),
      community: true,
    }));
}

export const FETCHERS = {
  rss,
  status,
  'reset-tracker': resetTracker,
  'reset-tracker-html': resetTrackerHtml,
  'reset-tracker-timeline': resetTrackerTimeline,
  'reset-tracker-csv': resetTrackerCsv,
  openrouter,
  huggingface,
  'html-links': htmlLinks,
  'dated-sections': datedSections,
  hn,
};
