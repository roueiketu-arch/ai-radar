#!/usr/bin/env node
// 构建：把 site/ 复制到 dist/，并用 site/data 里的数据生成
//   - 预渲染首页（搜索引擎不执行 JS 也能看到内容）
//   - 雷达 /radar/、额度 /reset/ 与各产品页、状态 /status/、周刊 /weekly/ 与各期、
//     每日归档 /news/<日期>/、归档目录 /news/、关于页 /about/、404
//   - rss.xml（动态）、resets.xml（额度重置）、weekly.xml（周刊）、sitemap.xml、robots.txt、llms.txt
// 网站名、英文名、标语都来自 config/settings.json（siteName / siteNameEn / siteTagline），改名只改那里
// 用法：node scripts/build.mjs   （deploy 工作流在发布前自动运行）
import { cp, rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { p, readJson } from './lib/util.mjs';

// 和浏览器共用一份渲染函数（site/shared.js 会挂到 globalThis.AIR），预渲染出来的首屏和 JS 刷新后的完全一致
await import(pathToFileURL(p('site/shared.js')).href);
const A = globalThis.AIR;

const S = await readJson(p('config/settings.json'));
const sources = await readJson(p('config/sources.json'));
const SITE = S.siteUrl.replace(/\/$/, '');
const NAME = S.siteName;
const NAME_EN = S.siteNameEn || '';
const TAGLINE = S.siteTagline || ''; // 标语：放页脚、关于页、分享描述（顶栏小字用英文名）
const DIST = p('dist');

const feed = await readJson(p('site/data/feed.json'), { items: [] });
const resets = await readJson(p('site/data/resets.json'), { products: [], events: [] });
const status = await readJson(p('site/data/status.json'), null);
const meta = await readJson(p('site/data/meta.json'), {});
const digest = await readJson(p('site/data/digest.json'), null);
const hot = await readJson(p('site/data/hot.json'), null); // 社区热议
const weeklyIndex = await readJson(p('site/data/weekly/index.json'), { issues: [] });
const weeklies = [];
for (const w of weeklyIndex.issues) {
  const d = await readJson(p('site/data/weekly', `${w.week}.json`), null);
  if (d) weeklies.push(d);
}

await rm(DIST, { recursive: true, force: true });
await cp(p('site'), DIST, { recursive: true });

// ---------------- 工具 ----------------
const { esc, safeUrl, linkOf, domain, CAT, CATS, catOf, vcolor, pname } = A;
const vname = A.vendorName;
const vlogo = (v) => A.vlogo(v);
const TZ = 'Asia/Shanghai';
const parts = (d) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(d))
      .map((x) => [x.type, x.value]),
  );
const dayKey = (d) => { const x = parts(d); return `${x.year}-${x.month}-${x.day}`; };
const cnDate = (d, withTime = false) => {
  const x = parts(d);
  return `${x.year}年${+x.month}月${+x.day}日${withTime ? ` ${x.hour}:${x.minute}` : ''}`;
};
const DAY = 86400000;
/** 页面标题控制在 60 字以内，搜索结果里不被截断：超长时截短中间的标题部分 */
const fitTitle = (prefix, middle, suffix, max = 60) => {
  const room = max - [...prefix].length - [...suffix].length;
  const m = [...String(middle || '')];
  return prefix + (m.length > room ? `${m.slice(0, Math.max(0, room - 1)).join('')}…` : m.join('')) + suffix;
};
const dur = (ms) => {
  const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / 3600000);
  return d ? `${d} 天${h ? ` ${h} 小时` : ''}` : `${h} 小时`;
};
const now = Date.now();
// 完整归档（site/data/archive/YYYY-MM.json）：日期归档页、RSS、sitemap 用；还没建立时退回 feed.json
const archiveItems = [];
for (const f of (await readdir(p('site/data/archive')).catch(() => [])).filter((f) => /^\d{4}-\d{2}\.json$/.test(f))) {
  archiveItems.push(...(await readJson(p('site/data/archive', f))).items);
}
const masterItems = (archiveItems.length ? archiveItems : feed.items).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
const items = masterItems.map((x) => ({ ...x, category: catOf(x.category) })); // 只有动态（RSS 用）
// 动态 + 额度重置事件：按日期归档用完整数据
const allItems = A.buildItems(masterItems, resets);
// 首页 / 雷达页：和浏览器加载的 feed.json（近 N 天）完全同一份数据，预渲染才和 JS 刷新后一致
const homeItems = A.buildItems(feed.items, resets, { since: feed.since });
const headline = A.pickHeadline(homeItems, now);
const selfHost = new URL(SITE).hostname;

// 静态文件版本号：CSS / JS 的地址带上内容哈希。浏览器会把这些文件缓存几小时，
// 不带版本号的话，改版后老访客可能拿到"新 HTML + 旧 JS"导致页面出错
const ver = async (f) => createHash('md5').update(await readFile(p('site', f))).digest('hex').slice(0, 8);
const V = { css: await ver('styles.css'), shared: await ver('shared.js'), app: await ver('app.js'), page: await ver('page.js') };
const asset = { css: `/styles.css?v=${V.css}`, shared: `/shared.js?v=${V.shared}`, app: `/app.js?v=${V.app}`, page: `/page.js?v=${V.page}` };

async function out(path, content) {
  const file = p('dist', path.replace(/^\//, ''));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

// ---------------- 联系方式 / 统计 ----------------
const C = S.contact || {};
// 邮箱不直接写进 HTML（减少被爬虫收集发垃圾邮件），由页面脚本在浏览器里拼出来
const rev = (s) => [...s].reverse().join('');
const [mailUser, mailDomain] = (C.email || '').split('@');
const contactLinks = [
  C.github && `<a href="${esc(C.github)}" target="_blank" rel="noopener">GitHub 反馈</a>`,
  C.email && `<a class="mail-link" href="#" data-u="${esc(rev(mailUser || ''))}" data-d="${esc(rev(mailDomain || ''))}">邮箱</a>`,
  C.x && `<a href="${esc(C.x)}" target="_blank" rel="noopener">X</a>`,
  C.telegram && `<a href="${esc(C.telegram)}" target="_blank" rel="noopener">Telegram</a>`,
].filter(Boolean);
const analytics = [
  S.analytics?.cloudflareToken &&
    `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: S.analytics.cloudflareToken })}'></script>`,
  // 搜索引擎站长平台的所有权验证码（Google Search Console / Bing Webmaster Tools 的"HTML 标记"验证方式）
  S.verification?.google && `<meta name="google-site-verification" content="${esc(S.verification.google)}">`,
  S.verification?.bing && `<meta name="msvalidate.01" content="${esc(S.verification.bing)}">`,
]
  .filter(Boolean)
  .join('\n  ');

// 从旧地址（*.pages.dev）或 www 打开时，跳到正式域名（搜索引擎另外有 canonical 指向正式域名）
const HOST = new URL(SITE).hostname;
const hostRedirect = `<script>(function(h){if(h!==${JSON.stringify(HOST)}&&(/\\.pages\\.dev$/.test(h)||h===${JSON.stringify(`www.${HOST}`)}))location.replace(${JSON.stringify(SITE)}+location.pathname+location.search+location.hash)})(location.hostname)</script>`;

function headTags({ title, desc, path, type = 'website' }) {
  const url = `${SITE}${path}`;
  return `${hostRedirect}
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="${type}">
  <meta property="og:site_name" content="${esc(NAME)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${SITE}/og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta name="twitter:image" content="${SITE}/og.png">
  <link rel="alternate" type="application/rss+xml" title="${esc(NAME)} · 动态" href="${SITE}/rss.xml">
  <link rel="alternate" type="application/rss+xml" title="${esc(NAME)} · 额度重置" href="${SITE}/resets.xml">
  <link rel="alternate" type="application/rss+xml" title="${esc(NAME)} · 周刊" href="${SITE}/weekly.xml">
  ${analytics}`;
}

const footLinks = () => `<p class="foot-brand"><b>${esc(NAME)}</b><span>${esc(NAME_EN)}</span><em>${esc(TAGLINE)}</em></p>
<nav class="foot-links" aria-label="站点链接">
  <a href="/about/">关于</a>
  <a href="/weekly/">周刊</a>
  <a href="/news/">按日期浏览</a>
  ${resets.products.map((x) => `<a href="/reset/${esc(x.id)}/">${esc(pname(x))}重置记录</a>`).join('')}
  <a href="/rss.xml">RSS 动态</a>
  <a href="/resets.xml">RSS 重置</a>
  <a href="/weekly.xml">RSS 周刊</a>
  ${contactLinks.join('')}
</nav>`;

// ---------------- 顶栏（首页和子页面共用） ----------------
const NAV = [['今日', '/'], ['雷达', '/radar/'], ['额度', '/reset/'], ['状态', '/status/'], ['热议', '/hot/'], ['周刊', '/weekly/'], ['归档', '/news/']];
function header(active) {
  return `<header class="top">
    <div class="wrap top-inner">
      <a class="brand" href="/" aria-label="${esc(NAME)}首页"><img src="/favicon.svg" alt="" width="30" height="30"><span class="brand-text"><b>${esc(NAME)}</b><small>${esc(NAME_EN)}</small></span></a>
      <nav class="top-nav" aria-label="页面导航">${NAV.map(([n, u]) => `<a href="${u}"${u === active ? ' aria-current="page"' : ''}>${n}</a>`).join('')}</nav>
      <div class="top-right">
        <button class="search-btn" id="search-btn" type="button" aria-label="搜索"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>搜索</span><kbd class="mod-k">Ctrl K</kbd></button>
        <a class="icon-btn" href="/rss.xml" title="RSS 订阅" aria-label="RSS 订阅"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 11a8 8 0 0 1 8 8M5 5a14 14 0 0 1 14 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="6" cy="18" r="1.6" fill="currentColor"/></svg></a>
        <button class="icon-btn" id="theme-btn" type="button" aria-label="切换深色 / 浅色">
          <svg class="i-sun" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <svg class="i-moon" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        </button>
      </div>
    </div>
  </header>
  ${tabbar(active)}`;
}

// ---------------- 手机 / 平板底部导航（900px 以下顶部导航隐藏，用它替代；不依赖 JS） ----------------
const TAB_ICON = {
  '/': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h12v14H6a2 2 0 0 1-2-2V5zm12 4h3v8a2 2 0 0 1-2 2M7 9h6M7 13h6M7 16h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  '/radar/': '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 12l5.5-5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  '/reset/': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  '/status/': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l2-5 4 10 2-5h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.7" fill="currentColor"/><circle cx="12" cy="12" r="1.7" fill="currentColor"/><circle cx="18" cy="12" r="1.7" fill="currentColor"/></svg>',
};
function tabbar(active) {
  const tab = (u, n) => `<a href="${u}"${u === active ? ' aria-current="page"' : ''}>${TAB_ICON[u]}<span>${n}</span></a>`;
  const more = [['社区热议', '/hot/'], ['周刊', '/weekly/'], ['按日期归档', '/news/'], ['关于', '/about/'], ['RSS 订阅', '/rss.xml']];
  const cur = more.some(([, u]) => u === active);
  return `<nav class="tabbar" aria-label="页面导航">${tab('/', '今日')}${tab('/radar/', '雷达')}${tab('/reset/', '额度')}${tab('/status/', '状态')}<details class="tab-more${cur ? ' cur' : ''}"><summary>${TAB_ICON.more}<span>更多</span></summary><div class="tab-menu">${more.map(([n, u]) => `<a href="${u}"${u === active ? ' aria-current="page"' : ''}>${n}</a>`).join('')}</div></details></nav>`;
}

// ---------------- 结构化数据（JSON-LD，给搜索引擎看） ----------------
const ORG = { '@type': 'Organization', name: NAME, alternateName: S.siteNameEn, url: `${SITE}/`, logo: `${SITE}/favicon.svg` };
const stripTags = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
const ldScript = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
/** 从页面顶部的面包屑（<p class="crumb">首页 / 额度重置 / Claude</p>）生成 BreadcrumbList */
function breadcrumbLd(body, path) {
  const m = body.match(/<p class="crumb">([\s\S]*?)<\/p>/);
  if (!m) return null;
  const parts = m[1].split(' / ');
  const list = parts.map((seg, i) => {
    const a = seg.match(/<a href="([^"]+)">([\s\S]*?)<\/a>/);
    return { '@type': 'ListItem', position: i + 1, name: stripTags(a ? a[2] : seg), item: `${SITE}${a ? a[1] : path}` };
  });
  return { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: list };
}

/** 把页面里 <div class="faq"> 的问答（h3 + p）转成 FAQPage */
function faqLd(body) {
  const m = body.match(/<div class="faq">([\s\S]*?)<\/div>/);
  if (!m) return null;
  const qa = [...m[1].matchAll(/<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)].map(([, q, a]) => ({ '@type': 'Question', name: stripTags(q), acceptedAnswer: { '@type': 'Answer', text: stripTags(a) } }));
  return qa.length ? { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: qa } : null;
}

// ---------------- 子页面通用布局 ----------------
// app: true 表示这个页面需要 app.js（雷达 / 额度 / 状态页的交互），否则用轻量的 page.js
// ld：这一页额外的结构化数据（对象数组）；面包屑会根据页面里的 crumb 自动生成
function layout({ title, desc, path, body, type, active, kind = 'page', app = false, ld = [] }) {
  const lds = [breadcrumbLd(body, path), ...ld].filter(Boolean).map(ldScript).join('\n  ');
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta name="theme-color" content="#07090d">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  ${headTags({ title, desc, path, type })}
  ${lds}
  <script>try{var t=localStorage.getItem('theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}</script>
  <link rel="stylesheet" href="${asset.css}">
</head>
<body data-page="${kind}">
  <div class="bg-fx" aria-hidden="true"></div>
  ${header(active)}
  <main class="wrap page">${body}</main>
  <footer class="foot"><div class="wrap">${footLinks()}
    <p>非官方聚合站，内容以各厂商官方发布为准；中文摘要由 AI 整理，可能有误。额度重置记录来自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，并以 <a href="https://codex-resets.com" target="_blank" rel="noopener">codex-resets.com</a>（Codex）、<a href="https://claudereset.org" target="_blank" rel="noopener">claudereset.org</a>（Claude）、<a href="https://gemini-resets.com" target="_blank" rel="noopener">gemini-resets.com</a>（Gemini） 作备用。</p>
  </div></footer>
  ${app ? `<div class="tip" id="tip" role="tooltip" hidden></div>\n  <script src="${asset.shared}" defer></script>\n  <script src="${asset.app}" defer></script>` : `<script src="${asset.page}" defer></script>`}
</body>
</html>`;
}

// ---------------- 重置数据统计 ----------------
// 计时、平均间隔按全部重置记录算（和其他追踪站一致）；另外记下最近一次"全员自动"的重置
function resetStats(prod) {
  const all = A.productResets(resets, prod.id);
  const events = all;
  const gaps = events.slice(0, -1).map((e, i) => Date.parse(e.at) - Date.parse(events[i + 1].at));
  const sorted = [...gaps].sort((a, b) => a - b);
  const last = events[0];
  const waited = last ? now - Date.parse(last.at) : 0;
  return {
    all,
    events,
    last,
    waited,
    avg: gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0,
    median: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0,
    longest: Math.max(waited, ...gaps, 0),
    allAuto: A.lastAllAuto(all),
    allAutoLine: A.allAutoLine(all, now),
  };
}

// ---------------- 动态条目（静态版，用于首页预渲染和归档页） ----------------
const rowHtml = (x, { full = false } = {}) => {
  const p0 = parts(x.publishedAt);
  return `<article class="row cat-${esc(x.category)}${full ? ' static' : ''}">
  <time class="r-time" datetime="${esc(x.publishedAt)}" data-vendor="${esc(vname(x.vendor))}"><b>${p0.month}.${p0.day}</b><span>${p0.hour}:${p0.minute}</span></time>
  <span class="r-vendor">${vlogo(x.vendor)}<span>${esc(vname(x.vendor))}</span></span>
  <div class="r-main">
    <h3 class="r-title"><a href="${esc(A.itemPath(x) || linkOf(x.url))}"${A.itemPath(x) ? '' : ' target="_blank" rel="noopener"'}>${esc(x.title)}</a>${A.isMajor(x) ? '<span class="badge hot">重要</span>' : ''}</h3>
    ${x.summary ? `<p class="r-sum">${esc(x.summary)}</p>` : ''}
    ${full ? `<div class="it-src">${x.originalTitle && x.originalTitle !== x.title ? `${esc(x.originalTitle)} · ` : ''}${esc(x.sourceName || '')} · ${esc(domain(x.url))}</div>` : ''}
  </div>
  <span class="r-tag">${esc(CAT[x.category])}</span>
  <a class="r-go" href="${esc(linkOf(x.url))}" target="_blank" rel="noopener" aria-label="打开原文">→</a>
</article>`;
};

const byDay = new Map();
for (const x of allItems) {
  const k = dayKey(x.publishedAt);
  if (!byDay.has(k)) byDay.set(k, []);
  byDay.get(k).push(x);
}
const days = [...byDay.keys()].sort().reverse();

// ================= 1. 首页（预渲染） =================
{
  let html = await readFile(p('dist/index.html'), 'utf8');
  const title = `${NAME}｜AI 厂商动态与额度重置`;
  const jsonLd = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'WebSite', name: NAME, alternateName: S.siteNameEn, url: `${SITE}/`, description: S.siteDescription, inLanguage: 'zh-CN', publisher: { '@id': `${SITE}/#org` } },
    { ...ORG, '@id': `${SITE}/#org` },
  ] };
  html = html
    .replace('href="/styles.css"', `href="${asset.css}"`)
    .replace('src="/shared.js"', `src="${asset.shared}"`)
    .replace('src="/app.js"', `src="${asset.app}"`)
    .replaceAll('__SITE_NAME__', esc(NAME))
    .replaceAll('__SITE_NAME_EN__', esc(NAME_EN))
    .replaceAll('__SITE_TAGLINE__', esc(TAGLINE))
    .replaceAll('__LAUNCH_DATE__', esc(S.launchDate || ''))
    .replace('<!--BUILD:HEAD-->', `${headTags({ title, desc: S.siteDescription, path: '/' })}\n  ${ldScript(jsonLd)}`);

  // 首屏各块全部预渲染（和 app.js 用同一套函数），JS 加载后只是用最新数据原样刷新，页面不跳动
  const ui0 = { cat: 'all', vendor: 'all', important: false };
  const radar = A.radarHtml(homeItems, { now, headlineId: headline?.id });
  const fill = {
    HEADLINE: A.headlineHtml(headline, { now, launch: S.launchDate }),
    RSECTORS: radar.sectors,
    RBLIPS: radar.blips,
    RCAP: esc(radar.cap),
    GLANCE: A.glanceHtml({ items: homeItems, resets, status, now }),
    TABS: A.tabsHtml(homeItems, ui0),
    VCHIPS: A.vendorChipsHtml(homeItems, ui0),
    FEED: A.quietNoteHtml(homeItems, meta.updatedAt, now) + A.feedChunk(A.feedState(A.filterItems(homeItems, ui0)), 40, { now, selfHost }),
    DIGEST: A.digestHtml(digest, homeItems, now),
    TRENDS: A.trendsHtml(homeItems, now),
    VENDORS: A.vendorsHtml(homeItems, now, ui0),
    LINKS: footLinks(),
    TABBAR: tabbar('/'),
    HOT: A.hotPanelHtml(hot, S.hot?.homeCount || 5),
  };
  for (const [k, v] of Object.entries(fill)) {
    if (!html.includes(`<!--BUILD:${k}-->`)) throw new Error(`index.html 里缺少 <!--BUILD:${k}-->`);
    html = html.replace(`<!--BUILD:${k}-->`, () => v); // 用函数替换，避免内容里的 $ 被当成替换模式
  }
  await out('index.html', html);
}

// ================= 2. 雷达页 =================
const radarPage = A.radarHtml(homeItems, { now, headlineId: headline?.id });
await out(
  'radar/index.html',
  layout({
    title: `雷达：近 7 天 AI 厂商动态分布 | ${NAME}`,
    desc: '把最近 7 天各家 AI 厂商的动态画成雷达图：按厂商分区，越靠近中心越新。',
    path: '/radar/',
    active: '/radar/',
    kind: 'radar',
    app: true,
    body: `
    <p class="crumb"><a href="/">首页</a> / 雷达</p>
    <h1>雷达</h1>
    <p class="lede">每条动态都是一个光点：按厂商分区，越靠近中心越新，越大越重要。重叠在一起的几条会合成一个带数字的点。扫描线扫过时光点会闪亮，点一下看详情；鼠标停在雷达上时扫描会暂停。</p>
    <div class="radar-range" id="radar-range" role="group" aria-label="时间范围"><button type="button" data-days="1" aria-pressed="false">24 小时</button><button type="button" data-days="3" aria-pressed="false">3 天</button><button type="button" data-days="7" aria-pressed="true">7 天</button><button type="button" data-days="30" aria-pressed="false">30 天</button></div>
    <div class="radar-page">
      <div class="radar-box">
        <div class="radar" id="radar">
          <svg class="radar-grid" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="98"/><circle cx="100" cy="100" r="73.5"/><circle cx="100" cy="100" r="49"/><circle cx="100" cy="100" r="24.5"/><line x1="100" y1="2" x2="100" y2="198"/><line x1="2" y1="100" x2="198" y2="100"/></svg>
          <div class="radar-sweep" id="radar-sweep"></div>
          <div class="radar-sectors" id="radar-sectors" aria-hidden="true">${radarPage.sectors}</div>
          <div class="radar-blips" id="radar-blips">${radarPage.blips}</div>
          <div class="radar-core"></div>
        </div>
        <p class="radar-cap" id="radar-cap">${esc(radarPage.cap)}</p>
        <div class="radar-legend">${CATS.map((c) => `<span style="--card-c:var(--c-${c})"><i></i>${CAT[c]}</span>`).join('')}</div>
      </div>
      <aside class="panel radar-detail" id="radar-detail">${A.radarDetailHtml(homeItems.find((x) => x.id === radarPage.focusId), now) || '<p class="sub">点雷达上的光点查看详情</p>'}</aside>
    </div>`,
  }),
);

// ================= 3. 额度：总览页 + 各产品页 =================
await out(
  'reset/index.html',
  layout({
    title: `AI 额度重置记录：Claude / Codex / Gemini 多久没重置了 | ${NAME}`,
    desc: `Claude、Codex、Gemini 额度重置计时：${resets.products.map((x) => { const st = resetStats(x); return `${pname(x)} 已 ${Math.floor(st.waited / DAY)} 天`; }).join('，')}。附每次重置的官方原帖。`,
    path: '/reset/',
    active: '/reset/',
    kind: 'resets',
    app: true,
    body: `
    <p class="crumb"><a href="/">首页</a> / 额度重置</p>
    <h1>额度重置</h1>
    <p class="lede">各家官方宣布的额度重置记录和计时。"距上次重置"按最近一次重置算，不论范围，和其他追踪站一致；这次只给哪些套餐、是否需要自己领取，标在计时下面，不是全员自动的会另外写出上次全员自动重置的时间。这里记的是厂商临时宣布的重置，个人账号每周到点自动刷新的额度请在产品的用量设置里查看。记录同步自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，并以 <a href="https://codex-resets.com" target="_blank" rel="noopener">codex-resets.com</a>（Codex）、<a href="https://claudereset.org" target="_blank" rel="noopener">claudereset.org</a>（Claude）、<a href="https://gemini-resets.com" target="_blank" rel="noopener">gemini-resets.com</a>（Gemini） 作备用，谁先收录用谁的，每条都能点开原帖核对。时间均为北京时间（UTC+8）。</p>
    <div class="reset-grid" id="reset-grid" style="margin-top:22px">${A.resetCardsHtml(resets, now)}</div>`,
  }),
);
for (const prod of resets.products) {
  const st = resetStats(prod);
  const short = pname(prod);
  const title = `${short} 额度重置记录：上次重置是什么时候 | ${NAME}`;
  const desc = st.last
    ? `${short} 上一次额度重置是 ${cnDate(st.last.at, true)}（北京时间），距今 ${dur(st.waited)}（${A.resetInfo(st.last).scopeLabel}${A.resetInfo(st.last).banked ? '，需领取' : ''}）；已记录 ${st.events.length} 次${st.avg ? `，平均 ${dur(st.avg)}一次` : ''}。附每次重置的官方原帖和适用范围。`
    : `${short} 额度重置记录与计时。`;
  const rows = st.all
    .map((e) => `<tr${A.resetInfo(e).allAuto ? '' : ' class="off"'}><td>${esc(cnDate(e.at, true))}</td><td>${A.resetBadges(e)}</td><td>${esc(e.note || '')}</td><td>${e.url ? `<a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">原帖 ↗</a>` : ''}</td></tr>`)
    .join('');
  const others = resets.products.filter((x) => x.id !== prod.id).map((x) => `<a href="/reset/${esc(x.id)}/">${esc(x.name)}</a>`).join(' · ');
  const body = `
    <p class="crumb"><a href="/">首页</a> / <a href="/reset/">额度重置</a> / ${esc(short)}</p>
    <h1>${esc(short)} 额度重置记录</h1>
    <p class="lede">${esc(prod.scope || '')}。${esc(prod.note || '')}</p>
    <section class="rc page-rc" style="--card-c:${vcolor(prod.vendor)}">
      <div class="rc-label">距上次重置</div>
      ${st.last ? `<div class="odo" data-since="${Date.parse(st.last.at)}">${Math.floor(st.waited / DAY)} 天</div>
      <p class="rc-scope">这次：${A.resetBadges(st.last)}${st.last.usableUntil ? `<span class="rc-until">${esc(A.untilText(st.last, now))}</span>` : ''}</p>
      ${st.allAutoLine ? `<p class="rc-alt">${esc(st.allAutoLine)}</p>` : ''}` : '<div class="odo empty">暂无记录</div>'}
      ${st.last ? `<div class="kv"><div><span>上次重置</span><b>${esc(cnDate(st.last.at, true))}</b></div><div><span>累计</span><b>${st.events.length} 次</b></div>${st.avg ? `<div><span>平均间隔</span><b>${esc(dur(st.avg))}</b></div><div><span>中位间隔</span><b>${esc(dur(st.median))}</b></div>` : ''}<div><span>最长间隔</span><b>${esc(dur(st.longest))}</b></div></div>` : ''}
      ${st.last?.note ? `<blockquote class="quote">${esc(st.last.note)}</blockquote>` : ''}
    </section>
    <h2>全部记录（${st.all.length} 条）</h2>
    <p class="sub">"距上次重置"按最近一次重置算，不论范围，和其他追踪站一致；这次只给哪些套餐、是否需要自己领取，标在计时下面，不是全员自动的会另外写出上次全员自动重置的时间。这里记的是厂商临时宣布的重置，个人账号每周到点自动刷新的额度请在产品的用量设置里查看。</p>
    <div class="table-wrap"><table class="table"><thead><tr><th>时间（北京时间）</th><th>范围 / 方式</th><th>官方说明</th><th>来源</th></tr></thead><tbody>${rows || '<tr><td colspan="4">暂无记录</td></tr>'}</tbody></table></div>
    <h2>常见问题</h2>
    <div class="faq">
      <h3>${esc(short)} 多久重置一次？</h3>
      <p>${st.avg ? `按已记录的 ${st.events.length} 次计算（包括只给部分套餐和需要领取的），平均约 ${esc(dur(st.avg))}一次，中位数 ${esc(dur(st.median))}，最长一次间隔 ${esc(dur(st.longest))}。这类重置没有固定周期，历史间隔不能预测下一次，通常在新模型发布、故障补偿或里程碑庆祝时由官方人员宣布。` : '暂无足够记录。'}</p>
      <h3>怎么第一时间知道重置了？</h3>
      <p>本页每 30 分钟同步一次记录；也可以订阅 <a href="/resets.xml">重置 RSS</a>。</p>
      <h3>数据从哪来？</h3>
      <p>记录同步自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，并以 <a href="https://codex-resets.com" target="_blank" rel="noopener">codex-resets.com</a>（Codex）、<a href="https://claudereset.org" target="_blank" rel="noopener">claudereset.org</a>（Claude）、<a href="https://gemini-resets.com" target="_blank" rel="noopener">gemini-resets.com</a>（Gemini） 作备用，谁先收录用谁的，它汇总了官方人员在 X 上的公告，每条都附原帖链接，可自行核对。</p>
    </div>
    <p class="more-link">其他额度：${others}</p>`;
  await out(`reset/${prod.id}/index.html`, layout({ title, desc, path: `/reset/${prod.id}/`, body, active: '/reset/', ld: [faqLd(body)] }));
}

// ================= 4. 状态页 =================
await out(
  'status/index.html',
  layout({
    title: `Claude / OpenAI / Gemini 服务状态与近 30 天故障 | ${NAME}`,
    desc: '汇总 Anthropic、OpenAI、Google 官方状态页最近 30 天的故障记录。大故障之后，厂商有时会给全员重置额度。',
    path: '/status/',
    active: '/status/',
    kind: 'status',
    app: true,
    body: `
    <p class="crumb"><a href="/">首页</a> / 服务状态</p>
    <h1>服务状态</h1>
    <p class="lede">各家官方状态页最近 30 天的故障。柱子是每天的故障数，悬停查看；大故障之后，厂商有时会给全员重置额度。时间均为北京时间（UTC+8）。</p>
    <div class="status-grid" id="status-grid" style="margin-top:22px">${A.statusCardsHtml(status, now)}</div>`,
  }),
);

// ================= 4b. 社区热议 /hot/ =================
await out(
  'hot/index.html',
  layout({
    title: `社区热议：AI 圈今天在讨论什么 | ${NAME}`,
    desc: '汇总 Hacker News、V2EX、GitHub 趋势榜、Hugging Face 上和 AI 相关的热门讨论、热门项目和模型，每天更新多次。社区内容，非官方消息。',
    path: '/hot/',
    active: '/hot/',
    body: `
    <p class="crumb"><a href="/">首页</a> / 社区热议</p>
    <h1>社区热议</h1>
    <p class="lede">Hacker News、V2EX、GitHub 趋势榜、Hugging Face 上和 AI 相关、正在被热议的内容，按热度排序，每天更新多次。<b>这些是社区内容，不是官方消息</b>，传闻和个人体验请自行判断；官方动态请看<a href="/">首页</a>。${hot?.updatedAt ? `更新于 ${esc(cnDate(hot.updatedAt, true))}（北京时间）。` : ''}</p>
    <div style="margin-top:18px">${A.hotPageHtml(hot)}</div>`,
  }),
);

// ================= 5. 周刊 =================
const weeklyRange = (w) => `${cnDate(w.rangeStart)} – ${cnDate(Date.parse(w.rangeEnd) - 1000)}`;
const weeklyItems = (w) =>
  `<ol class="dg-list weekly-list">${w.items
    .map((x) => `<li><div>
      <a class="dg-title" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>
      ${x.why ? `<p class="dg-why"><b>为什么值得关注：</b>${esc(x.why)}</p>` : ''}
      ${x.summary ? `<p class="dg-why">${esc(x.summary)}</p>` : ''}
      <div class="dg-meta">${vlogo(x.vendor)}${esc(vname(x.vendor))} · ${esc(CAT[catOf(x.category)])} · ${esc(cnDate(x.publishedAt))}</div>
    </div></li>`)
    .join('')}</ol>`;
for (const w of weeklies) {
  const prev = weeklies.find((x) => x.issue === w.issue - 1);
  const next = weeklies.find((x) => x.issue === w.issue + 1);
  await out(
    `weekly/${w.week}/index.html`,
    layout({
      title: fitTitle(`周刊第 ${w.issue} 期：`, w.items[0]?.title, ` | ${NAME}`),
      desc: w.intro || `${weeklyRange(w)} 最值得关注的 5 条 AI 厂商动态。`,
      path: `/weekly/${w.week}/`,
      active: '/weekly/',
      type: 'article',
      ld: [{ '@context': 'https://schema.org', '@type': 'Article', headline: `周刊第 ${w.issue} 期：${w.items[0]?.title || ''}`.slice(0, 110), description: w.intro || '', datePublished: w.generatedAt, dateModified: w.generatedAt, inLanguage: 'zh-CN', image: `${SITE}/og.png`, author: ORG, publisher: ORG, mainEntityOfPage: `${SITE}/weekly/${w.week}/` }],
      body: `
      <p class="crumb"><a href="/">首页</a> / <a href="/weekly/">周刊</a> / 第 ${w.issue} 期</p>
      <h1>周刊第 ${w.issue} 期</h1>
      <p class="lede">${esc(weeklyRange(w))}${w.intro ? `　${esc(w.intro)}` : ''}</p>
      <section class="panel" style="margin-top:22px">${weeklyItems(w)}</section>
      <nav class="pager">${prev ? `<a href="/weekly/${prev.week}/">← 第 ${prev.issue} 期</a>` : '<span></span>'}${next ? `<a href="/weekly/${next.week}/">第 ${next.issue} 期 →</a>` : '<span></span>'}</nav>`,
    }),
  );
}
await out(
  'weekly/index.html',
  layout({
    title: `AI 周刊：每周最值得关注的 5 个变化 | ${NAME}`,
    desc: '每周从各大 AI 厂商的动态里挑出最值得关注的 5 条，附"为什么值得关注"。',
    path: '/weekly/',
    active: '/weekly/',
    body: `
    <p class="crumb"><a href="/">首页</a> / 周刊</p>
    <h1>周刊</h1>
    <p class="lede">每周一由 AI 从上一周的动态里挑出最值得关注的 5 条，写清楚为什么重要。也可以订阅 <a href="/weekly.xml">周刊 RSS</a>。</p>
    ${digest?.items?.length ? `<h2>这周到目前为止（近 7 天）</h2><section class="panel">${digest.intro ? `<p class="dg-intro">${esc(digest.intro)}</p>` : ''}${weeklyItems(digest)}</section>` : ''}
    <h2>往期</h2>
    ${weeklies.length ? `<ul class="archive">${weeklies.map((w) => `<li><a href="/weekly/${w.week}/"><b>第 ${w.issue} 期</b><span>${esc(w.week.slice(5))} 起</span><em>${esc(w.items[0]?.title || '')}</em></a></li>`).join('')}</ul>` : '<p class="sub">第一期会在下周一生成。</p>'}`,
  }),
);

// ================= 6. 每日归档 =================
for (let i = 0; i < days.length; i++) {
  const k = days[i];
  const its = byDay.get(k);
  const date = cnDate(`${k}T12:00:00+08:00`);
  const top = its.filter((x) => x.importance >= 4 && !x.synthetic).concat(its).slice(0, 3).map((x) => x.title);
  const title = fitTitle(`${date} AI 动态：`, top[0], ` | ${NAME}`);
  const desc = `${date}共 ${its.length} 条 AI 厂商动态：${[...new Set(top)].join('；')}。`;
  const prev = days[i + 1], next = days[i - 1];
  const body = `
    <p class="crumb"><a href="/">首页</a> / <a href="/news/">按日期浏览</a> / ${esc(date)}</p>
    <h1>${esc(date)} AI 动态</h1>
    <p class="lede">共 ${its.filter((x) => !x.synthetic).length} 条资讯${its.some((x) => x.synthetic) ? `、${its.filter((x) => x.synthetic).length} 次额度重置` : ''}，来自各厂商官方博客、更新日志、状态页、模型平台等；中文摘要由 AI 整理。</p>
    <div class="rows" style="margin-top:20px">${its.map((x) => rowHtml(x, { full: true })).join('')}</div>
    <nav class="pager">${prev ? `<a href="/news/${prev}/">← ${esc(cnDate(`${prev}T12:00:00+08:00`))}</a>` : '<span></span>'}${next ? `<a href="/news/${next}/">${esc(cnDate(`${next}T12:00:00+08:00`))} →</a>` : '<span></span>'}</nav>`;
  await out(`news/${k}/index.html`, layout({ title, desc, path: `/news/${k}/`, body, type: 'article', active: '/news/', ld: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: `${date} AI 动态`, description: desc, url: `${SITE}/news/${k}/`, inLanguage: 'zh-CN', isPartOf: { '@type': 'WebSite', name: NAME, url: `${SITE}/` }, mainEntity: { '@type': 'ItemList', numberOfItems: its.length, itemListElement: its.slice(0, 50).map((x, n) => ({ '@type': 'ListItem', position: n + 1, name: x.title, url: A.itemPath(x) ? `${SITE}${A.itemPath(x)}` : /^https?:/.test(x.url || '') ? x.url : `${SITE}${x.url}` })) } }] }));
}
{
  const byMonth = new Map();
  for (const k of days) {
    const m = k.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(k);
  }
  const body = `
    <p class="crumb"><a href="/">首页</a> / 按日期浏览</p>
    <h1>按日期浏览</h1>
    <p class="lede">共 ${allItems.length} 条动态（含 ${allItems.length - items.length} 条额度重置记录），覆盖 ${days.length} 天，日期按北京时间（UTC+8）划分。</p>
    ${[...byMonth.entries()]
      .map(([m, ks]) => `<h2>${+m.slice(0, 4)}年${+m.slice(5, 7)}月</h2><ul class="archive">${ks
        .map((k) => { const it = byDay.get(k); const best = it.find((x) => x.importance >= 4 && !x.synthetic) || it[0]; return `<li><a href="/news/${k}/"><b>${+k.slice(8, 10)}日</b><span>${it.length} 条</span><em>${esc(best.title)}</em></a></li>`; })
        .join('')}</ul>`)
      .join('')}`;
  await out('news/index.html', layout({ title: `按日期浏览 AI 动态 | ${NAME}`, desc: `${NAME}历史动态归档，按日期查看各大 AI 厂商的新模型、新功能、额度价格和服务状态。`, path: '/news/', body, active: '/news/' }));
}

// ================= 6b. 每条动态的详情页 /item/<12 位码>/ =================
// 可分享的固定地址：中文标题、摘要、原文、来源，加上同厂商和同一天的相关动态
const itemPages = [];
{
  const feedSince = Date.parse(feed.since || 0) || 0;
  const byVendor = new Map();
  for (const x of items) {
    if (!byVendor.has(x.vendor)) byVendor.set(x.vendor, []);
    byVendor.get(x.vendor).push(x);
  }
  const seen = new Map();
  const titleCount = new Map(); // 标题相同的（比如同一模型的不同版本），网页标题后面加日期区分
  for (const x of items) titleCount.set(x.title, (titleCount.get(x.title) || 0) + 1);
  const linkLi = (y) => `<li><a href="${A.itemPath(y)}">${esc(y.title)}</a><span>${esc(vname(y.vendor))} · ${esc(cnDate(y.publishedAt))}</span></li>`;
  for (const x of items) {
    const slug = A.itemSlug(x.id);
    if (seen.has(slug)) { console.warn(`⚠ 详情页地址码重复：${x.id} 和 ${seen.get(slug)}，跳过后者`); continue; }
    seen.set(slug, x.id);
    const path = `/item/${slug}/`;
    const k = dayKey(x.publishedAt);
    const date = cnDate(`${k}T12:00:00+08:00`);
    const t = Date.parse(x.publishedAt);
    const sameVendor = (byVendor.get(x.vendor) || []).filter((y) => y !== x && Math.abs(Date.parse(y.publishedAt) - t) < 30 * DAY).slice(0, 6);
    const sameDay = (byDay.get(k) || []).filter((y) => y.id !== x.id && !y.synthetic && y.vendor !== x.vendor).slice(0, 8);
    const tr = A.translateUrl(x.url, selfHost);
    const body = `
    <p class="crumb"><a href="/">首页</a> / <a href="/news/">按日期浏览</a> / <a href="/news/${k}/">${esc(date)}</a> / 动态详情</p>
    <article class="item-page" style="--card-c:var(--c-${esc(x.category)})">
      <div class="hl-meta" style="margin-top:0">${vlogo(x.vendor)}<b>${esc(vname(x.vendor))}</b><span class="r-tag">${esc(CAT[x.category])}</span><time datetime="${esc(x.publishedAt)}">${esc(cnDate(x.publishedAt, true))}（北京时间）</time>${A.isMajor(x) ? '<span class="badge hot">重要</span>' : ''}</div>
      <h1>${esc(x.title)}</h1>
      ${x.summary ? `<p class="lede">${esc(x.summary)}</p>` : ''}
      <dl class="item-facts">
        ${x.originalTitle && x.originalTitle !== x.title ? `<div><dt>原文标题</dt><dd>${esc(x.originalTitle)}</dd></div>` : ''}
        <div><dt>来源</dt><dd>${esc(x.sourceName || '')}${x.url ? ` · ${esc(domain(x.url))}` : ''}</dd></div>
        ${x.also?.length ? `<div><dt>也见于</dt><dd>${x.also.map((a) => `<a href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener">${esc(a.sourceName || domain(a.url))}</a>`).join('、')}</dd></div>` : ''}
      </dl>
      <div class="hl-actions"><a class="btn" href="${esc(linkOf(x.url))}" target="_blank" rel="noopener">阅读原文 ↗</a>${tr ? `<a class="ghost-btn" href="${esc(tr)}" target="_blank" rel="noopener nofollow">机翻阅读 ↗</a>` : ''}${t >= feedSince ? `<a class="ghost-btn" href="/?focus=${encodeURIComponent(x.id)}">在首页列表中查看</a>` : ''}</div>
      <p class="sub">中文标题和摘要由 AI 根据原文整理，可能有误，请以原文为准。</p>
    </article>
    ${sameVendor.length ? `<h2>${esc(vname(x.vendor))} 近期动态</h2><ul class="item-links">${sameVendor.map(linkLi).join('')}</ul>` : ''}
    ${sameDay.length ? `<h2>同一天的其他动态</h2><ul class="item-links">${sameDay.map(linkLi).join('')}</ul>` : ''}
    <p class="more-link"><a href="/news/${k}/">← ${esc(date)}的全部动态</a></p>`;
    const desc = (x.summary || x.title).replace(/\s+/g, ' ').slice(0, 150);
    await out(`item/${slug}/index.html`, layout({
      title: fitTitle('', x.title, `${titleCount.get(x.title) > 1 ? `（${cnDate(x.publishedAt)}）` : ''} | ${NAME}`),
      desc,
      path,
      body,
      type: 'article',
      active: '/news/',
      ld: [{ '@context': 'https://schema.org', '@type': 'NewsArticle', headline: x.title.slice(0, 110), description: desc, datePublished: x.publishedAt, dateModified: x.publishedAt, inLanguage: 'zh-CN', image: `${SITE}/og.png`, author: ORG, publisher: ORG, isBasedOn: x.url, mainEntityOfPage: `${SITE}${path}` }],
    }));
    itemPages.push({ path, lastmod: x.publishedAt });
    // 被合并掉的旧条目：旧地址跳到合并后的这一页（搜索引擎按 canonical 归到新页）
    for (const old of x.mergedIds || []) {
      const oldSlug = A.itemSlug(old);
      if (seen.has(oldSlug)) continue;
      seen.set(oldSlug, old);
      await out(`item/${oldSlug}/index.html`, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="robots" content="noindex"><link rel="canonical" href="${SITE}${path}"><meta http-equiv="refresh" content="0; url=${path}"><title>${esc(x.title)}</title></head><body><p>这条动态已合并，<a href="${path}">前往新页面</a>。</p></body></html>`);
    }
  }
}

// ================= 7. 关于页 / 404 =================
{
  const srcList = sources.filter((s) => !s.disabled).map((s) => `<li>${esc(s.name || s.id)}</li>`).join('');
  const body = `
    <p class="crumb"><a href="/">首页</a> / 关于</p>
    <h1>关于${esc(NAME)}</h1>
    <p class="lede slogan">${esc(TAGLINE)}</p>
    <p>${esc(NAME)}（${esc(NAME_EN)}）是一本 AI 行业的航行日志。<b>跃迁</b>是新模型、新功能这样的阶跃式变化；<b>潮汐</b>是额度的涨落与重置、服务的起伏——有规律可循，又总在意料之外。我们把这两类变化按时间记下来，方便你随时查看。</p>
    <p>${esc(S.siteDescription)}</p>
    <h2>它是怎么运转的</h2>
    <p>每 30 分钟自动抓取一次各厂商的官方博客、更新日志、GitHub 发布、模型平台和状态页；新内容由 AI 整理成中文标题和摘要，分成模型发布、功能更新、额度与价格、官方动态、服务状态五类。额度重置记录同步自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，并以 <a href="https://codex-resets.com" target="_blank" rel="noopener">codex-resets.com</a>（Codex）、<a href="https://claudereset.org" target="_blank" rel="noopener">claudereset.org</a>（Claude）、<a href="https://gemini-resets.com" target="_blank" rel="noopener">gemini-resets.com</a>（Gemini） 作备用（Codex 另有 <a href="https://codex-resets.com" target="_blank" rel="noopener">codex-resets.com</a> 作备用，谁先收录用谁的），每条附官方原帖。每周一由 AI 挑出上一周最值得关注的 5 条，生成周刊。</p>
    <h2>信息源</h2>
    <ul class="src-list">${srcList}</ul>
    <h2>订阅</h2>
    <p><a href="/rss.xml">动态 RSS</a> · <a href="/resets.xml">额度重置 RSS</a> · <a href="/weekly.xml">周刊 RSS</a></p>
    <h2>免责声明</h2>
    <p>本站为非官方聚合站，与各 AI 厂商无关联，厂商名称和标识仅用于标明信息来源。厂商图标来自 <a href="https://simpleicons.org" target="_blank" rel="noopener">Simple Icons</a>（CC0），商标归各自公司所有。内容以官方原文为准，AI 生成的摘要可能有误。如有错误或需要删改的内容，请通过下方方式联系。</p>
    <h2>联系</h2>
    <p>${contactLinks.length ? contactLinks.join(' · ') : '暂未设置'}</p>`;
  await out('about/index.html', layout({ title: `关于 | ${NAME}`, desc: `${NAME}是什么、数据从哪来、如何联系。`, path: '/about/', body, active: '/about/' }));
  await out('404.html', layout({ title: `页面不存在 | ${NAME}`, desc: '页面不存在', path: '/404', body: `<h1>页面不存在</h1><p class="lede">这个页面可能已经移走了。<a href="/">回到首页</a> 或 <a href="/news/">按日期浏览</a>。</p>` }));
}

// ================= 8. RSS / sitemap / robots / llms.txt =================
const xmlEsc = (s) => esc(s).replace(/&#39;/g, '&apos;');
const rss = (title, desc, path, entries) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${xmlEsc(title)}</title>
  <link>${SITE}/</link>
  <description>${xmlEsc(desc)}</description>
  <language>zh-CN</language>
  <lastBuildDate>${new Date(now).toUTCString()}</lastBuildDate>
  <atom:link href="${SITE}${path}" rel="self" type="application/rss+xml"/>
${entries.join('\n')}
</channel>
</rss>
`;
await out(
  'rss.xml',
  rss(`${NAME} · 动态`, S.siteDescription, '/rss.xml', items.slice(0, 60).map((x) => `  <item>
    <title>${xmlEsc(`[${CAT[x.category]}] ${x.title}`)}</title>
    <link>${xmlEsc(`${SITE}${A.itemPath(x)}`)}</link>
    <guid isPermaLink="false">${xmlEsc(x.id)}</guid>
    <pubDate>${new Date(x.publishedAt).toUTCString()}</pubDate>
    <category>${xmlEsc(vname(x.vendor))}</category>
    <description>${xmlEsc(`${x.summary || ''}${x.summary ? '\n' : ''}来源：${x.sourceName || domain(x.url)}\n原文：${safeUrl(x.url)}`)}</description>
  </item>`)),
);
const prodName = Object.fromEntries(resets.products.map((x) => [x.id, pname(x)]));
await out(
  'resets.xml',
  rss(`${NAME} · 额度重置`, 'Claude / Codex / Gemini 额度重置提醒（含适用范围）', '/resets.xml', [...resets.events]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 40)
    .map((e) => `  <item>
    <title>${xmlEsc(A.resetTitle(prodName[e.product] || e.product, e))}</title>
    <link>${xmlEsc(e.url ? safeUrl(e.url) : `${SITE}/reset/${e.product}/`)}</link>
    <guid isPermaLink="false">${xmlEsc(e.trackerId || `${e.product}:${e.at}`)}</guid>
    <pubDate>${new Date(e.at).toUTCString()}</pubDate>
    <description>${xmlEsc(`${e.note || ''}\n完整记录：${SITE}/reset/${e.product}/`)}</description>
  </item>`)),
);
await out(
  'weekly.xml',
  rss(`${NAME} · 周刊`, '每周最值得关注的 5 个 AI 厂商动态', '/weekly.xml', weeklies.map((w) => `  <item>
    <title>${xmlEsc(`周刊第 ${w.issue} 期：${w.items[0]?.title || ''}`)}</title>
    <link>${SITE}/weekly/${w.week}/</link>
    <guid isPermaLink="true">${SITE}/weekly/${w.week}/</guid>
    <pubDate>${new Date(w.generatedAt).toUTCString()}</pubDate>
    <description>${xmlEsc(`${w.intro || ''}\n${w.items.map((x, i) => `${i + 1}. ${x.title}${x.why ? ` —— ${x.why}` : ''}`).join('\n')}`)}</description>
  </item>`)),
);

const urls = [
  { loc: '/', lastmod: meta.updatedAt, freq: 'hourly', pri: '1.0' },
  { loc: '/reset/', lastmod: resets.events[0]?.at, freq: 'daily', pri: '0.9' },
  ...resets.products.map((x) => ({ loc: `/reset/${x.id}/`, lastmod: resetStats(x).last?.at, freq: 'daily', pri: '0.9' })),
  { loc: '/status/', lastmod: meta.updatedAt, freq: 'hourly', pri: '0.7' },
  { loc: '/radar/', lastmod: meta.updatedAt, freq: 'hourly', pri: '0.5' },
  { loc: '/hot/', lastmod: hot?.updatedAt, freq: 'hourly', pri: '0.5' },
  { loc: '/weekly/', lastmod: digest?.generatedAt, freq: 'daily', pri: '0.8' },
  ...weeklies.map((w) => ({ loc: `/weekly/${w.week}/`, lastmod: w.generatedAt, freq: 'monthly', pri: '0.7' })),
  { loc: '/news/', lastmod: items[0]?.publishedAt, freq: 'daily', pri: '0.7' },
  ...days.map((k) => ({ loc: `/news/${k}/`, lastmod: byDay.get(k)[0].publishedAt, freq: k === days[0] ? 'hourly' : 'monthly', pri: '0.6' })),
  { loc: '/about/', freq: 'monthly', pri: '0.3' },
  ...itemPages.map((p) => ({ loc: p.path, lastmod: p.lastmod, freq: 'monthly', pri: '0.5' })),
];
await out('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${SITE}${u.loc}</loc>${u.lastmod ? `<lastmod>${new Date(u.lastmod).toISOString()}</lastmod>` : ''}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join('\n')}
</urlset>
`);
// /data/ 不能禁止：Google 渲染页面时要读这些 JSON
await out('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
// 网站清单：手机"添加到主屏幕"时用的名称和图标（名称跟着 settings.json 走）
await out('manifest.webmanifest', JSON.stringify({
  name: NAME,
  short_name: NAME,
  description: S.siteDescription,
  lang: 'zh-CN',
  start_url: '/',
  display: 'standalone',
  background_color: '#07090d',
  theme_color: '#07090d',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
  ],
}, null, 2));
await out('llms.txt', `# ${NAME}

> ${S.siteDescription}

## 额度重置（每 30 分钟同步，数据来源 claude-resets.com，备用 codex-resets.com / claudereset.org / gemini-resets.com）
${resets.products.map((x) => { const st = resetStats(x); return `- [${x.name}](${SITE}/reset/${x.id}/)：${st.last ? `上次重置 ${new Date(st.last.at).toISOString()}（${A.resetInfo(st.last).scopeLabel}${A.resetInfo(st.last).banked ? '，需领取' : ''}）${st.allAuto && st.allAuto !== st.last ? `，上次全员自动重置 ${new Date(st.allAuto.at).toISOString()}` : ''}，累计 ${st.events.length} 次` : '暂无记录'}`; }).join('\n')}

## 动态
- [最新动态 RSS](${SITE}/rss.xml)
- [周刊](${SITE}/weekly/)
- [按日期浏览](${SITE}/news/)
- 数据 JSON：${SITE}/data/feed.json（近 ${feed.days || 60} 天）；完整历史按月份在 ${SITE}/data/archive/YYYY-MM.json（字段：title, summary, category, vendor, url, publishedAt）

## 关于
- [关于本站](${SITE}/about/)
`);

console.log(`✓ 构建完成：首页 + 雷达/额度/状态/周刊页 + ${itemPages.length} 个详情页 + ${resets.products.length} 个重置页 + ${weeklies.length} 期周刊 + ${days.length} 个日期页 + RSS×3 + sitemap（${urls.length} 个网址）`);
