(() => {
  'use strict';

  // ================= 工具 =================
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const DAY = 86400000;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };

  const CAT = { model: '新模型', feature: '新功能', statement: '官方动态', tip: '使用技巧', other: '其他' };
  const VENDOR = { Qwen: 'Qwen 通义', Moonshot: 'Kimi', Zhipu: '智谱 GLM', Other: '其他' };
  const VCOLOR = {
    Anthropic: '#d97757', OpenAI: '#10a37f', Google: '#4c8bf5', DeepSeek: '#4d6bfe', Qwen: '#7c6cf0',
    Mistral: '#ff7a1a', Moonshot: '#9aa2ff', Zhipu: '#3d7eff', MiniMax: '#f2456b', xAI: '#c8ccd4',
    Meta: '#1877f2', GitHub: '#a371f7', Other: '#8792a2',
  };
  const vendorName = (v) => VENDOR[v] || v;
  const vcolor = (v) => VCOLOR[v] || VCOLOR.Other;
  const PAGE = 40;

  const ui = { cat: 'all', vendor: 'all', q: '', important: false };
  let data = { feed: { items: [] }, resets: null, status: null, meta: null };
  let list = []; // 当前筛选结果
  let rendered = 0; // 已渲染条数（无限滚动）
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
  const hash01 = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return ((h >>> 0) % 10000) / 10000; };

  // 固定周期重置（目前卡片都是不定期，保留以便以后加）
  function zoned(date, tz) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
    return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
  }
  const offset = (t, tz) => { const z = zoned(new Date(t), tz); return Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - Math.floor(t / 1000) * 1000; };
  function fromZoned(y, m, d, h, mi, tz) { const g = Date.UTC(y, m - 1, d, h, mi); let t = g - offset(g, tz); const o2 = offset(t, tz); if (g - o2 !== t) t = g - o2; return t; }
  const addDays = (y, m, d, n) => { const x = new Date(Date.UTC(y, m - 1, d + n)); return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()]; };
  function nextScheduled(sch, now) {
    const [hh, mm] = sch.time.split(':').map(Number);
    const z = zoned(new Date(now), sch.tz);
    if (sch.type === 'daily') {
      let next = fromZoned(z.y, z.m, z.d, hh, mm, sch.tz);
      if (next <= now) next = fromZoned(...addDays(z.y, z.m, z.d, 1), hh, mm, sch.tz);
      return next;
    }
    let next = fromZoned(z.y, z.m, sch.day, hh, mm, sch.tz);
    if (next <= now) next = fromZoned(z.m === 12 ? z.y + 1 : z.y, z.m === 12 ? 1 : z.m + 1, sch.day, hh, mm, sch.tz);
    return next;
  }

  // ================= 浮动提示 =================
  const tip = $('#tip');
  function showTip(el, html) {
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
  const hideTip = () => { tip.hidden = true; };
  function bindTips(root, selector, htmlFor) {
    root.addEventListener('mouseover', (e) => { const el = e.target.closest(selector); if (el) showTip(el, htmlFor(el)); });
    root.addEventListener('mouseout', (e) => { if (e.target.closest(selector)) hideTip(); });
    root.addEventListener('focusin', (e) => { const el = e.target.closest(selector); if (el) showTip(el, htmlFor(el)); });
    root.addEventListener('focusout', hideTip);
  }
  addEventListener('scroll', hideTip, { passive: true });

  // ================= 数字动画 =================
  function countUp(el) {
    const target = Number(el.dataset.count) || 0;
    if (reduceMotion || target === 0) { el.textContent = target; return; }
    const t0 = performance.now(), dur = 900;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = Math.round(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // 机械计数器：只有变化的数字才滚动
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
    // 保底：某些情况下（如后台标签页）观察回调不触发，已在屏幕内的元素直接显示
    setTimeout(() => els.forEach((el) => { if (!el.classList.contains('in') && el.getBoundingClientRect().top < innerHeight) el.classList.add('in'); }), 1200);
  }

  // ================= 顶部统计 =================
  function renderStats() {
    const now = Date.now();
    const items = data.feed.items;
    const d1 = items.filter((x) => now - Date.parse(x.publishedAt) <= DAY).length;
    const m7 = items.filter((x) => x.category === 'model' && now - Date.parse(x.publishedAt) <= 7 * DAY).length;
    const r = data.resets;
    let latest = null;
    for (const e of r?.events || []) if (!latest || e.at > latest.at) latest = e;
    const prod = latest && r.products.find((p) => p.id === latest.product);
    const srcs = data.meta?.sources || [];
    const ok = srcs.filter((s) => s.ok).length;
    $('#stats').innerHTML = `
      <a class="stat" href="#feed" data-jump-cat="all"><span>24 小时新动态</span><b data-count="${d1}">0</b></a>
      <a class="stat" href="#feed" data-jump-cat="model"><span>本周新模型</span><b data-count="${m7}">0</b></a>
      <a class="stat" href="#resets"><span>最近一次全员重置</span><b>${latest ? esc(prod?.name.replace(/\s*额度$/, '') || latest.product) : '—'}<em>${latest ? esc(ago(new Date(latest.at))) : ''}</em></b></a>
      <a class="stat" href="#status"><span>信息源在线</span><b><span data-count="${ok}" style="display:inline;font-size:inherit;color:inherit">0</span><em>/ ${srcs.length}</em></b></a>`;
    $$('#stats [data-count]').forEach(countUp);
  }

  // ================= 雷达 =================
  function renderRadar() {
    const now = Date.now(), WIN = 7 * DAY;
    const recent = data.feed.items.filter((x) => now - Date.parse(x.publishedAt) <= WIN).slice(0, 90);
    const cnt = {};
    for (const x of recent) cnt[x.vendor] = (cnt[x.vendor] || 0) + 1;
    const vendors = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
    const span = 360 / Math.max(vendors.length, 1);
    const pos = (deg, r) => [50 + 50 * r * Math.sin((deg * Math.PI) / 180), 50 - 50 * r * Math.cos((deg * Math.PI) / 180)];

    $('#radar-sectors').innerHTML = vendors
      .map((v, i) => { const [x, y] = pos((i + 0.5) * span, 0.86); return `<span style="left:${x}%;top:${y}%">${esc(vendorName(v)).toUpperCase()}</span>`; })
      .join('');
    $('#radar-blips').innerHTML = recent
      .map((x) => {
        const i = vendors.indexOf(x.vendor);
        const deg = i * span + span * (0.12 + 0.76 * hash01(x.id));
        // 用平方根拉开距离：最近一两天的内容多，线性分布会全挤在中心
        const r = 0.12 + 0.68 * Math.sqrt(Math.min(1, Math.max(0, now - Date.parse(x.publishedAt)) / WIN));
        const [left, top] = pos(deg, r);
        return `<button class="blip${x.importance >= 4 ? ' big' : ''}" type="button" data-id="${esc(x.id)}"
          style="left:${left.toFixed(2)}%;top:${top.toFixed(2)}%;--b:var(--c-${esc(x.category)});--d:${((deg / 360) * 6).toFixed(2)}s"
          aria-label="${esc(x.title)}"></button>`;
      })
      .join('');
    $('#radar-cap').textContent = recent.length
      ? `最近 7 天 ${recent.length} 条动态 · 越靠近中心越新 · 点光点跳到那条`
      : '最近 7 天暂无动态';
    // 让扫描线和光点的闪烁同步
    const sw = $('#radar-sweep');
    sw.style.animation = 'none'; void sw.offsetWidth; sw.style.animation = '';
  }
  const itemById = (id) => data.feed.items.find((x) => x.id === id);
  bindTips($('#radar-blips'), '.blip', (el) => {
    const x = itemById(el.dataset.id);
    return x ? `<small>${esc(vendorName(x.vendor))} · ${esc(CAT[x.category] || '')} · ${esc(ago(new Date(x.publishedAt)))}</small>${esc(x.title)}` : '';
  });
  $('#radar-blips').addEventListener('click', (e) => { const b = e.target.closest('.blip'); if (b) jumpTo(b.dataset.id); });

  // ================= 额度重置 =================
  function renderResets() {
    const r = data.resets;
    const grid = $('#reset-grid');
    if (!r) { grid.innerHTML = '<p class="empty-state">额度数据加载失败</p>'; return; }
    const now = Date.now();
    const pendingAll = (r.candidates || []).filter((c) => c.status === 'pending');
    const RANGE = 180 * DAY;

    grid.innerHTML = r.products.map((p) => {
      const c = vcolor(p.vendor);
      const pending = pendingAll.filter((x) => x.product === p.id);
      const pendingHtml = pending.length
        ? `<div class="pending"><b>${pending.length} 条疑似重置待确认</b>：${pending.slice(0, 2).map((x) => `<a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>`).join('；')}</div>`
        : '';
      const top = (tag) => `<div class="rc-top"><span><i class="vdot"></i>${esc(vendorName(p.vendor))}</span>${tag}</div>
        <h3><a href="reset/${esc(p.id)}/">${esc(p.name)}</a></h3><p class="scope">${esc(p.scope || '')}</p>`;

      if (p.kind === 'scheduled') {
        const next = nextScheduled(p.schedule, now);
        return `<article class="rc" style="--card-c:${c}">${top('<span class="tag">固定周期</span>')}
          <div class="rc-label">距下次重置</div>
          <div class="odo" data-until="${next}">${odoHtml(next - now)}</div>
          <p class="meter-text">下次：<b>${esc(fmtDate(new Date(next)))}</b> · ${esc(p.rule || '')}</p>${pendingHtml}</article>`;
      }

      const events = (r.events || []).filter((e) => e.product === p.id).sort((a, b) => b.at.localeCompare(a.at));
      if (!events.length) {
        return `<article class="rc" style="--card-c:${c}">${top('<span class="tag">不定期</span>')}
          <div class="rc-label">距上次全员重置</div><div class="odo empty">暂无记录</div>${pendingHtml}</article>`;
      }
      const last = events[0];
      const lastT = Date.parse(last.at);
      const waited = now - lastT;
      const gaps = events.slice(0, -1).map((e, i) => Date.parse(e.at) - Date.parse(events[i + 1].at));
      const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
      const longest = Math.max(waited, ...gaps);
      const over = avg && waited > avg;
      // 进度条以平均间隔为中线：过了中线 = 已超过平均
      const max = Math.max(avg * 2, waited * 1.05) || 1;
      const scope = (e) => (e.scope && !/^(all|everyone)$/i.test(e.scope) ? `（${esc(e.scope)}）` : '');
      const link = (e) => (e.url ? `<a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">${/x\.com|twitter\.com/.test(e.url) ? '原帖' : '来源'} ↗</a>` : '');
      const dots = events
        .filter((e) => now - Date.parse(e.at) <= RANGE)
        .map((e, i) => `<button class="strip-dot${i === 0 ? ' last' : ''}" type="button" style="left:${(100 - ((now - Date.parse(e.at)) / RANGE) * 100).toFixed(2)}%"
            data-tip-date="${esc(fmtDate(new Date(e.at)))}" data-tip-note="${esc((e.note || '').slice(0, 140))}" data-url="${esc(safeUrl(e.url))}" aria-label="${esc(fmtDate(new Date(e.at)))} 的重置"></button>`)
        .join('');

      return `<article class="rc" style="--card-c:${c}">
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
        <details class="history"><summary>历史记录 · <a href="reset/${esc(p.id)}/">完整页面 →</a></summary><ol>${events
          .slice(0, 40)
          .map((e) => `<li><b>${esc(fmtDate(new Date(e.at)))}</b>${scope(e)} ${link(e)}${e.note ? `<span>${esc(e.note)}</span>` : ''}</li>`)
          .join('')}</ol></details>
        ${pendingHtml}</article>`;
    }).join('');

    reveal($$('.rc', grid));
  }
  bindTips($('#reset-grid'), '.strip-dot', (el) => `<small>${esc(el.dataset.tipDate)}</small>${esc(el.dataset.tipNote || '全员重置')}`);
  $('#reset-grid').addEventListener('click', (e) => {
    const d = e.target.closest('.strip-dot');
    if (d && d.dataset.url && d.dataset.url !== '#') open(d.dataset.url, '_blank', 'noopener');
  });

  function tick() {
    const now = Date.now();
    $$('.odo[data-since]').forEach((el) => odoUpdate(el, now - +el.dataset.since));
    let roll = false;
    $$('.odo[data-until]').forEach((el) => { const left = +el.dataset.until - now; if (left <= 0) roll = true; odoUpdate(el, left); });
    if (roll) renderResets();
  }

  // ================= 服务状态 =================
  function renderStatus() {
    const s = data.status;
    const grid = $('#status-grid');
    if (!s?.vendors || !Object.keys(s.vendors).length) { grid.innerHTML = '<p class="empty-state">暂无状态数据</p>'; return; }
    const order = ['Anthropic', 'OpenAI', 'Google'];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    grid.innerHTML = Object.entries(s.vendors)
      .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
      .map(([vendor, v]) => {
        const items = (v.items || []).filter((x) => x.publishedAt);
        const active = items.filter((x) => !x.resolved);
        const bars = Array.from({ length: 30 }, (_, k) => {
          const start = today.getTime() - (29 - k) * DAY;
          const hit = items.filter((x) => { const t = Date.parse(x.publishedAt); return t >= start && t < start + DAY; });
          const lvl = hit.length === 0 ? '' : hit.length >= 2 || hit.some((x) => !x.resolved) ? 'l2' : 'l1';
          const label = `${fmtDate(new Date(start), false)} · ${hit.length ? `${hit.length} 起故障：${hit.map((x) => x.title).join('；')}` : '无故障'}`;
          return `<i class="${lvl}" data-tip="${esc(label.slice(0, 220))}"></i>`;
        }).join('');
        const row = (x) => `<li><span class="dot${x.resolved ? '' : ' bad'}"></span><div><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>
          <time>${esc(fmtDate(new Date(x.publishedAt)))} · ${x.resolved ? '已恢复' : '处理中'}</time></div></li>`;
        return `<div class="st" style="--card-c:${vcolor(vendor)}">
          <h3>${esc(v.filtered ? v.name : vendorName(vendor))}${v.page ? `<a href="${esc(safeUrl(v.page))}" target="_blank" rel="noopener">状态页 ↗</a>` : ''}</h3>
          <div class="st-now"><span class="dot${active.length ? ' bad' : ''}"></span>${active.length ? `${active.length} 个故障处理中` : '当前没有进行中的故障'}</div>
          <div class="bars">${bars}</div><div class="bars-axis"><span>30 天前</span><span>今天</span></div>
          ${items.length ? `<ul>${items.slice(0, 3).map(row).join('')}</ul>${items.length > 3 ? `<ul hidden>${items.slice(3, 12).map(row).join('')}</ul><button class="more-btn" type="button">展开更多（${Math.min(items.length, 12) - 3}）</button>` : ''}` : ''}
        </div>`;
      })
      .join('');
    reveal($$('.st', grid));
  }
  bindTips($('#status-grid'), '.bars i', (el) => esc(el.dataset.tip));
  $('#status-grid').addEventListener('click', (e) => {
    const b = e.target.closest('.more-btn');
    if (!b) return;
    const ul = b.previousElementSibling;
    ul.hidden = !ul.hidden;
    b.textContent = ul.hidden ? b.textContent.replace('收起', '展开更多') : '收起';
  });

  // ================= 动态列表 =================
  function filtered(ignore) {
    const q = ui.q.trim().toLowerCase();
    return data.feed.items.filter((x) =>
      (ignore === 'cat' || ui.cat === 'all' || x.category === ui.cat) &&
      (ignore === 'vendor' || ui.vendor === 'all' || x.vendor === ui.vendor) &&
      (!ui.important || x.importance >= 4) &&
      (!q || `${x.title} ${x.summary} ${x.originalTitle}`.toLowerCase().includes(q)));
  }

  function movePill() {
    const btn = $('#cat-tabs button[aria-selected="true"]');
    const pill = $('#seg-pill');
    if (!btn || !btn.offsetWidth) return;
    pill.style.width = `${btn.offsetWidth}px`;
    pill.style.transform = `translateX(${btn.offsetLeft}px)`;
    $('#cat-tabs').classList.add('ready');
  }

  function renderTabs() {
    const base = filtered('cat');
    const count = (c) => base.filter((x) => x.category === c).length;
    const cats = ['all', 'model', 'feature', 'statement', 'tip'];
    if (count('other')) cats.push('other');
    const seg = $('#cat-tabs');
    $$('button', seg).forEach((b) => b.remove());
    seg.insertAdjacentHTML('beforeend', cats
      .map((c) => `<button role="tab" type="button" data-cat="${c}" aria-selected="${ui.cat === c}">${c === 'all' ? '全部' : CAT[c]}<span class="n">${c === 'all' ? base.length : count(c)}</span></button>`)
      .join(''));
    movePill(); // 同步定位一次（读取 offsetLeft 会立即排版），再在下一帧校正
    requestAnimationFrame(movePill);

    const vbase = filtered('vendor');
    const vc = {};
    for (const x of vbase) vc[x.vendor] = (vc[x.vendor] || 0) + 1;
    const vendors = Object.keys(vc).sort((a, b) => (a === 'Other') - (b === 'Other') || vc[b] - vc[a]);
    if (ui.vendor !== 'all' && !vc[ui.vendor]) vendors.unshift(ui.vendor);
    $('#vendor-chips').innerHTML = [`<button type="button" data-vendor="all" aria-pressed="${ui.vendor === 'all'}">全部厂商</button>`]
      .concat(vendors.map((v) => `<button type="button" data-vendor="${esc(v)}" aria-pressed="${ui.vendor === v}"><i class="vdot" style="--card-c:${vcolor(v)};width:6px;height:6px;margin-right:6px;box-shadow:none"></i>${esc(vendorName(v))}<span class="n">${vc[v] || 0}</span></button>`))
      .join('');
  }

  function itemHtml(x) {
    const d = new Date(x.publishedAt);
    const isNew = lastVisit && Date.parse(x.publishedAt) > lastVisit;
    const showOrig = x.originalTitle && x.originalTitle !== x.title;
    return `<article class="it cat-${esc(x.category)}" tabindex="0" data-id="${esc(x.id)}">
      <div class="it-meta">
        <span class="cat">${esc(CAT[x.category] || '其他')}</span>
        <span class="vend">${esc(vendorName(x.vendor))}</span>
        <time datetime="${esc(x.publishedAt)}" title="${esc(d.toLocaleString('zh-CN'))}">${esc(ago(d))}</time>
        ${isNew ? '<span class="badge new">NEW</span>' : ''}
        ${x.importance >= 4 ? '<span class="badge hot">重要</span>' : ''}
        ${x.community ? '<span class="badge com">社区</span>' : ''}
      </div>
      <h4>${esc(x.title)}</h4>
      ${x.summary ? `<p class="it-sum">${esc(x.summary)}</p>` : ''}
      <div class="it-more"><div><div class="it-more-in">
        <span class="orig">${showOrig ? `${esc(x.originalTitle)} · ` : ''}${esc(x.sourceName || '')} · ${esc(domain(x.url))}</span>
        <a class="btn" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">阅读原文 ↗</a>
      </div></div></div>
    </article>`;
  }

  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dayKeyOf = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  function dayLabel(d) {
    const now = new Date();
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    return sameDay(d, now) ? '今天' : sameDay(d, yest) ? '昨天' : week[d.getDay()];
  }

  function appendItems(n) {
    const box = $('#feed-list');
    const end = Math.min(list.length, rendered + n);
    const newDays = [];
    for (let i = rendered; i < end; i++) {
      const x = list[i];
      const d = new Date(x.publishedAt);
      const key = dayKeyOf(d);
      let day = box.lastElementChild;
      if (!day || day.dataset.key !== key) {
        const count = list.filter((y) => dayKeyOf(new Date(y.publishedAt)) === key).length;
        box.insertAdjacentHTML('beforeend', `<div class="day" data-key="${key}"><h3 class="day-h">${dayLabel(d)} · ${esc(fmtDate(d, false))}<small>${count} 条</small></h3><div class="items"></div></div>`);
        day = box.lastElementChild;
        newDays.push(day);
      }
      $('.items', day).insertAdjacentHTML('beforeend', itemHtml(x));
    }
    rendered = end;
    reveal(newDays);
  }

  function renderFeed() {
    renderTabs();
    list = filtered();
    rendered = 0;
    const box = $('#feed-list');
    box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<p class="empty-state">没有符合条件的动态</p>'; return; }
    appendItems(PAGE);
  }

  // 无限滚动
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((es) => { if (es[0].isIntersecting && rendered < list.length) appendItems(PAGE); }, { rootMargin: '600px 0px' }).observe($('#sentinel'));
  }

  function toggleOpen(el, force) {
    el.classList.toggle('open', force);
  }
  $('#feed-list').addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const el = e.target.closest('.it');
    if (!el) return;
    select(el, false);
    toggleOpen(el);
  });

  function jumpTo(id) {
    let idx = filtered().findIndex((x) => x.id === id);
    if (idx < 0) { Object.assign(ui, { cat: 'all', vendor: 'all', q: '', important: false }); $('#q').value = ''; $('#important').checked = false; syncUrl(); }
    renderFeed();
    idx = list.findIndex((x) => x.id === id);
    if (idx < 0) return;
    if (idx >= rendered) appendItems(idx - rendered + 1);
    const el = $(`.it[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    el.classList.add('open', 'flash');
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    setTimeout(() => el.classList.remove('flash'), 1800);
    select(el, false);
  }

  // 键盘：/ 搜索，j/k 上下，Enter 展开，o 打开原文，t 切换主题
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
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches('input, textarea, select')) {
      if (e.key === 'Escape') {
        if (e.target.id === 'q' && e.target.value) { e.target.value = ''; ui.q = ''; renderFeed(); }
        e.target.blur();
      }
      return;
    }
    const items = $$('.it');
    const i = sel ? items.indexOf(sel) : -1;
    if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
    else if (e.key === 'j') { e.preventDefault(); if (i + 1 >= items.length - 3 && rendered < list.length) appendItems(PAGE); const all = $$('.it'); select(all[Math.min(i + 1, all.length - 1)]); }
    else if (e.key === 'k') { e.preventDefault(); select(items[Math.max(i - 1, 0)]); }
    else if (e.key === 'Enter' && e.target.classList.contains('it')) { e.preventDefault(); toggleOpen(e.target); }
    else if (e.key === 'o' && sel) { const a = $('.btn', sel); if (a && a.href !== '#') open(a.href, '_blank', 'noopener'); }
    else if (e.key === 't') toggleTheme();
    else if (e.key === 'Escape' && sel) { toggleOpen(sel, false); select(null); }
  });

  // ================= 页脚 / 顶栏 =================
  function renderMeta() {
    const m = data.meta;
    if (m?.siteName) $('#site-name').textContent = m.siteName;
    const upd = m?.updatedAt ? new Date(m.updatedAt) : null;
    $('#updated').textContent = upd ? `${ago(upd)}更新` : '等待数据';
    if (upd) $('.live').title = `数据更新于 ${upd.toLocaleString('zh-CN')}`;
    const srcs = m?.sources || [];
    const bad = srcs.filter((s) => !s.ok).length;
    $('#foot').innerHTML = `
      <p>非官方聚合站，内容以各厂商官方发布为准；中文标题和摘要由 AI 整理，可能有误，请以原文为准。额度重置记录来自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>。</p>
      <p>每 30 分钟检查一次信息源${upd ? ` · 最近更新 ${esc(upd.toLocaleString('zh-CN'))}` : ''}${m?.usageMonth ? ` · 本月 AI 整理费用约 $${m.usageMonth.estCostUsd}` : ''}</p>
      <p>快捷键：<kbd>/</kbd> 搜索 · <kbd>j</kbd><kbd>k</kbd> 上下 · <kbd>Enter</kbd> 展开 · <kbd>o</kbd> 打开原文 · <kbd>t</kbd> 切换深浅色</p>
      <details><summary>信息源（${srcs.length} 个${bad ? `，<span style="color:var(--bad)">${bad} 个异常</span>` : '，全部正常'}）</summary>
        <ul class="src-list">${srcs.map((s) => `<li class="${s.ok ? '' : 'bad'}">${s.ok ? '●' : '○'} ${esc(s.name)}${s.ok ? '' : ` — ${esc((s.lastError || '').slice(0, 60))}`}</li>`).join('')}</ul></details>`;
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    store.set('theme', next);
    $('meta[name="theme-color"]').content = next === 'light' ? '#f4f3ef' : '#07090d';
  }
  $('#theme-btn').addEventListener('click', toggleTheme);

  // ================= 筛选交互 =================
  function syncUrl() {
    const sp = new URLSearchParams();
    if (ui.cat !== 'all') sp.set('cat', ui.cat);
    if (ui.vendor !== 'all') sp.set('v', ui.vendor);
    if (ui.important) sp.set('hot', '1');
    const qs = sp.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
  }

  function bind() {
    const sp = new URLSearchParams(location.search);
    ui.cat = sp.get('cat') || 'all';
    ui.vendor = sp.get('v') || 'all';
    ui.important = sp.get('hot') === '1';
    $('#important').checked = ui.important;

    $('#cat-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-cat]');
      if (b) { ui.cat = b.dataset.cat; syncUrl(); renderFeed(); }
    });
    $('#vendor-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-vendor]');
      if (b) { ui.vendor = ui.vendor === b.dataset.vendor ? 'all' : b.dataset.vendor; syncUrl(); renderFeed(); }
    });
    $('#stats').addEventListener('click', (e) => {
      const a = e.target.closest('[data-jump-cat]');
      if (a) { ui.cat = a.dataset.jumpCat; ui.vendor = 'all'; syncUrl(); renderFeed(); }
    });
    let timer;
    $('#q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => { ui.q = e.target.value; renderFeed(); }, 150); });
    $('#important').addEventListener('change', (e) => { ui.important = e.target.checked; syncUrl(); renderFeed(); });
    addEventListener('resize', movePill);
  }

  // ================= 加载 =================
  async function getJson(name) {
    try {
      const r = await fetch(`data/${name}.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }

  let firstLoad = true;
  async function load() {
    const [feed, resets, status, meta] = await Promise.all(['feed', 'resets', 'status', 'meta'].map(getJson));
    const oldIds = new Set(data.feed.items.map((x) => x.id));
    data = { feed: feed || { items: [] }, resets, status, meta };
    renderStats();
    renderRadar();
    renderResets();
    renderStatus();
    renderFeed();
    renderMeta();
    if (firstLoad) {
      if (location.hash) { const el = document.getElementById(location.hash.slice(1)); if (el) requestAnimationFrame(() => el.scrollIntoView({ behavior: 'instant' })); }
    } else {
      const fresh = data.feed.items.filter((x) => !oldIds.has(x.id)).length;
      if (fresh) {
        const t = $('#toast');
        t.textContent = `有 ${fresh} 条新动态 · 点击查看`;
        t.hidden = false;
        setTimeout(() => { t.hidden = true; }, 12000);
      }
    }
    firstLoad = false;
  }
  $('#toast').addEventListener('click', () => { $('#toast').hidden = true; $('#feed').scrollIntoView({ behavior: 'smooth' }); });

  // 页脚邮箱链接：HTML 里存的是倒序片段，这里拼回来（减少被爬虫收集）
  $$('.mail-link').forEach((a) => {
    const m = `${[...a.dataset.u].reverse().join('')}@${[...a.dataset.d].reverse().join('')}`;
    a.href = `mailto:${m}`;
    a.textContent = m;
  });

  if (location.hash) history.scrollRestoration = 'manual';
  bind();
  load();
  setInterval(tick, 1000);
  setInterval(load, 10 * 60 * 1000);
})();
