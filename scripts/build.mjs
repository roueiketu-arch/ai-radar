#!/usr/bin/env node
// 构建：把 site/ 复制到 dist/，并用 site/data 里的数据生成
//   - 预渲染首页（搜索引擎不执行 JS 也能看到内容）
//   - 重置专题页 /reset/<产品>/、每日归档 /news/<日期>/、归档目录 /news/、关于页 /about/、404
//   - rss.xml（动态）、resets.xml（全员重置）、sitemap.xml、robots.txt、llms.txt
// 用法：node scripts/build.mjs   （deploy 工作流在发布前自动运行）
import { cp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { p, readJson } from './lib/util.mjs';

const S = await readJson(p('config/settings.json'));
const sources = await readJson(p('config/sources.json'));
const SITE = S.siteUrl.replace(/\/$/, '');
const NAME = S.siteName;
const DIST = p('dist');

const feed = await readJson(p('site/data/feed.json'), { items: [] });
const resets = await readJson(p('site/data/resets.json'), { products: [], events: [] });
const meta = await readJson(p('site/data/meta.json'), {});

await rm(DIST, { recursive: true, force: true });
await cp(p('site'), DIST, { recursive: true });

// ---------------- 工具 ----------------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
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
const dur = (ms) => {
  const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / 3600000);
  return d ? `${d} 天${h ? ` ${h} 小时` : ''}` : `${h} 小时`;
};
const CAT = { model: '新模型', feature: '新功能', statement: '官方动态', tip: '使用技巧', other: '其他' };
const VENDOR = { Qwen: 'Qwen 通义', Moonshot: 'Kimi', Zhipu: '智谱 GLM', Other: '其他' };
const vname = (v) => VENDOR[v] || v;
const VCOLOR = { Anthropic: '#d97757', OpenAI: '#10a37f', Google: '#4c8bf5' };
const now = Date.now();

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

function headTags({ title, desc, path, type = 'website' }) {
  const url = `${SITE}${path}`;
  return `<link rel="canonical" href="${esc(url)}">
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
  ${analytics}`;
}

const footLinks = () => `<nav class="foot-links" aria-label="站点链接">
  <a href="/about/">关于</a>
  <a href="/news/">按日期浏览</a>
  ${resets.products.map((x) => `<a href="/reset/${esc(x.id)}/">${esc(x.name.replace(/\s*额度$/, ''))}重置记录</a>`).join('')}
  <a href="/rss.xml">RSS 动态</a>
  <a href="/resets.xml">RSS 重置</a>
  ${contactLinks.join('')}
</nav>`;

// ---------------- 子页面通用布局 ----------------
function layout({ title, desc, path, body, type }) {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta name="theme-color" content="#07090d">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  ${headTags({ title, desc, path, type })}
  <script>try{var t=localStorage.getItem('theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}</script>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="bg-fx" aria-hidden="true"></div>
  <header class="top">
    <div class="wrap top-inner">
      <a class="brand" href="/" aria-label="${esc(NAME)}首页"><img src="/favicon.svg" alt="" width="28" height="28"><span>${esc(NAME)}</span></a>
      <nav class="top-nav" aria-label="页面导航"><a href="/#resets">额度重置</a><a href="/#status">服务状态</a><a href="/#feed">动态</a><a href="/news/">归档</a></nav>
      <div class="top-right">
        <button class="icon-btn" id="theme-btn" type="button" aria-label="切换深色 / 浅色">
          <svg class="i-sun" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <svg class="i-moon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        </button>
      </div>
    </div>
  </header>
  <main class="wrap page">${body}</main>
  <footer class="foot"><div class="wrap">${footLinks()}
    <p>非官方聚合站，内容以各厂商官方发布为准；中文摘要由 AI 整理，可能有误。额度重置记录来自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>。</p>
  </div></footer>
  <script src="/page.js" defer></script>
</body>
</html>`;
}

// ---------------- 重置数据统计 ----------------
function resetStats(prod) {
  const events = resets.events.filter((e) => e.product === prod.id).sort((a, b) => b.at.localeCompare(a.at));
  const gaps = events.slice(0, -1).map((e, i) => Date.parse(e.at) - Date.parse(events[i + 1].at));
  const last = events[0];
  const waited = last ? now - Date.parse(last.at) : 0;
  return {
    events,
    last,
    waited,
    avg: gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0,
    longest: Math.max(waited, ...gaps, 0),
  };
}

// ---------------- 动态条目 ----------------
const itemHtml = (x) => `<article class="it cat-${esc(x.category)}">
  <div class="it-meta"><span class="cat">${esc(CAT[x.category] || '其他')}</span><span class="vend">${esc(vname(x.vendor))}</span><time datetime="${esc(x.publishedAt)}">${esc(cnDate(x.publishedAt, true))}</time>${x.importance >= 4 ? '<span class="badge hot">重要</span>' : ''}</div>
  <h4><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a></h4>
  ${x.summary ? `<p class="it-sum static">${esc(x.summary)}</p>` : ''}
  <div class="it-src">${x.originalTitle && x.originalTitle !== x.title ? `${esc(x.originalTitle)} · ` : ''}${esc(x.sourceName || '')} · ${esc(domain(x.url))}</div>
</article>`;

const byDay = new Map();
for (const x of feed.items) {
  const k = dayKey(x.publishedAt);
  if (!byDay.has(k)) byDay.set(k, []);
  byDay.get(k).push(x);
}
const days = [...byDay.keys()].sort().reverse();

// ================= 1. 首页（预渲染） =================
{
  let html = await readFile(p('dist/index.html'), 'utf8');
  const title = `${NAME}｜新模型・新功能・额度重置`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: NAME,
    url: `${SITE}/`,
    description: S.siteDescription,
  };
  html = html.replace(
    '<!--BUILD:HEAD-->',
    `${headTags({ title, desc: S.siteDescription, path: '/' })}\n  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`,
  );
  html = html.replace(
    '<!--BUILD:RESETS-->',
    resets.products
      .map((prod) => {
        const st = resetStats(prod);
        return `<article class="rc" style="--card-c:${VCOLOR[prod.vendor] || '#ff6b3d'}">
          <div class="rc-top"><span><i class="vdot"></i>${esc(vname(prod.vendor))}</span><span class="tag">不定期</span></div>
          <h3><a href="/reset/${esc(prod.id)}/">${esc(prod.name)}</a></h3><p class="scope">${esc(prod.scope || '')}</p>
          <div class="rc-label">距上次全员重置</div>
          <div class="odo">${st.last ? `${Math.floor(st.waited / DAY)} 天` : '暂无记录'}</div>
          ${st.last ? `<p class="meter-text">上次：${esc(cnDate(st.last.at, true))}（北京时间）· 累计 ${st.events.length} 次${st.avg ? ` · 平均 ${dur(st.avg)}一次` : ''}</p>` : ''}
        </article>`;
      })
      .join(''),
  );
  html = html.replace(
    '<!--BUILD:FEED-->',
    days
      .slice(0, 3)
      .map((k) => `<div class="day"><h3 class="day-h">${esc(cnDate(`${k}T12:00:00+08:00`))}<small>${byDay.get(k).length} 条</small></h3><div class="items">${byDay.get(k).slice(0, 15).map(itemHtml).join('')}</div></div>`)
      .join('') + (days.length ? `<p class="more-link"><a href="/news/">查看全部历史动态 →</a></p>` : ''),
  );
  html = html.replace('<!--BUILD:LINKS-->', footLinks());
  await out('index.html', html);
}

// ================= 2. 重置专题页 =================
for (const prod of resets.products) {
  const st = resetStats(prod);
  const short = prod.name.replace(/\s*额度$/, '');
  const title = `${short} 额度重置记录：上次全员重置是什么时候 | ${NAME}`;
  const desc = st.last
    ? `${short} 上一次全员额度重置是 ${cnDate(st.last.at, true)}（北京时间），距今 ${dur(st.waited)}；已记录 ${st.events.length} 次${st.avg ? `，平均 ${dur(st.avg)}一次` : ''}。附每次重置的官方原帖。`
    : `${short} 全员额度重置记录与计时。`;
  const rows = st.events
    .map((e) => `<tr><td>${esc(cnDate(e.at, true))}</td><td>${esc(e.scope && !/^(all|everyone)$/i.test(e.scope) ? e.scope : '全员')}</td><td>${esc(e.note || '')}</td><td>${e.url ? `<a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">原帖 ↗</a>` : ''}</td></tr>`)
    .join('');
  const others = resets.products.filter((x) => x.id !== prod.id).map((x) => `<a href="/reset/${esc(x.id)}/">${esc(x.name)}</a>`).join(' · ');
  const body = `
    <p class="crumb"><a href="/">首页</a> / <a href="/#resets">额度重置</a> / ${esc(short)}</p>
    <h1>${esc(short)} 额度重置记录</h1>
    <p class="lede">${esc(prod.scope || '')}。${esc(prod.note || '')}</p>
    <section class="rc page-rc" style="--card-c:${VCOLOR[prod.vendor] || '#ff6b3d'}">
      <div class="rc-label">距上次全员重置</div>
      ${st.last ? `<div class="odo" data-since="${Date.parse(st.last.at)}">${Math.floor(st.waited / DAY)} 天</div>` : '<div class="odo empty">暂无记录</div>'}
      ${st.last ? `<div class="kv"><div><span>上次重置</span><b>${esc(cnDate(st.last.at, true))}</b></div><div><span>累计</span><b>${st.events.length} 次</b></div>${st.avg ? `<div><span>平均间隔</span><b>${esc(dur(st.avg))}</b></div>` : ''}<div><span>最长间隔</span><b>${esc(dur(st.longest))}</b></div></div>` : ''}
      ${st.last?.note ? `<blockquote class="quote">${esc(st.last.note)}</blockquote>` : ''}
    </section>
    <h2>全部记录</h2>
    <div class="table-wrap"><table class="table"><thead><tr><th>时间（北京时间）</th><th>范围</th><th>官方说明</th><th>来源</th></tr></thead><tbody>${rows || '<tr><td colspan="4">暂无记录</td></tr>'}</tbody></table></div>
    <h2>常见问题</h2>
    <div class="faq">
      <h3>${esc(short)} 多久全员重置一次？</h3>
      <p>${st.avg ? `按已记录的 ${st.events.length} 次计算，平均约 ${esc(dur(st.avg))}一次，最长一次间隔 ${esc(dur(st.longest))}。全员重置没有固定周期，通常在新模型发布、故障补偿或里程碑庆祝时由官方人员宣布。` : '暂无足够记录。'}</p>
      <h3>怎么第一时间知道重置了？</h3>
      <p>本页每 30 分钟同步一次记录；也可以订阅 <a href="/resets.xml">重置 RSS</a>。</p>
      <h3>数据从哪来？</h3>
      <p>记录同步自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，它汇总了官方人员在 X 上的公告，每条都附原帖链接，可自行核对。</p>
    </div>
    <p class="more-link">其他额度：${others}</p>`;
  await out(`reset/${prod.id}/index.html`, layout({ title, desc, path: `/reset/${prod.id}/`, body }));
}

// ================= 3. 每日归档 =================
for (let i = 0; i < days.length; i++) {
  const k = days[i];
  const items = byDay.get(k);
  const date = cnDate(`${k}T12:00:00+08:00`);
  const top = items.filter((x) => x.importance >= 4).concat(items).slice(0, 3).map((x) => x.title);
  const title = `${date} AI 动态：${top[0] || ''} | ${NAME}`;
  const desc = `${date}共 ${items.length} 条 AI 厂商动态：${[...new Set(top)].join('；')}。`;
  const prev = days[i + 1], next = days[i - 1];
  const body = `
    <p class="crumb"><a href="/">首页</a> / <a href="/news/">按日期浏览</a> / ${esc(date)}</p>
    <h1>${esc(date)} AI 动态</h1>
    <p class="lede">共 ${items.length} 条，来自各厂商官方博客、更新日志、模型平台等；中文摘要由 AI 整理。</p>
    <div class="items">${items.map(itemHtml).join('')}</div>
    <nav class="pager">${prev ? `<a href="/news/${prev}/">← ${esc(cnDate(`${prev}T12:00:00+08:00`))}</a>` : '<span></span>'}${next ? `<a href="/news/${next}/">${esc(cnDate(`${next}T12:00:00+08:00`))} →</a>` : '<span></span>'}</nav>`;
  await out(`news/${k}/index.html`, layout({ title, desc, path: `/news/${k}/`, body, type: 'article' }));
}

// 归档目录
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
    <p class="lede">共 ${feed.items.length} 条动态，覆盖 ${days.length} 天。</p>
    ${[...byMonth.entries()]
      .map(([m, ks]) => `<h2>${+m.slice(0, 4)}年${+m.slice(5, 7)}月</h2><ul class="archive">${ks
        .map((k) => { const it = byDay.get(k); const best = it.find((x) => x.importance >= 4) || it[0]; return `<li><a href="/news/${k}/"><b>${+k.slice(8, 10)}日</b><span>${it.length} 条</span><em>${esc(best.title)}</em></a></li>`; })
        .join('')}</ul>`)
      .join('')}`;
  await out('news/index.html', layout({ title: `按日期浏览 AI 动态 | ${NAME}`, desc: `${NAME}历史动态归档，按日期查看各大 AI 厂商的新模型、新功能和官方动态。`, path: '/news/', body }));
}

// ================= 4. 关于页 / 404 =================
{
  const srcList = sources.filter((s) => !s.disabled).map((s) => `<li>${esc(s.name || s.id)}</li>`).join('');
  const body = `
    <p class="crumb"><a href="/">首页</a> / 关于</p>
    <h1>关于${esc(NAME)}</h1>
    <p class="lede">${esc(S.siteDescription)}</p>
    <h2>它是怎么运转的</h2>
    <p>每 30 分钟自动抓取一次各厂商的官方博客、更新日志、GitHub 发布、模型平台和状态页；新内容由 AI 整理成中文标题和摘要。额度重置记录同步自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，每条附官方原帖。</p>
    <h2>信息源</h2>
    <ul class="src-list">${srcList}</ul>
    <h2>订阅</h2>
    <p><a href="/rss.xml">动态 RSS</a> · <a href="/resets.xml">额度重置 RSS</a></p>
    <h2>免责声明</h2>
    <p>本站为非官方聚合站，与各 AI 厂商无关联。内容以官方原文为准，AI 生成的摘要可能有误。如有错误或需要删改的内容，请通过下方方式联系。</p>
    <h2>联系</h2>
    <p>${contactLinks.length ? contactLinks.join(' · ') : '暂未设置'}</p>`;
  await out('about/index.html', layout({ title: `关于 | ${NAME}`, desc: `${NAME}是什么、数据从哪来、如何联系。`, path: '/about/', body }));
  await out('404.html', layout({ title: `页面不存在 | ${NAME}`, desc: '页面不存在', path: '/404', body: `<h1>页面不存在</h1><p class="lede">这个页面可能已经移走了。<a href="/">回到首页</a> 或 <a href="/news/">按日期浏览</a>。</p>` }));
}

// ================= 5. RSS / sitemap / robots / llms.txt =================
const xmlEsc = (s) => esc(s).replace(/&#39;/g, '&apos;');
const rss = (title, desc, path, items) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${xmlEsc(title)}</title>
  <link>${SITE}/</link>
  <description>${xmlEsc(desc)}</description>
  <language>zh-CN</language>
  <lastBuildDate>${new Date(now).toUTCString()}</lastBuildDate>
  <atom:link href="${SITE}${path}" rel="self" type="application/rss+xml"/>
${items.join('\n')}
</channel>
</rss>
`;
await out(
  'rss.xml',
  rss(`${NAME} · 动态`, S.siteDescription, '/rss.xml', feed.items.slice(0, 60).map((x) => `  <item>
    <title>${xmlEsc(`[${CAT[x.category] || '其他'}] ${x.title}`)}</title>
    <link>${xmlEsc(safeUrl(x.url))}</link>
    <guid isPermaLink="false">${xmlEsc(x.id)}</guid>
    <pubDate>${new Date(x.publishedAt).toUTCString()}</pubDate>
    <category>${xmlEsc(vname(x.vendor))}</category>
    <description>${xmlEsc(`${x.summary || ''}${x.summary ? '\n' : ''}来源：${x.sourceName || domain(x.url)}`)}</description>
  </item>`)),
);
const prodName = Object.fromEntries(resets.products.map((x) => [x.id, x.name.replace(/\s*额度$/, '')]));
await out(
  'resets.xml',
  rss(`${NAME} · 额度重置`, 'Claude / Codex / Gemini 全员额度重置提醒', '/resets.xml', [...resets.events]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 40)
    .map((e) => `  <item>
    <title>${xmlEsc(`${prodName[e.product] || e.product} 全员额度重置${e.scope && !/^(all|everyone)$/i.test(e.scope) ? `（${e.scope}）` : ''}`)}</title>
    <link>${xmlEsc(e.url ? safeUrl(e.url) : `${SITE}/reset/${e.product}/`)}</link>
    <guid isPermaLink="false">${xmlEsc(e.trackerId || `${e.product}:${e.at}`)}</guid>
    <pubDate>${new Date(e.at).toUTCString()}</pubDate>
    <description>${xmlEsc(`${e.note || ''}\n完整记录：${SITE}/reset/${e.product}/`)}</description>
  </item>`)),
);

const urls = [
  { loc: '/', lastmod: meta.updatedAt, freq: 'hourly', pri: '1.0' },
  ...resets.products.map((x) => ({ loc: `/reset/${x.id}/`, lastmod: resetStats(x).last?.at, freq: 'daily', pri: '0.9' })),
  { loc: '/news/', lastmod: feed.items[0]?.publishedAt, freq: 'daily', pri: '0.7' },
  ...days.map((k) => ({ loc: `/news/${k}/`, lastmod: byDay.get(k)[0].publishedAt, freq: k === days[0] ? 'hourly' : 'monthly', pri: '0.6' })),
  { loc: '/about/', freq: 'monthly', pri: '0.3' },
];
await out('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${SITE}${u.loc}</loc>${u.lastmod ? `<lastmod>${new Date(u.lastmod).toISOString()}</lastmod>` : ''}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join('\n')}
</urlset>
`);
// /data/ 不能禁止：Google 渲染页面时要读这些 JSON
await out('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
await out('llms.txt', `# ${NAME}

> ${S.siteDescription}

## 额度重置（每 30 分钟同步，数据来源 claude-resets.com）
${resets.products.map((x) => { const st = resetStats(x); return `- [${x.name}](${SITE}/reset/${x.id}/)：${st.last ? `上次全员重置 ${new Date(st.last.at).toISOString()}，累计 ${st.events.length} 次` : '暂无记录'}`; }).join('\n')}

## 动态
- [最新动态 RSS](${SITE}/rss.xml)
- [按日期浏览](${SITE}/news/)
- 数据 JSON：${SITE}/data/feed.json（字段：title, summary, category, vendor, url, publishedAt）

## 关于
- [关于本站](${SITE}/about/)
`);

console.log(`✓ 构建完成：首页 + ${resets.products.length} 个重置页 + ${days.length} 个日期页 + 归档/关于/404 + RSS×2 + sitemap（${urls.length} 个网址）`);
