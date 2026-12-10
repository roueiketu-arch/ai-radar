(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const domain = (u) => {
    try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
  };

  const CAT = { model: '新模型', feature: '新功能', statement: '官方动态', tip: '使用技巧', other: '其他' };
  const VENDOR = {
    Qwen: 'Qwen 通义', Moonshot: 'Kimi 月之暗面', Zhipu: '智谱 GLM', DeepSeek: 'DeepSeek',
    Other: '其他',
  };
  const vendorName = (v) => VENDOR[v] || v;
  const PAGE = 60;

  const ui = { cat: 'all', vendor: 'all', q: '', important: false, limit: PAGE };
  let data = { feed: { items: [] }, resets: null, status: null, meta: null };

  // ---------- 时间工具 ----------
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
    if (s < 86400 * 7) return `${Math.floor(s / 86400)} 天前`;
    return fmtDate(d, false);
  }

  function split(ms) {
    const t = Math.max(0, Math.floor(ms / 1000));
    return { d: Math.floor(t / 86400), h: Math.floor((t % 86400) / 3600), m: Math.floor((t % 3600) / 60), s: t % 60 };
  }
  function clockHtml(ms) {
    const { d, h, m, s } = split(ms);
    const hms = `${pad(h)}:${pad(m)}:${pad(s)}`;
    return d > 0 ? `<span class="d">${d}</span><small>天</small>${hms}` : hms;
  }
  function durText(ms) {
    const { d, h, m } = split(ms);
    if (d > 0) return `${d} 天 ${h} 小时`;
    if (h > 0) return `${h} 小时 ${m} 分`;
    return `${m} 分钟`;
  }

  // 某时区的"墙上时间" ↔ UTC 时间戳
  function zoned(date, tz) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
    return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
  }
  function offset(t, tz) {
    const z = zoned(new Date(t), tz);
    return Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - Math.floor(t / 1000) * 1000;
  }
  function fromZoned(y, m, d, h, mi, tz) {
    const guess = Date.UTC(y, m - 1, d, h, mi);
    let t = guess - offset(guess, tz);
    const o2 = offset(t, tz);
    if (guess - o2 !== t) t = guess - o2;
    return t;
  }
  const addDays = (y, m, d, n) => {
    const x = new Date(Date.UTC(y, m - 1, d + n));
    return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()];
  };

  /** 固定周期重置：返回上一次和下一次重置的时间戳 */
  function scheduleBounds(sch, now) {
    const [hh, mm] = sch.time.split(':').map(Number);
    const z = zoned(new Date(now), sch.tz);
    if (sch.type === 'daily') {
      let next = fromZoned(z.y, z.m, z.d, hh, mm, sch.tz);
      if (next <= now) next = fromZoned(...addDays(z.y, z.m, z.d, 1), hh, mm, sch.tz);
      const nz = zoned(new Date(next), sch.tz);
      return { prev: fromZoned(...addDays(nz.y, nz.m, nz.d, -1), hh, mm, sch.tz), next };
    }
    if (sch.type === 'weekly') {
      const wd = new Date(Date.UTC(z.y, z.m - 1, z.d)).getUTCDay();
      let next = fromZoned(...addDays(z.y, z.m, z.d, (sch.weekday - wd + 7) % 7), hh, mm, sch.tz);
      if (next <= now) next += 7 * 86400000;
      return { prev: next - 7 * 86400000, next };
    }
    // monthly
    let next = fromZoned(z.y, z.m, sch.day, hh, mm, sch.tz);
    if (next <= now) next = fromZoned(z.m === 12 ? z.y + 1 : z.y, z.m === 12 ? 1 : z.m + 1, sch.day, hh, mm, sch.tz);
    const nz = zoned(new Date(next), sch.tz);
    const prev = fromZoned(nz.m === 1 ? nz.y - 1 : nz.y, nz.m === 1 ? 12 : nz.m - 1, sch.day, hh, mm, sch.tz);
    return { prev, next };
  }

  // ---------- 额度重置 ----------
  function renderResets() {
    const r = data.resets;
    const grid = $('#reset-grid');
    if (!r) { grid.innerHTML = '<p class="empty-state">额度数据加载失败</p>'; return; }
    const now = Date.now();
    const pendingAll = (r.candidates || []).filter((c) => c.status === 'pending');

    const cards = r.products.map((p) => {
      const pending = pendingAll.filter((c) => c.product === p.id);
      const pendingHtml = pending.length
        ? `<div class="pending"><b>${pending.length} 条疑似重置消息待确认</b>：${pending
            .slice(0, 2)
            .map((c) => `<a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener">${esc(c.title)}</a>`)
            .join('；')}</div>`
        : '';
      const head = `
        <div class="rc-top"><span>${esc(vendorName(p.vendor))}</span>
          <span class="kind ${p.kind}">${p.kind === 'scheduled' ? '固定周期' : '不定期'}</span></div>
        <h3>${esc(p.name)}</h3><p class="scope">${esc(p.scope || '')}</p>`;

      if (p.kind === 'scheduled') {
        const { prev, next } = scheduleBounds(p.schedule, now);
        return `<article class="reset-card">${head}
          <div class="clock-label">距下次重置</div>
          <div class="clock" data-until="${next}">${clockHtml(next - now)}</div>
          <dl class="facts">
            <div><dt>下次</dt><dd>${esc(fmtDate(new Date(next)))}</dd></div>
            <div><dt>上次</dt><dd>${esc(fmtDate(new Date(prev)))}（<span data-since-text="${prev}">已过 ${durText(now - prev)}</span>）</dd></div>
            <div><dt>规则</dt><dd>${esc(p.rule || '')}${p.source ? ` · <a href="${esc(safeUrl(p.source))}" target="_blank" rel="noopener">官方文档</a>` : ''}</dd></div>
          </dl>
          ${pendingHtml}</article>`;
      }

      const events = (r.events || []).filter((e) => e.product === p.id).sort((a, b) => b.at.localeCompare(a.at));
      const last = events[0];
      let body;
      if (!last) {
        body = `<div class="clock-label">距上次全员重置</div>
          <div class="clock empty">暂无记录，官方宣布全员重置后会记在这里</div>`;
      } else {
        const lastT = Date.parse(last.at);
        const gaps = events.slice(0, -1).map((e, i) => Date.parse(e.at) - Date.parse(events[i + 1].at));
        const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
        const longest = gaps.length ? Math.max(...gaps, now - lastT) : 0;
        const src = (e) => (e.url ? ` · <a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">${/x\.com|twitter\.com/.test(e.url) ? '原帖' : '来源'}</a>` : '');
        const scope = (e) => (e.scope && !/^(all|everyone)$/i.test(e.scope) ? `（${esc(e.scope)}）` : '');
        body = `<div class="clock-label">距上次全员重置</div>
          <div class="clock" data-since="${lastT}">${clockHtml(now - lastT)}</div>
          <dl class="facts">
            <div><dt>上次</dt><dd>${esc(fmtDate(new Date(lastT)))}${scope(last)}${src(last)}</dd></div>
            <div><dt>累计</dt><dd>${events.length} 次${avg ? ` · 平均间隔 ${durText(avg)}` : ''}</dd></div>
            ${longest ? `<div><dt>最长</dt><dd>${durText(longest)}未重置</dd></div>` : ''}
          </dl>
          ${last.note ? `<blockquote class="quote">${esc(last.note)}</blockquote>` : ''}
          ${events.length > 1 ? `<details class="history"><summary>历史记录（${events.length}）</summary><ol>${events
            .slice(0, 30)
            .map((e) => `<li><b>${esc(fmtDate(new Date(e.at)))}</b>${scope(e)}${src(e)}${e.note ? `<br><span>${esc(e.note)}</span>` : ''}</li>`)
            .join('')}</ol></details>` : ''}`;
      }
      return `<article class="reset-card">${head}${body}
        ${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}${pendingHtml}</article>`;
    });

    const orphan = pendingAll.filter((c) => !c.product);
    if (orphan.length) {
      cards.push(`<article class="reset-card">
        <div class="rc-top"><span>待核对</span><span class="kind adhoc">未识别产品</span></div>
        <h3>疑似额度重置消息</h3>
        <div class="pending">${orphan
          .slice(0, 4)
          .map((c) => `<a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener">${esc(c.title)}</a>`)
          .join('<br>')}</div></article>`);
    }
    grid.innerHTML = cards.join('');
  }

  function tick() {
    const now = Date.now();
    let rollover = false;
    document.querySelectorAll('[data-since]').forEach((el) => { el.innerHTML = clockHtml(now - +el.dataset.since); });
    document.querySelectorAll('[data-since-text]').forEach((el) => { el.textContent = `已过 ${durText(now - +el.dataset.sinceText)}`; });
    document.querySelectorAll('[data-until]').forEach((el) => {
      const left = +el.dataset.until - now;
      if (left <= 0) rollover = true;
      el.innerHTML = clockHtml(left);
    });
    if (rollover) renderResets();
  }

  // ---------- 动态 ----------
  function filtered(ignore) {
    const q = ui.q.trim().toLowerCase();
    return data.feed.items.filter(
      (x) =>
        (ignore === 'cat' || ui.cat === 'all' || x.category === ui.cat) &&
        (ignore === 'vendor' || ui.vendor === 'all' || x.vendor === ui.vendor) &&
        (!ui.important || x.importance >= 4) &&
        (!q || `${x.title} ${x.summary} ${x.originalTitle}`.toLowerCase().includes(q)),
    );
  }

  function renderTabs() {
    const base = filtered('cat');
    const count = (c) => base.filter((x) => x.category === c).length;
    const cats = ['all', 'model', 'feature', 'statement', 'tip'];
    if (count('other')) cats.push('other');
    $('#cat-tabs').innerHTML = cats
      .map((c) => `<button role="tab" data-cat="${c}" aria-selected="${ui.cat === c}">${c === 'all' ? '全部' : CAT[c]}<span class="n">${c === 'all' ? base.length : count(c)}</span></button>`)
      .join('');

    const vbase = filtered('vendor');
    const vc = {};
    for (const x of vbase) vc[x.vendor] = (vc[x.vendor] || 0) + 1;
    const vendors = Object.keys(vc).sort((a, b) => (a === 'Other') - (b === 'Other') || vc[b] - vc[a]);
    if (ui.vendor !== 'all' && !vc[ui.vendor]) vendors.unshift(ui.vendor);
    $('#vendor-chips').innerHTML = [`<button data-vendor="all" aria-pressed="${ui.vendor === 'all'}">全部厂商</button>`]
      .concat(vendors.map((v) => `<button data-vendor="${esc(v)}" aria-pressed="${ui.vendor === v}">${esc(vendorName(v))}<span class="n">${vc[v] || 0}</span></button>`))
      .join('');
  }

  function itemHtml(x) {
    const d = new Date(x.publishedAt);
    const showOrig = x.originalTitle && x.originalTitle !== x.title;
    return `<article class="item${x.importance >= 4 ? ' hot' : ''}">
      <div class="item-meta">
        <span class="cat cat-${esc(x.category)}">${esc(CAT[x.category] || '其他')}</span>
        <span class="vendor-tag">${esc(vendorName(x.vendor))}</span>
        <time datetime="${esc(x.publishedAt)}" title="${esc(d.toLocaleString('zh-CN'))}">${esc(ago(d))}</time>
        ${x.importance >= 4 ? '<span class="flag">重要</span>' : ''}
        ${x.community ? '<span class="flag community">社区</span>' : ''}
      </div>
      <h4><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a></h4>
      ${x.summary ? `<p class="summary">${esc(x.summary)}</p>` : ''}
      <div class="item-src">${showOrig ? `${esc(x.originalTitle)} · ` : ''}${esc(x.sourceName || '')} · <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(domain(x.url))} ↗</a></div>
    </article>`;
  }

  function renderFeed() {
    renderTabs();
    const list = filtered();
    const shown = list.slice(0, ui.limit);
    if (!shown.length) {
      $('#feed-list').innerHTML = '<p class="empty-state">没有符合条件的动态</p>';
      $('#more').hidden = true;
      return;
    }
    const groups = [];
    for (const x of shown) {
      const d = new Date(x.publishedAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, d, items: [] });
      groups[groups.length - 1].items.push(x);
    }
    const now = new Date();
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    $('#feed-list').innerHTML = groups
      .map((g) => {
        const label = sameDay(g.d, now) ? '今天' : sameDay(g.d, yest) ? '昨天' : week[g.d.getDay()];
        return `<h3 class="day-h">${label} · ${esc(fmtDate(g.d, false))}</h3><div class="items">${g.items.map(itemHtml).join('')}</div>`;
      })
      .join('');
    $('#more').hidden = list.length <= ui.limit;
  }

  // ---------- 服务状态 ----------
  function renderStatus() {
    const s = data.status;
    const grid = $('#status-grid');
    if (!s || !s.vendors || !Object.keys(s.vendors).length) { grid.innerHTML = '<p class="empty-state">暂无状态数据</p>'; return; }
    const order = ['Anthropic', 'OpenAI', 'Google'];
    grid.innerHTML = Object.entries(s.vendors)
      .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
      .map(([vendor, v]) => {
        const items = (v.items || []).slice(0, 6);
        const list = items.length
          ? `<ul>${items
              .map((x) => `<li><span class="dot${x.resolved ? ' ok' : ''}" title="${x.resolved ? '已恢复' : '处理中'}"></span>
                <div><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>
                <time>${x.publishedAt ? esc(fmtDate(new Date(x.publishedAt))) : ''}${x.resolved ? ' · 已恢复' : ' · 处理中'}</time></div></li>`)
              .join('')}</ul>`
          : `<p class="status-empty"><span class="dot ok"></span>近期没有相关故障记录${v.page ? `，详情见<a href="${esc(safeUrl(v.page))}" target="_blank" rel="noopener">官方状态页</a>` : ''}</p>`;
        return `<div class="status-card">
          <h3>${esc(v.filtered ? v.name : vendorName(vendor))}${v.page ? `<a href="${esc(safeUrl(v.page))}" target="_blank" rel="noopener">状态页 ↗</a>` : ''}</h3>
          ${list}</div>`;
      })
      .join('');
  }

  // ---------- 页脚 ----------
  function renderMeta() {
    const m = data.meta;
    if (m?.siteName) { $('#site-name').textContent = m.siteName; }
    const upd = m?.updatedAt ? new Date(m.updatedAt) : null;
    $('#updated').textContent = upd ? `${ago(upd)}更新` : '';
    if (upd) $('#updated').title = `数据更新于 ${upd.toLocaleString('zh-CN')}`;
    const srcs = m?.sources || [];
    const bad = srcs.filter((s) => !s.ok).length;
    $('#foot').innerHTML = `
      <p>非官方聚合站，内容以各厂商官方发布为准；中文标题和摘要由 AI 整理，可能有误，请以原文为准。</p>
      <p>每 30 分钟检查一次信息源${upd ? ` · 最近更新 ${esc(upd.toLocaleString('zh-CN'))}` : ''}${m?.usageMonth ? ` · 本月 AI 整理费用约 $${m.usageMonth.estCostUsd}` : ''}</p>
      <details><summary>信息源（${srcs.length} 个${bad ? `，<span style="color:var(--bad)">${bad} 个异常</span>` : '，全部正常'}）</summary>
        <ul class="src-list">${srcs
          .map((s) => `<li class="${s.ok ? '' : 'bad'}">${s.ok ? '●' : '○'} ${esc(s.name)}${s.ok ? '' : ` — ${esc((s.lastError || '').slice(0, 60))}`}</li>`)
          .join('')}</ul></details>`;
  }

  // ---------- 交互与加载 ----------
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
      if (!b) return;
      ui.cat = b.dataset.cat; ui.limit = PAGE; syncUrl(); renderFeed();
    });
    $('#vendor-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-vendor]');
      if (!b) return;
      ui.vendor = ui.vendor === b.dataset.vendor ? 'all' : b.dataset.vendor; ui.limit = PAGE; syncUrl(); renderFeed();
    });
    let timer;
    $('#q').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => { ui.q = e.target.value; ui.limit = PAGE; renderFeed(); }, 150);
    });
    $('#important').addEventListener('change', (e) => { ui.important = e.target.checked; ui.limit = PAGE; syncUrl(); renderFeed(); });
    $('#more').addEventListener('click', () => { ui.limit += PAGE; renderFeed(); });
  }

  async function getJson(name) {
    try {
      const r = await fetch(`data/${name}.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }

  let firstLoad = true;
  async function load() {
    const [feed, resets, status, meta] = await Promise.all(['feed', 'resets', 'status', 'meta'].map(getJson));
    data = { feed: feed || { items: [] }, resets, status, meta };
    renderResets();
    renderFeed();
    renderStatus();
    renderMeta();
    // 内容是异步渲染的，浏览器自带的锚点跳转会落空，这里补一次
    if (firstLoad && location.hash) {
      const el = document.getElementById(location.hash.slice(1));
      if (el) requestAnimationFrame(() => el.scrollIntoView({ behavior: 'instant' }));
    }
    firstLoad = false;
  }

  if (location.hash) history.scrollRestoration = 'manual';
  bind();
  load();
  setInterval(tick, 1000);
  setInterval(load, 10 * 60 * 1000); // 页面开着时每 10 分钟拉一次新数据
})();
