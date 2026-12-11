(() => {
  'use strict';

  // ================= 工具 =================
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const linkOf = (u) => (/^https?:\/\//i.test(u || '') || /^\/[^/]/.test(u || '') ? u : '#'); // 允许站内相对路径
  const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const DAY = 86400000;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  const PAGE_KIND = document.body.dataset.page || 'home';

  // 五个分类（旧数据里的 tip / other 归入官方动态）
  const CAT = { model: '模型发布', feature: '功能更新', quota: '额度与价格', statement: '官方动态', status: '服务状态', tip: '官方动态', other: '官方动态' };
  const CATS = ['model', 'feature', 'quota', 'statement', 'status'];
  const catOf = (c) => (CATS.includes(c) ? c : 'statement');
  const VENDOR = { Qwen: 'Qwen 通义', Moonshot: 'Kimi', Zhipu: '智谱 GLM', Other: '其他' };
  const VCOLOR = {
    Anthropic: '#d97757', OpenAI: '#10a37f', Google: '#4c8bf5', DeepSeek: '#4d6bfe', Qwen: '#7c6cf0',
    Mistral: '#ff7a1a', Moonshot: '#6b74ff', Zhipu: '#3d7eff', MiniMax: '#f2456b', xAI: '#8b919c',
    Meta: '#1877f2', GitHub: '#a371f7', Other: '#8792a2',
  };
  const INITIAL = { Anthropic: 'A', OpenAI: 'O', Google: 'G', DeepSeek: 'D', Qwen: 'Q', Mistral: 'M', Moonshot: 'K', Zhipu: 'Z', MiniMax: 'Mx', xAI: 'x', Meta: 'M', GitHub: 'GH', Other: '·' };
  // 厂商图标：放在 /icons/<名字>.svg，配好后在这里登记；没登记的显示首字母徽章
  // 图标来自 Simple Icons（CC0）；OpenAI、xAI、智谱不在图标库里，用首字母徽章
  const ICONS = { Anthropic: '/icons/anthropic.svg', Google: '/icons/google.svg', DeepSeek: '/icons/deepseek.svg', Qwen: '/icons/qwen.svg', Mistral: '/icons/mistral.svg', Moonshot: '/icons/moonshot.svg', MiniMax: '/icons/minimax.svg', Meta: '/icons/meta.svg', GitHub: '/icons/github.svg' };
  const vendorName = (v) => VENDOR[v] || v;
  const vcolor = (v) => VCOLOR[v] || VCOLOR.Other;
  const vlogo = (v, cls = '') =>
    ICONS[v]
      ? `<span class="vlogo img ${cls}" style="--vc:${vcolor(v)};--icon:url(${ICONS[v]})" aria-hidden="true"><i></i></span>`
      : `<span class="vlogo ${cls}" style="--vc:${vcolor(v)}" aria-hidden="true">${esc(INITIAL[v] || v.slice(0, 1))}</span>`;
  const PAGE = 40;

  const ui = { cat: 'all', vendor: 'all', important: false };
  let data = { feed: { items: [] }, resets: null, status: null, meta: null, digest: null };
  let items = []; // 动态 + 额度重置事件
  let headlineId = null; // 今日头条，雷达上用橙色光圈标出
  let list = []; // 当前筛选结果
  let rendered = 0;
  const lastVisit = Number(store.get('lastVisit')) || 0;
  store.set('lastVisit', String(Date.now()));

  // ================= 时间 =================
  const pad = (n) => String(n).padStart(2, '0');
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  function fmtDate(d, withTime = true) {
    const now = new Date();
    const y = d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}年` : '';
    const t = withTime ? ` ${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
    if (withTime && sameDay(d, now)) return `今天${t}`;
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    if (withTime && sameDay(d, yest)) return `昨天${t}`;
    return `${y}${d.getMonth() + 1}月${d.getDate()}日${t}`;
  }
  function ago(d) {
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
    return fmtDate(d, false);
  }
  function split(ms) {
    const t = Math.max(0, Math.floor(ms / 1000));
    return { d: Math.floor(t / 86400), h: Math.floor((t % 86400) / 3600), m: Math.floor((t % 3600) / 60), s: t % 60 };
  }
  function durText(ms) {
    const { d, h, m } = split(ms);
    if (d > 0) return `${d} 天${h ? ` ${h} 小时` : ''}`;
    if (h > 0) return `${h} 小时 ${m} 分`;
    return `${m} 分钟`;
  }
  const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const hash01 = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return ((h >>> 0) % 10000) / 10000; };

  // ================= 浮动提示 =================
  const tip = $('#tip');
  function showTip(el, html) {
    if (!tip || !html) return;
    tip.innerHTML = html;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2;
    let y = r.top - th - 10;
    if (y < 70) y = r.bottom + 10;
    x = Math.max(8, Math.min(x, innerWidth - tw - 8));
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  const hideTip = () => { if (tip) tip.hidden = true; };
  function bindTips(root, selector, htmlFor) {
    if (!root) return;
    root.addEventListener('mouseover', (e) => { const el = e.target.closest(selector); if (el) showTip(el, htmlFor(el)); });
    root.addEventListener('mouseout', (e) => { if (e.target.closest(selector)) hideTip(); });
    root.addEventListener('focusin', (e) => { const el = e.target.closest(selector); if (el) showTip(el, htmlFor(el)); });
    root.addEventListener('focusout', hideTip);
  }
  addEventListener('scroll', hideTip, { passive: true });

  // ================= 机械计数器（额度页） =================
  const chars = (s) => [...s].map((c) => (c === ':' ? '<span class="ch sep">:</span>' : `<span class="ch">${c}</span>`)).join('');
  function odoParts(ms) { const { d, h, m, s } = split(ms); return { d: String(d), hms: `${pad(h)}:${pad(m)}:${pad(s)}` }; }
  function odoHtml(ms) {
    const { d, hms } = odoParts(ms);
    return `${d !== '0' ? `<span class="d">${chars(d)}</span><span class="u">天</span>` : ''}<span class="h">${chars(hms)}</span>`;
  }
  function odoUpdate(el, ms) {
    const { d, hms } = odoParts(ms);
    const dEl = $('.d', el), hEl = $('.h', el);
    if (!hEl || (d !== '0') !== !!dEl || (dEl && dEl.children.length !== d.length)) { el.innerHTML = odoHtml(ms); return; }
    const apply = (box, str) => [...str].forEach((c, i) => {
      const sp = box.children[i];
      if (sp && sp.textContent !== c) { sp.textContent = c; sp.classList.remove('roll'); void sp.offsetWidth; sp.classList.add('roll'); }
    });
    if (dEl) apply(dEl, d);
    apply(hEl, hms);
  }

  // ================= 滚动出现 =================
  const revealer = 'IntersectionObserver' in window && !reduceMotion
    ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); revealer.unobserve(e.target); } }), { rootMargin: '0px 0px -40px 0px' })
    : null;
  function reveal(els) {
    if (!revealer) return;
    els.forEach((el, i) => {
      el.classList.add('reveal');
      el.style.setProperty('--rd', `${Math.min(i, 6) * 0.06}s`);
      revealer.observe(el);
    });
    setTimeout(() => els.forEach((el) => { if (!el.classList.contains('in') && el.getBoundingClientRect().top < innerHeight) el.classList.add('in'); }), 1200);
  }

  // ================= 数据整理 =================
  function buildItems() {
    const base = (data.feed.items || []).map((x) => ({ ...x, category: catOf(x.category) }));
    // 额度重置也作为"额度与价格"类动态显示（近 90 天）
    const r = data.resets;
    const extra = [];
    if (r) {
      const prod = Object.fromEntries(r.products.map((p) => [p.id, p]));
      for (const e of r.events || []) {
        if (Date.now() - Date.parse(e.at) > 90 * DAY || !prod[e.product]) continue;
        const p = prod[e.product];
        const scope = e.scope && !/^(all|everyone)$/i.test(e.scope) ? `（${e.scope}）` : '';
        extra.push({
          id: `reset:${e.trackerId || e.at}`,
          vendor: p.vendor,
          category: 'quota',
          title: `${p.name.replace(/\s*额度$/, '')} 全员额度重置${scope}`,
          summary: e.note ? `官方原话："${e.note}"` : '',
          originalTitle: '',
          sourceName: e.via || '额度重置记录',
          url: e.url || `/reset/${p.id}/`,
          publishedAt: e.at,
          importance: 4,
          synthetic: true,
        });
      }
    }
    items = base.concat(extra).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  }
  const itemById = (id) => items.find((x) => x.id === id);
  const within = (x, ms) => Date.now() - Date.parse(x.publishedAt) <= ms;

  // ================= 首页：头条 =================
  function renderHeadline() {
    const el = $('#headline');
    if (!el) return;
    const pool = items.filter((x) => x.category !== 'status' && !x.synthetic);
    const recent = pool.filter((x) => within(x, 36 * 3600 * 1000));
    const pick = [...(recent.length ? recent : pool)].sort((a, b) => b.importance - a.importance || b.publishedAt.localeCompare(a.publishedAt))[0];
    headlineId = pick?.id || null;
    const now = new Date();
    const wk = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][now.getDay()];
    const launch = Date.parse(document.body.dataset.launch || '');
    const dayN = Number.isFinite(launch) ? Math.floor((dayStart(Date.now()) - dayStart(launch)) / DAY) + 1 : 0;
    if (!pick) { el.innerHTML = '<p class="sub">暂无动态</p>'; return; }
    const d = new Date(pick.publishedAt);
    el.innerHTML = `
      <div class="hl-top"><i class="dot-live"></i><span>TODAY · ${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} ${wk}</span>${dayN > 0 ? `<span>上线第 ${dayN} 天</span>` : ''}</div>
      <div class="hl-meta">${vlogo(pick.vendor)}<b>${esc(vendorName(pick.vendor))}</b><span class="r-tag" style="--card-c:var(--c-${pick.category})">${esc(CAT[pick.category])}</span><span>${esc(ago(d))}</span>${pick.importance >= 4 ? '<span class="badge hot">重要</span>' : ''}</div>
      <h1 class="hl-title ${pick.title.length > 30 ? 'xl-long' : pick.title.length > 20 ? 'long' : ''}"><a href="${esc(safeUrl(pick.url))}" target="_blank" rel="noopener">${esc(pick.title)}</a></h1>
      ${pick.summary ? `<p class="hl-sum">${esc(pick.summary)}</p>` : ''}
      <div class="hl-actions"><a class="btn" href="${esc(safeUrl(pick.url))}" target="_blank" rel="noopener">阅读原文 ↗</a><button class="ghost-btn" type="button" data-jump="${esc(pick.id)}">在动态里展开</button></div>`;
  }

  // ================= 首页：信号示波器（近 14 天动态量） =================
  function smooth(pts) {
    if (pts.length < 2) return '';
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[Math.max(0, i - 1)], [x1, y1] = pts[i], [x2, y2] = pts[i + 1], [x3, y3] = pts[Math.min(pts.length - 1, i + 2)];
      d += ` C${x1 + (x2 - x0) / 6},${y1 + (y2 - y0) / 6} ${x2 - (x3 - x1) / 6},${y2 - (y3 - y1) / 6} ${x2},${y2}`;
    }
    return d;
  }
  /** 近 14 天每天的动态量，画成迷你波形（放在横带的"七天动态"格里） */
  function spark14() {
    const N = 14;
    const today = dayStart(Date.now());
    const counts = Array.from({ length: N }, (_, i) => {
      const s = today - (N - 1 - i) * DAY;
      return items.filter((x) => { const t = Date.parse(x.publishedAt); return t >= s && t < s + DAY; }).length;
    });
    const max = Math.max(...counts, 1);
    const pts = counts.map((c, i) => [(i / (N - 1)) * 100, 92 - (c / max) * 80]);
    const line = smooth(pts);
    const last = pts[N - 1];
    return `<div class="spark" title="近 14 天每天：${counts.join(' / ')}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--scan)" stop-opacity=".35"/><stop offset="1" stop-color="var(--scan)" stop-opacity="0"/></linearGradient></defs>
        <path class="area" d="${line} L100,100 L0,100 Z"/><path class="line" d="${line}"/>
      </svg>
      <i class="peak" style="left:${last[0]}%;top:${last[1]}%"></i>
    </div><div class="spark-axis"><span>14 天前</span><span>今日 ${counts[N - 1]}</span></div>`;
  }

  // ================= 首页：一眼看全的横带 =================
  const STATUS_LABEL = { Anthropic: 'Claude', OpenAI: 'OpenAI', Google: 'Gemini' };
  function renderGlance() {
    const el = $('#glance');
    if (!el) return;
    const now = Date.now();
    const r = data.resets;
    const cells = (r?.products || []).map((p) => {
      const ev = (r.events || []).filter((e) => e.product === p.id).sort((a, b) => b.at.localeCompare(a.at));
      const last = ev[0];
      const waited = last ? now - Date.parse(last.at) : 0;
      const gaps = ev.slice(0, -1).map((e, i) => Date.parse(e.at) - Date.parse(ev[i + 1].at));
      const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
      const weeks = Array.from({ length: 12 }, (_, k) => {
        const end = now - (11 - k) * 7 * DAY;
        return ev.filter((e) => { const t = Date.parse(e.at); return t < end && t >= end - 7 * DAY; }).length;
      });
      return `<a class="g-cell" href="/reset/${esc(p.id)}/" style="--card-c:${vcolor(p.vendor)}" title="近 12 周每周重置次数：${weeks.join(' / ')}">
        <span class="g-name">${vlogo(p.vendor)}${esc(p.name.replace(/\s*额度$/, ''))}${avg && waited > avg ? '<small style="color:var(--accent)">· 超平均</small>' : ''}</span>
        <span class="g-num"${last ? ` data-since-days="${Date.parse(last.at)}"` : ''}>${last ? Math.floor(waited / DAY) : '—'}<small>天</small></span>
        <span class="g-bars" aria-hidden="true">${weeks.map((c) => `<i class="${c ? 'on' : ''}" style="height:${c ? 8 + Math.min(c, 3) * 7 : 3}px"></i>`).join('')}</span>
        <span class="g-meta">${last ? `上次 ${new Date(last.at).getMonth() + 1}/${new Date(last.at).getDate()}${avg ? ` · 平均 ${Math.round(avg / DAY)} 天一次` : ''} · 共 ${ev.length} 次` : '暂无记录'}</span>
      </a>`;
    });
    const sv = data.status?.vendors || {};
    const rows = ['Anthropic', 'OpenAI', 'Google'].filter((v) => sv[v]).map((v) => {
      const its = (sv[v].items || []).filter((x) => x.publishedAt);
      const down = its.some((x) => !x.resolved && now - Date.parse(x.publishedAt) < 3 * DAY);
      const warn = its.some((x) => now - Date.parse(x.publishedAt) < DAY);
      const cls = down ? 'down' : warn ? 'warn' : '';
      return `<li class="${cls}"><span class="dot ${down ? 'bad' : warn ? 'warn' : ''}"></span><span>${esc(STATUS_LABEL[v] || v)}</span><span>${down ? '故障中' : warn ? '24 小时内有波动' : '运行正常'}</span></li>`;
    });
    const n7 = items.filter((x) => within(x, 7 * DAY)).length;
    const inc7 = Object.values(sv).reduce((n, v) => n + (v.items || []).filter((x) => x.publishedAt && now - Date.parse(x.publishedAt) < 7 * DAY).length, 0);
    el.innerHTML = `
      <div class="g-block g-resets-wrap">
        <div class="g-label"><b>额度重置</b><small>距上次全员重置</small><a href="/reset/">全部记录 →</a></div>
        <div class="g-resets">${cells.join('') || '<span class="sub">暂无数据</span>'}</div>
      </div>
      <div class="g-block g-status">
        <div class="g-label"><b>服务状态</b><small>近 24 小时</small><a href="/status/">详情 →</a></div>
        <ul>${rows.join('') || '<li><span></span><span class="sub">暂无数据</span><span></span></li>'}</ul>
        <p class="g-foot">近 7 天三家共 ${inc7} 起故障记录</p>
      </div>
      <a class="g-block g-signal" href="/radar/">
        <div class="g-label"><b>七天动态</b><small>近 14 天走势</small></div>
        <div class="g-num">${n7}<small>条</small></div>
        <div class="spark-wrap">${spark14()}</div>
      </a>`;
  }

  // ================= 首页：动态列表 =================
  function filtered(ignore) {
    return items.filter((x) =>
      (ignore === 'cat' || ui.cat === 'all' || x.category === ui.cat) &&
      (ignore === 'vendor' || ui.vendor === 'all' || x.vendor === ui.vendor) &&
      (!ui.important || x.importance >= 4));
  }

  function movePill() {
    const btn = $('#cat-tabs button[aria-selected="true"]');
    const pill = $('#seg-pill');
    if (!btn || !pill || !btn.offsetWidth) return;
    pill.style.width = `${btn.offsetWidth}px`;
    pill.style.transform = `translateX(${btn.offsetLeft}px)`;
    $('#cat-tabs').classList.add('ready');
  }

  function renderTabs() {
    const seg = $('#cat-tabs');
    if (!seg) return;
    const base = filtered('cat');
    const count = (c) => base.filter((x) => x.category === c).length;
    $$('button', seg).forEach((b) => b.remove());
    seg.insertAdjacentHTML('beforeend', ['all', ...CATS]
      .map((c) => `<button role="tab" type="button" data-cat="${c}" aria-selected="${ui.cat === c}">${c === 'all' ? '全部' : CAT[c]}<span class="n">${c === 'all' ? base.length : count(c)}</span></button>`)
      .join(''));
    movePill();
    requestAnimationFrame(movePill);

    const vc = {};
    for (const x of filtered('vendor')) vc[x.vendor] = (vc[x.vendor] || 0) + 1;
    const vendors = Object.keys(vc).sort((a, b) => (a === 'Other') - (b === 'Other') || vc[b] - vc[a]);
    if (ui.vendor !== 'all' && !vc[ui.vendor]) vendors.unshift(ui.vendor);
    $('#vendor-select').innerHTML = [`<option value="all">全部厂商</option>`]
      .concat(vendors.map((v) => `<option value="${esc(v)}"${ui.vendor === v ? ' selected' : ''}>${esc(vendorName(v))}（${vc[v] || 0}）</option>`))
      .join('');
    // 宽屏时不显示厂商下拉框（右栏活跃厂商可筛选），用一个可移除的小标签表示当前筛选
    const tools = $('.feed-tools');
    $('.vchip', tools)?.remove();
    if (ui.vendor !== 'all') tools.insertAdjacentHTML('afterbegin', `<button class="vchip" type="button" data-clear-vendor title="取消厂商筛选">${vlogo(ui.vendor)}${esc(vendorName(ui.vendor))}<b>×</b></button>`);
  }

  /** 用 Google 网页翻译打开原文的中文版（X 帖子、站内页面不适用） */
  function translateUrl(u) {
    try {
      const x = new URL(u);
      if (!/^https?:$/.test(x.protocol) || /(^|\.)(x|twitter)\.com$/.test(x.hostname) || x.hostname === location.hostname) return null;
      const host = x.hostname.replace(/-/g, '--').replace(/\./g, '-');
      const sp = new URLSearchParams(x.search);
      sp.set('_x_tr_sl', 'auto'); sp.set('_x_tr_tl', 'zh-CN'); sp.set('_x_tr_hl', 'zh-CN');
      return `https://${host}.translate.goog${x.pathname}?${sp}${x.hash}`;
    } catch { return null; }
  }

  const CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // 分级排版：重要 → 大标题 + 两行摘要；一般 → 标题 + 一行摘要；琐碎 → 只有一行标题
  // 重要 = 5 分，或 4 分且是模型发布 / 额度与价格（读者最关心的两类）；AI 给 4 分偏多，全标重要就没有层次了
const isMajor = (x) => !x.synthetic && (x.importance >= 5 || (x.importance >= 4 && (x.category === 'model' || x.category === 'quota')));
  const tierOf = (x) => (isMajor(x) ? 't-major' : x.importance <= 2 ? 't-minor' : '');

  function actionsHtml(x) {
    const tr = translateUrl(x.url);
    return `${tr ? `<a class="ghost-btn" href="${esc(tr)}" target="_blank" rel="noopener" title="用 Google 翻译打开原文的中文版">机翻阅读 ↗</a>` : ''}<a class="btn" href="${esc(linkOf(x.url))}" target="_blank" rel="noopener">阅读原文 ↗</a>`;
  }

  function rowHtml(x, i = 0) {
    const d = new Date(x.publishedAt);
    const isNew = lastVisit && Date.parse(x.publishedAt) > lastVisit;
    const showOrig = x.originalTitle && x.originalTitle !== x.title;
    return `<article class="row cat-${esc(x.category)} ${tierOf(x)}" tabindex="0" data-id="${esc(x.id)}" style="--i:${i}">
      <time class="r-time" datetime="${esc(x.publishedAt)}" title="${esc(d.toLocaleString('zh-CN'))}" data-vendor="${esc(vendorName(x.vendor))}"><b>${pad(d.getMonth() + 1)}.${pad(d.getDate())}</b><span>${pad(d.getHours())}:${pad(d.getMinutes())}</span></time>
      <span class="r-vendor">${vlogo(x.vendor)}<span>${esc(vendorName(x.vendor))}</span></span>
      <div class="r-main">
        <h3 class="r-title">${esc(x.title)}${isNew ? '<span class="badge new">NEW</span>' : ''}${isMajor(x) ? '<span class="badge hot">重要</span>' : ''}${x.community ? '<span class="badge com">社区</span>' : ''}</h3>
        ${x.summary ? `<p class="r-sum">${esc(x.summary)}</p>` : ''}
        <div class="r-more"><div><div class="r-more-in">
          <span class="orig">${showOrig ? `${esc(x.originalTitle)} · ` : ''}${esc(x.sourceName || '')}${x.url ? ` · ${esc(domain(x.url) || '本站')}` : ''}</span>
          <span class="r-actions">${actionsHtml(x)}</span>
        </div></div></div>
      </div>
      <span class="r-tag">${esc(CAT[x.category])}</span>
      <button class="r-go" type="button" aria-label="展开 / 收起">${CHEVRON}</button>
    </article>`;
  }

  // 同一来源在 1 小时内连发 3 条以上（比如博客一次推送一批），合成一组，避免刷屏
  let units = [];
  function buildUnits(arr) {
    const out = [];
    for (let i = 0; i < arr.length; ) {
      const x = arr[i];
      let j = i + 1;
      while (
        j < arr.length && x.source && arr[j].source === x.source &&
        Date.parse(arr[j - 1].publishedAt) - Date.parse(arr[j].publishedAt) <= 3600 * 1000 &&
        sameDay(new Date(arr[j].publishedAt), new Date(x.publishedAt))
      ) j++;
      if (j - i >= 3) { out.push({ group: arr.slice(i, j) }); i = j; }
      else { out.push({ item: x }); i++; }
    }
    return out;
  }
  const unitFirst = (u) => (u.item || u.group[0]);

  function groupHtml(g, i) {
    const x = g[0];
    const cc = {};
    for (const y of g) cc[y.category] = (cc[y.category] || 0) + 1;
    const main = Object.entries(cc).sort((a, b) => b[1] - a[1])[0][0];
    const d = new Date(x.publishedAt);
    const hot = g.filter(isMajor).length;
    return `<div class="row-group" data-gid="${esc(x.id)}" style="--i:${i}">
      <div class="row group-head cat-${esc(main)}" tabindex="0">
        <time class="r-time" data-vendor="${esc(vendorName(x.vendor))}"><b>${pad(d.getMonth() + 1)}.${pad(d.getDate())}</b><span>${pad(d.getHours())}:${pad(d.getMinutes())}</span></time>
        <span class="r-vendor">${vlogo(x.vendor)}<span>${esc(vendorName(x.vendor))}</span></span>
        <div class="r-main">
          <h3 class="r-title">${esc(x.sourceName || vendorName(x.vendor))} 集中发布了 ${g.length} 条${hot ? `<span class="badge hot">含 ${hot} 条重要</span>` : ''}</h3>
          <ul class="gh-list">${g.slice(0, 3).map((y) => `<li>${esc(y.title)}</li>`).join('')}${g.length > 3 ? `<li class="more">还有 ${g.length - 3} 条…</li>` : ''}</ul>
        </div>
        <span class="r-tag gh-count">${g.length} 条</span>
        <button class="r-go" type="button" aria-label="展开这一组">${CHEVRON}</button>
      </div>
      <div class="group-body"><div>${g.map((y) => rowHtml(y)).join('')}</div></div>
    </div>`;
  }

  // 按天加分隔线；动画序号 --i 让新加载的一批依次浮入
  let lastDayKey = '';
  function appendRows(n) {
    const box = $('#feed-list');
    const end = Math.min(units.length, rendered + n);
    let html = '';
    const now = new Date();
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    for (let k = rendered; k < end; k++) {
      const u = units[k];
      const d = new Date(unitFirst(u).publishedAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (key !== lastDayKey) {
        lastDayKey = key;
        const cnt = list.filter((x) => sameDay(new Date(x.publishedAt), d)).length;
        const label = sameDay(d, now) ? '今天' : sameDay(d, yest) ? '昨天' : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
        html += `<div class="day-sep" style="--i:${k - rendered}"><b>${label}</b><span>${d.getMonth() + 1}月${d.getDate()}日</span><i></i><small>${cnt} 条</small></div>`;
      }
      html += u.item ? rowHtml(u.item, k - rendered) : groupHtml(u.group, k - rendered);
    }
    box.insertAdjacentHTML('beforeend', html);
    rendered = end;
  }

  function renderFeed() {
    const box = $('#feed-list');
    if (!box) return;
    renderTabs();
    list = filtered();
    units = buildUnits(list);
    rendered = 0;
    lastDayKey = '';
    box.innerHTML = list.length ? '' : '<p class="rows-empty">没有符合条件的动态</p>';
    if (list.length) appendRows(PAGE);
    $$('#vendors [data-vendor]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.vendor === ui.vendor)));
  }

  function toggleOpen(el, force) {
    if (el.classList.contains('group-head')) el.parentElement.classList.toggle('open', force);
    else el.classList.toggle('open', force);
    hidePeek();
  }

  function jumpTo(id) {
    if (!$('#feed-list')) { location.href = `/?focus=${encodeURIComponent(id)}`; return; }
    if (!filtered().some((x) => x.id === id)) { Object.assign(ui, { cat: 'all', vendor: 'all', important: false }); $('#important').checked = false; syncUrl(); }
    renderFeed();
    const ui0 = units.findIndex((u) => (u.item ? u.item.id === id : u.group.some((y) => y.id === id)));
    if (ui0 < 0) return;
    if (ui0 >= rendered) appendRows(ui0 - rendered + 1);
    const el = $(`.row[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    el.closest('.row-group')?.classList.add('open');
    el.classList.add('open', 'flash');
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    setTimeout(() => el.classList.remove('flash'), 1800);
    select(el, false);
  }

  // 悬停预览：鼠标停在一条上约 0.3 秒，旁边浮出完整中文摘要（不挤动列表）
  const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
  let peekEl = null, peekTimer = 0, peekHide = 0, peekFor = null;
  function hidePeek() { clearTimeout(peekTimer); if (peekEl) peekEl.hidden = true; peekFor = null; }
  function showPeek(row) {
    const x = itemById(row.dataset.id);
    if (!x || row.classList.contains('open')) return;
    if (!peekEl) {
      peekEl = document.createElement('div');
      peekEl.className = 'peek';
      peekEl.hidden = true;
      document.body.appendChild(peekEl);
      peekEl.addEventListener('mouseenter', () => clearTimeout(peekHide));
      peekEl.addEventListener('mouseleave', () => { peekHide = setTimeout(hidePeek, 150); });
    }
    peekEl.style.setProperty('--card-c', `var(--c-${x.category})`);
    peekEl.innerHTML = `<div class="hl-meta" style="margin:0">${vlogo(x.vendor)}<b>${esc(vendorName(x.vendor))}</b><span class="r-tag">${esc(CAT[x.category])}</span><span>${esc(ago(new Date(x.publishedAt)))}</span></div>
      <h4>${esc(x.title)}</h4>
      ${x.summary ? `<p>${esc(x.summary)}</p>` : ''}
      ${x.originalTitle && x.originalTitle !== x.title ? `<p class="peek-orig">${esc(x.originalTitle)}</p>` : ''}
      <div class="peek-actions">${actionsHtml(x)}</div>`;
    peekEl.hidden = false;
    peekFor = row;
    const r = row.getBoundingClientRect();
    const w = peekEl.offsetWidth, h = peekEl.offsetHeight;
    const right = innerWidth - r.right;
    let left = right >= w + 24 ? r.right + 12 : Math.max(12, r.right - w - 12);
    let top = Math.min(Math.max(70, r.top - 8), innerHeight - h - 12);
    if (right < w + 24) top = r.bottom + h + 12 < innerHeight ? r.bottom + 6 : Math.max(70, r.top - h - 6);
    peekEl.style.left = `${left}px`;
    peekEl.style.top = `${top}px`;
  }
  if (canHover && $('#feed-list')) {
    $('#feed-list').addEventListener('mouseover', (e) => {
      const row = e.target.closest('.row:not(.group-head)');
      if (!row || row === peekFor) return;
      clearTimeout(peekTimer); clearTimeout(peekHide);
      peekTimer = setTimeout(() => showPeek(row), 320);
    });
    $('#feed-list').addEventListener('mouseleave', () => { clearTimeout(peekTimer); peekHide = setTimeout(hidePeek, 150); });
    addEventListener('scroll', () => { if (peekEl && !peekEl.hidden) hidePeek(); }, { passive: true });
  }

  // ================= 首页：右栏 =================
  function renderDigest() {
    const el = $('#digest');
    if (!el) return;
    const dg = data.digest;
    let picks = dg?.items || [];
    let note = dg?.model ? 'AI 精选' : '按重要程度';
    if (!picks.length) {
      picks = items.filter((x) => within(x, 7 * DAY) && !x.synthetic && x.category !== 'status')
        .sort((a, b) => b.importance - a.importance || b.publishedAt.localeCompare(a.publishedAt)).slice(0, 5);
      note = '按重要程度';
    }
    el.innerHTML = `
      <div class="panel-head"><h2>本周值得关注</h2><small>近 7 天 · ${note}</small><a href="/weekly/">周刊 →</a></div>
      ${dg?.intro ? `<p class="dg-intro">${esc(dg.intro)}</p>` : ''}
      <ol class="dg-list">${picks.map((x) => `<li><div>
        <a class="dg-title" href="${esc(safeUrl(x.url))}" data-jump="${esc(x.id)}">${esc(x.title)}</a>
        ${x.why || x.summary ? `<p class="dg-why">${esc(x.why || (x.summary || '').slice(0, 60) + '…')}</p>` : ''}
        <div class="dg-meta">${vlogo(x.vendor)}${esc(vendorName(x.vendor))} · ${esc(CAT[catOf(x.category)])}</div>
      </div></li>`).join('')}</ol>`;
  }

  function renderTrends() {
    const el = $('#trends');
    if (!el) return;
    const today = dayStart(Date.now());
    const days = Array.from({ length: 7 }, (_, i) => today - (6 - i) * DAY);
    const tiles = CATS.map((c) => {
      const per = days.map((s) => items.filter((x) => x.category === c && Date.parse(x.publishedAt) >= s && Date.parse(x.publishedAt) < s + DAY).length);
      const total = per.reduce((a, b) => a + b, 0);
      const mx = Math.max(...per, 1);
      return `<button class="trend" type="button" data-cat="${c}" style="--card-c:var(--c-${c})" title="${CAT[c]}：近 7 天每天 ${per.join(' / ')}">
        <span class="tb">${per.map((n) => `<i style="height:${n ? 4 + (n / mx) * 20 : 2}px"></i>`).join('')}</span><b>${total}</b><span>${CAT[c]}</span></button>`;
    });
    el.innerHTML = `<div class="panel-head"><h2>趋势速览</h2><small>近 7 天 · 点一下筛选</small></div><div class="trend-grid">${tiles.join('')}</div>`;
  }

  function renderVendors() {
    const el = $('#vendors');
    if (!el) return;
    const vc = {};
    for (const x of items) if (within(x, 7 * DAY)) vc[x.vendor] = (vc[x.vendor] || 0) + 1;
    const top = Object.entries(vc).sort((a, b) => b[1] - a[1]).slice(0, 7);
    const mx = top[0]?.[1] || 1;
    el.innerHTML = `<div class="panel-head"><h2>活跃厂商</h2><small>近 7 天</small></div>
      <ul class="vendor-list">${top.map(([v, n]) => `<li><button type="button" data-vendor="${esc(v)}" aria-pressed="${ui.vendor === v}">
        ${vlogo(v)}<span>${esc(vendorName(v))}</span><span class="vbar" style="--vc:${vcolor(v)};width:${Math.max(6, (n / mx) * 100)}%"></span><em>${n}</em></button></li>`).join('')}</ul>`;
  }

  // ================= 雷达页 =================
  function renderRadar() {
    const blips = $('#radar-blips');
    if (!blips) return;
    const now = Date.now(), WIN = 7 * DAY;
    const recent = items.filter((x) => !x.synthetic && now - Date.parse(x.publishedAt) <= WIN).slice(0, 120);
    const cnt = {};
    for (const x of recent) cnt[x.vendor] = (cnt[x.vendor] || 0) + 1;
    const vendors = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
    const span = 360 / Math.max(vendors.length, 1);
    const pos = (deg, r) => [50 + 50 * r * Math.sin((deg * Math.PI) / 180), 50 - 50 * r * Math.cos((deg * Math.PI) / 180)];
    $('#radar-sectors').innerHTML = vendors
      .map((v, i) => { const [x, y] = pos((i + 0.5) * span, 0.86); return `<span style="left:${x}%;top:${y}%">${esc(vendorName(v)).toUpperCase()}</span>`; })
      .join('');
    blips.innerHTML = recent
      .map((x) => {
        const i = vendors.indexOf(x.vendor);
        const deg = i * span + span * (0.12 + 0.76 * hash01(x.id));
        const r = 0.12 + 0.68 * Math.sqrt(Math.min(1, Math.max(0, now - Date.parse(x.publishedAt)) / WIN));
        const [left, top] = pos(deg, r);
        return `<button class="blip${x.importance >= 4 ? ' big' : ''}${x.id === headlineId ? ' hl' : ''}" type="button" data-id="${esc(x.id)}"
          style="left:${left.toFixed(2)}%;top:${top.toFixed(2)}%;--b:var(--c-${esc(x.category)});--d:${((deg / 360) * 6).toFixed(2)}s"
          aria-label="${esc(x.title)}"></button>`;
      })
      .join('');
    const cap = $('#radar-cap');
    if (cap) cap.textContent = recent.length ? `最近 7 天 ${recent.length} 条动态 · 点光点查看${headlineId && recent.some((x) => x.id === headlineId) ? ' · 橙色光圈是今日头条' : ''}` : '最近 7 天暂无动态';
    const sw = $('#radar-sweep');
    if (sw) { sw.style.animation = 'none'; void sw.offsetWidth; sw.style.animation = ''; }
    const first = recent.find((x) => x.importance >= 4) || recent[0];
    if (first) showRadarDetail(first.id);
  }
  function showRadarDetail(id) {
    const el = $('#radar-detail');
    const x = itemById(id);
    if (!el || !x) return;
    el.innerHTML = `<div class="hl-meta" style="margin-top:0">${vlogo(x.vendor)}<b>${esc(vendorName(x.vendor))}</b><span class="r-tag" style="--card-c:var(--c-${x.category})">${esc(CAT[x.category])}</span><span>${esc(ago(new Date(x.publishedAt)))}</span></div>
      <h3 class="r-title" style="margin-top:10px">${esc(x.title)}</h3>
      ${x.summary ? `<p class="dg-why" style="margin-top:6px;font-size:13.5px">${esc(x.summary)}</p>` : ''}
      <div class="hl-actions"><a class="btn" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">阅读原文 ↗</a><a class="ghost-btn" href="/?focus=${encodeURIComponent(x.id)}">在首页查看</a></div>`;
    $$('.blip').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
  }
  bindTips($('#radar-blips'), '.blip', (el) => {
    const x = itemById(el.dataset.id);
    return x ? `<small>${esc(vendorName(x.vendor))} · ${esc(CAT[x.category])} · ${esc(ago(new Date(x.publishedAt)))}</small>${esc(x.title)}` : '';
  });
  // 雷达页：点光点在右侧看详情；首页：点光点跳到下面动态列表里那条并展开
  $('#radar-blips')?.addEventListener('click', (e) => {
    const b = e.target.closest('.blip');
    if (!b) return;
    if ($('#radar-detail')) showRadarDetail(b.dataset.id);
    else { hideTip(); jumpTo(b.dataset.id); }
  });

  // ================= 额度页（详细卡片） =================
  function renderResets() {
    const grid = $('#reset-grid');
    const r = data.resets;
    if (!grid) return;
    if (!r) { grid.innerHTML = '<p class="empty-state">额度数据加载失败</p>'; return; }
    const now = Date.now();
    const pendingAll = (r.candidates || []).filter((c) => c.status === 'pending');
    const RANGE = 180 * DAY;
    grid.innerHTML = r.products.map((p) => {
      const pending = pendingAll.filter((x) => x.product === p.id);
      const pendingHtml = pending.length
        ? `<div class="pending"><b>${pending.length} 条疑似重置待确认</b>：${pending.slice(0, 2).map((x) => `<a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>`).join('；')}</div>`
        : '';
      const top = (tag) => `<div class="rc-top"><span>${vlogo(p.vendor)} ${esc(vendorName(p.vendor))}</span>${tag}</div>
        <h3><a href="/reset/${esc(p.id)}/">${esc(p.name)}</a></h3><p class="scope">${esc(p.scope || '')}</p>`;
      const events = (r.events || []).filter((e) => e.product === p.id).sort((a, b) => b.at.localeCompare(a.at));
      if (!events.length) {
        return `<article class="rc" style="--card-c:${vcolor(p.vendor)}">${top('<span class="tag">不定期</span>')}
          <div class="rc-label">距上次全员重置</div><div class="odo empty">暂无记录</div>${pendingHtml}</article>`;
      }
      const last = events[0];
      const lastT = Date.parse(last.at);
      const waited = now - lastT;
      const gaps = events.slice(0, -1).map((e, i) => Date.parse(e.at) - Date.parse(events[i + 1].at));
      const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
      const longest = Math.max(waited, ...gaps);
      const over = avg && waited > avg;
      const max = Math.max(avg * 2, waited * 1.05) || 1;
      const scope = (e) => (e.scope && !/^(all|everyone)$/i.test(e.scope) ? `（${esc(e.scope)}）` : '');
      const link = (e) => (e.url ? `<a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">${/x\.com|twitter\.com/.test(e.url) ? '原帖' : '来源'} ↗</a>` : '');
      const dots = events
        .filter((e) => now - Date.parse(e.at) <= RANGE)
        .map((e, i) => `<button class="strip-dot${i === 0 ? ' last' : ''}" type="button" style="left:${(100 - ((now - Date.parse(e.at)) / RANGE) * 100).toFixed(2)}%"
            data-tip-date="${esc(fmtDate(new Date(e.at)))}" data-tip-note="${esc((e.note || '').slice(0, 140))}" data-url="${esc(safeUrl(e.url))}" aria-label="${esc(fmtDate(new Date(e.at)))} 的重置"></button>`)
        .join('');
      return `<article class="rc" style="--card-c:${vcolor(p.vendor)}">
        ${top(over ? '<span class="tag hot">已超平均间隔</span>' : '<span class="tag">不定期</span>')}
        <div class="rc-label">距上次全员重置</div>
        <div class="odo" data-since="${lastT}">${odoHtml(waited)}</div>
        ${avg ? `<div class="meter${over ? ' over' : ''}" title="已等待时长（中间刻度是历史平均间隔）">
            <div class="meter-fill" style="width:${((waited / max) * 100).toFixed(1)}%"></div>
            <i class="meter-avg" style="left:${((avg / max) * 100).toFixed(1)}%"></i></div>
          <p class="meter-text">平均每 <b>${durText(avg)}</b> 一次${over ? `，这次已等到平均的 <b>${(waited / avg).toFixed(1)} 倍</b>` : `，按平均还差 <b>${durText(avg - waited)}</b>`}</p>` : ''}
        <div class="strip">${dots}<i class="strip-now"></i></div>
        <div class="strip-axis"><span>半年前</span><span>今天</span></div>
        ${last.note ? `<blockquote class="quote">${esc(last.note)}</blockquote>` : ''}
        <div class="rc-foot"><span>上次 ${esc(fmtDate(new Date(lastT)))}${scope(last)} ${link(last)}</span><span>累计 ${events.length} 次 · 最长 ${durText(longest)}</span></div>
        <details class="history"><summary>历史记录 · <a href="/reset/${esc(p.id)}/">完整页面 →</a></summary><ol>${events
          .slice(0, 40)
          .map((e) => `<li><b>${esc(fmtDate(new Date(e.at)))}</b>${scope(e)} ${link(e)}${e.note ? `<span>${esc(e.note)}</span>` : ''}</li>`)
          .join('')}</ol></details>
        ${pendingHtml}</article>`;
    }).join('');
    reveal($$('.rc', grid));
  }
  bindTips($('#reset-grid'), '.strip-dot', (el) => `<small>${esc(el.dataset.tipDate)}</small>${esc(el.dataset.tipNote || '全员重置')}`);
  $('#reset-grid')?.addEventListener('click', (e) => {
    const d = e.target.closest('.strip-dot');
    if (d && d.dataset.url && d.dataset.url !== '#') open(d.dataset.url, '_blank', 'noopener');
  });

  // ================= 状态页（详细卡片） =================
  function renderStatus() {
    const grid = $('#status-grid');
    if (!grid) return;
    const s = data.status;
    if (!s?.vendors || !Object.keys(s.vendors).length) { grid.innerHTML = '<p class="empty-state">暂无状态数据</p>'; return; }
    const order = ['Anthropic', 'OpenAI', 'Google'];
    const today = dayStart(Date.now());
    grid.innerHTML = Object.entries(s.vendors)
      .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
      .map(([vendor, v]) => {
        const its = (v.items || []).filter((x) => x.publishedAt);
        const active = its.filter((x) => !x.resolved);
        const bars = Array.from({ length: 30 }, (_, k) => {
          const start = today - (29 - k) * DAY;
          const hit = its.filter((x) => { const t = Date.parse(x.publishedAt); return t >= start && t < start + DAY; });
          const lvl = hit.length === 0 ? '' : hit.length >= 2 || hit.some((x) => !x.resolved) ? 'l2' : 'l1';
          const label = `${fmtDate(new Date(start), false)} · ${hit.length ? `${hit.length} 起故障：${hit.map((x) => x.title).join('；')}` : '无故障'}`;
          return `<i class="${lvl}" data-tip="${esc(label.slice(0, 220))}"></i>`;
        }).join('');
        const row = (x) => `<li><span class="dot${x.resolved ? '' : ' bad'}"></span><div><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>
          <time>${esc(fmtDate(new Date(x.publishedAt)))} · ${x.resolved ? '已恢复' : '处理中'}</time></div></li>`;
        const list = its.length
          ? `<ul>${its.slice(0, 4).map(row).join('')}</ul>${its.length > 4 ? `<ul hidden>${its.slice(4, 20).map(row).join('')}</ul><button class="more-btn" type="button">展开更多（${Math.min(its.length, 20) - 4}）</button>` : ''}`
          : `<p class="status-empty"><span class="dot"></span>近 30 天没有相关故障记录</p>`;
        return `<div class="st" style="--card-c:${vcolor(vendor)}">
          <h3>${esc(v.filtered ? v.name : vendorName(vendor))}${v.page ? `<a href="${esc(safeUrl(v.page))}" target="_blank" rel="noopener">官方状态页 ↗</a>` : ''}</h3>
          <div class="st-now"><span class="dot${active.length ? ' bad' : ''}"></span>${active.length ? `${active.length} 个故障处理中` : '当前没有进行中的故障'}</div>
          <div class="bars">${bars}</div><div class="bars-axis"><span>30 天前</span><span>今天</span></div>${list}</div>`;
      })
      .join('');
    reveal($$('.st', grid));
  }
  bindTips($('#status-grid'), '.bars i', (el) => esc(el.dataset.tip));
  $('#status-grid')?.addEventListener('click', (e) => {
    const b = e.target.closest('.more-btn');
    if (!b) return;
    const ul = b.previousElementSibling;
    ul.hidden = !ul.hidden;
    b.textContent = ul.hidden ? b.textContent.replace('收起', '展开更多') : '收起';
  });

  // ================= 搜索面板（⌘K） =================
  const PAGES = [
    ['今日', '/'], ['雷达', '/radar/'], ['额度重置', '/reset/'], ['服务状态', '/status/'], ['周刊', '/weekly/'], ['按日期归档', '/news/'], ['关于', '/about/'],
  ];
  let palItems = [];
  let palSel = 0;
  function palRender() {
    const q = $('#pal-q').value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const match = (s) => terms.every((t) => s.toLowerCase().includes(t));
    const pages = PAGES.concat((data.resets?.products || []).map((p) => [`${p.name}重置记录`, `/reset/${p.id}/`]))
      .filter(([n, u]) => !terms.length || match(`${n} ${u}`))
      .map(([n, u]) => ({ kind: 'page', title: n, sub: u, href: u }));
    const its = (terms.length
      ? items.filter((x) => match(`${x.title} ${x.summary || ''} ${x.originalTitle || ''} ${x.vendor} ${vendorName(x.vendor)} ${CAT[x.category]}`)).slice(0, 20)
      : items.filter((x) => x.importance >= 4).slice(0, 6)
    ).map((x) => ({ kind: 'item', id: x.id, vendor: x.vendor, title: x.title, sub: `${vendorName(x.vendor)} · ${ago(new Date(x.publishedAt))}` }));
    palItems = [...its, ...pages.slice(0, terms.length ? 4 : 7)];
    palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
    const groups = [];
    if (its.length) groups.push(`<li class="pg">${terms.length ? `动态（${its.length}）` : '最近重要动态'}</li>`);
    let i = 0;
    const li = (x) => `<li role="option" data-i="${i}" aria-selected="${i++ === palSel}">${x.kind === 'item' ? vlogo(x.vendor) : '<span class="vlogo" style="--vc:var(--line-2)">↗</span>'}<span class="pt">${esc(x.title)}</span><span class="ps">${esc(x.sub)}</span></li>`;
    const itemsHtml = its.map(li).join('');
    const pagesHtml = palItems.slice(its.length).map(li).join('');
    $('#pal-list').innerHTML = palItems.length
      ? `${groups.join('')}${itemsHtml}${pagesHtml ? `<li class="pg">页面</li>${pagesHtml}` : ''}`
      : '<li class="pe">没有找到相关内容</li>';
  }
  function palOpen() {
    const p = $('#palette');
    if (!p) return;
    p.hidden = false;
    $('#pal-q').value = '';
    palSel = 0;
    palRender();
    setTimeout(() => $('#pal-q').focus(), 0);
  }
  function palClose() { const p = $('#palette'); if (p) p.hidden = true; }
  function palGo(i) {
    const x = palItems[i];
    if (!x) return;
    palClose();
    if (x.kind === 'page') location.href = x.href;
    else jumpTo(x.id);
  }
  if ($('#palette')) {
    $('#search-btn')?.addEventListener('click', palOpen);
    $('#palette').addEventListener('click', (e) => {
      if (e.target.id === 'palette') return palClose();
      const li = e.target.closest('li[data-i]');
      if (li) palGo(+li.dataset.i);
    });
    $('#pal-q').addEventListener('input', () => { palSel = 0; palRender(); });
    $('#pal-q').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palSel + 1, palItems.length - 1); palRender(); $('#pal-list [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(palSel - 1, 0); palRender(); $('#pal-list [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); palGo(palSel); }
      else if (e.key === 'Escape') { e.preventDefault(); palClose(); }
    });
  } else {
    // 没有搜索面板的页面：点搜索跳到首页并打开
    $('#search-btn')?.addEventListener('click', () => { location.href = '/?search=1'; });
  }

  // ================= 键盘 =================
  let sel = null;
  function select(el, scroll = true) {
    if (sel) sel.classList.remove('sel');
    sel = el;
    if (!el) return;
    el.classList.add('sel');
    el.focus({ preventScroll: true });
    if (scroll) el.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palOpen(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches('input, textarea, select')) return;
    const visRows = () => $('.row').filter((r) => !r.closest('.row-group:not(.open) .group-body'));
    const rows = visRows();
    const i = sel ? rows.indexOf(sel) : -1;
    if (e.key === '/') { e.preventDefault(); palOpen(); }
    else if (e.key === 'j' && rows.length) { e.preventDefault(); if (i + 1 >= rows.length - 3 && rendered < units.length) appendRows(PAGE); const all = visRows(); select(all[Math.min(i + 1, all.length - 1)]); }
    else if (e.key === 'k' && rows.length) { e.preventDefault(); select(rows[Math.max(i - 1, 0)]); }
    else if (e.key === 'Enter' && e.target.classList.contains('row')) { e.preventDefault(); toggleOpen(e.target); }
    else if (e.key === 'o' && sel) { const a = $('.btn', sel); if (a && a.href && !a.href.endsWith('#')) open(a.href, '_blank', 'noopener'); }
    else if (e.key === 't') toggleTheme();
    else if (e.key === 'Escape' && sel) { toggleOpen(sel, false); select(null); }
  });

  // ================= 页脚 / 主题 / 邮箱 =================
  function renderMeta() {
    const m = data.meta;
    const foot = $('#foot');
    if (!foot) return;
    const upd = m?.updatedAt ? new Date(m.updatedAt) : null;
    const srcs = m?.sources || [];
    const bad = srcs.filter((s) => !s.ok).length;
    foot.innerHTML = `
      <p>非官方聚合站，内容以各厂商官方发布为准；中文标题和摘要由 AI 整理，可能有误，请以原文为准。额度重置记录来自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>。</p>
      <p>每 30 分钟检查一次信息源${upd ? ` · 最近更新 ${esc(upd.toLocaleString('zh-CN'))}（${esc(ago(upd))}）` : ''}${m?.usageMonth ? ` · 本月 AI 整理费用约 $${m.usageMonth.estCostUsd}` : ''}</p>
      <p>快捷键：<kbd>⌘K</kbd> / <kbd>/</kbd> 搜索 · <kbd>j</kbd><kbd>k</kbd> 上下 · <kbd>Enter</kbd> 展开 · <kbd>o</kbd> 打开原文 · <kbd>t</kbd> 切换深浅色</p>
      <details><summary>信息源（${srcs.length} 个${bad ? `，<span style="color:var(--bad)">${bad} 个异常</span>` : '，全部正常'}）</summary>
        <ul class="src-list">${srcs.map((s) => `<li class="${s.ok ? '' : 'bad'}">${s.ok ? '●' : '○'} ${esc(s.name)}${s.ok ? '' : ` — ${esc((s.lastError || '').slice(0, 60))}`}</li>`).join('')}</ul></details>`;
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    store.set('theme', next);
    const mc = $('meta[name="theme-color"]');
    if (mc) mc.content = next === 'light' ? '#f4f3ef' : '#07090d';
  }
  $('#theme-btn')?.addEventListener('click', toggleTheme);

  // 页脚邮箱链接：HTML 里存的是倒序片段，这里拼回来（减少被爬虫收集）
  $$('.mail-link').forEach((a) => {
    const m = `${[...a.dataset.u].reverse().join('')}@${[...a.dataset.d].reverse().join('')}`;
    a.href = `mailto:${m}`;
    a.textContent = m;
  });

  // ================= 计时刷新 =================
  function tick() {
    const now = Date.now();
    $$('.odo[data-since]').forEach((el) => odoUpdate(el, now - +el.dataset.since));
    $$('[data-since-days]').forEach((el) => {
      const d = String(Math.floor((now - +el.dataset.sinceDays) / DAY));
      if (el.firstChild && el.firstChild.nodeValue !== d) el.firstChild.nodeValue = d;
    });
  }

  // ================= 筛选交互（首页） =================
  function syncUrl() {
    const sp = new URLSearchParams();
    if (ui.cat !== 'all') sp.set('cat', ui.cat);
    if (ui.vendor !== 'all') sp.set('v', ui.vendor);
    if (ui.important) sp.set('hot', '1');
    const qs = sp.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
  }
  function setCat(c) { ui.cat = c; syncUrl(); renderFeed(); }
  function setVendor(v) { ui.vendor = ui.vendor === v ? 'all' : v; syncUrl(); renderFeed(); }

  function bindHome() {
    if (!$('#feed-list')) return;
    const sp = new URLSearchParams(location.search);
    ui.cat = CATS.includes(sp.get('cat')) ? sp.get('cat') : 'all';
    ui.vendor = sp.get('v') || 'all';
    ui.important = sp.get('hot') === '1';
    $('#important').checked = ui.important;
    $('#cat-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-cat]'); if (b) setCat(b.dataset.cat); });
    $('#vendor-select').addEventListener('change', (e) => { ui.vendor = e.target.value; syncUrl(); renderFeed(); });
    $('#important').addEventListener('change', (e) => { ui.important = e.target.checked; syncUrl(); renderFeed(); });
    $('.feed-tools').addEventListener('click', (e) => { if (e.target.closest('[data-clear-vendor]')) { ui.vendor = 'all'; syncUrl(); renderFeed(); } });
    $('#trends').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { setCat(b.dataset.cat); $('#feed').scrollIntoView({ behavior: 'smooth' }); } });
    $('#vendors').addEventListener('click', (e) => { const b = e.target.closest('[data-vendor]'); if (b) { setVendor(b.dataset.vendor); $('#feed').scrollIntoView({ behavior: 'smooth' }); } });
    $('#feed-list').addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const el = e.target.closest('.row');
      if (!el) return;
      select(el, false);
      toggleOpen(el);
    });
    document.addEventListener('click', (e) => {
      const j = e.target.closest('[data-jump]');
      if (!j) return;
      e.preventDefault();
      jumpTo(j.dataset.jump);
    });
    addEventListener('resize', movePill);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => { if (es[0].isIntersecting && rendered < units.length) appendRows(PAGE); }, { rootMargin: '600px 0px' }).observe($('#sentinel'));
    }
  }

  // ================= 加载 =================
  async function getJson(name) {
    try {
      const r = await fetch(`/data/${name}.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }

  let firstLoad = true;
  async function load() {
    const [feed, resets, status, meta, digest] = await Promise.all(['feed', 'resets', 'status', 'meta', 'digest'].map(getJson));
    const oldIds = new Set(items.map((x) => x.id));
    data = { feed: feed || { items: [] }, resets, status, meta, digest };
    buildItems();
    renderHeadline();
    renderGlance();
    renderFeed();
    renderDigest();
    renderTrends();
    renderVendors();
    renderRadar();
    renderResets();
    renderStatus();
    renderMeta();
    if (firstLoad) {
      const sp = new URLSearchParams(location.search);
      if (sp.get('focus')) jumpTo(sp.get('focus'));
      else if (location.hash) { const el = document.getElementById(location.hash.slice(1)); if (el) requestAnimationFrame(() => el.scrollIntoView({ behavior: 'instant' })); }
      if (sp.get('search')) palOpen();
    } else if ($('#toast')) {
      const fresh = items.filter((x) => !oldIds.has(x.id)).length;
      if (fresh) {
        const t = $('#toast');
        t.textContent = `有 ${fresh} 条新动态 · 点击查看`;
        t.hidden = false;
        setTimeout(() => { t.hidden = true; }, 12000);
      }
    }
    firstLoad = false;
  }
  $('#toast')?.addEventListener('click', () => { $('#toast').hidden = true; $('#feed')?.scrollIntoView({ behavior: 'smooth' }); });

  if (location.hash) history.scrollRestoration = 'manual';
  bindHome();
  load();
  setInterval(tick, 1000);
  setInterval(load, 10 * 60 * 1000);
})();
