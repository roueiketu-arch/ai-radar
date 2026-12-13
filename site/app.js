// 首页 / 雷达 / 额度 / 状态页的交互。渲染函数在 /shared.js（window.AIR），构建时也用它预渲染首屏。
(() => {
  'use strict';

  const A = window.AIR;
  const { esc, safeUrl, DAY, ts, fmtDate, ago, CAT, CATS, vendorName, vlogo, odoParts, odoHtml } = A;

  // ================= 工具 =================
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const smooth = reduceMotion ? 'auto' : 'smooth';
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  const PAGE = 40;
  const PAGE_KIND = document.body.dataset.page || 'home'; // home / radar / resets / status
  // 搜索快捷键的显示：Mac 是 ⌘K，其他系统是 Ctrl K（页面默认写的是 Ctrl K）
  const MOD_K = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl K';
  $$('kbd.mod-k').forEach((k) => { k.textContent = MOD_K; });

  const ui = { cat: 'all', vendor: 'all', important: false, fresh: false, follows: [], since: 0 };
  let data = { feed: { items: [] }, resets: null, status: null, meta: null, digest: null };
  let items = []; // 动态 + 额度重置事件
  let headlineId = null; // 今日头条，雷达上用橙色光圈标出
  let feed = A.feedState([]); // 当前筛选结果和已渲染进度
  const lastVisit = Number(store.get('lastVisit')) || 0;
  store.set('lastVisit', String(Date.now()));
  ui.since = lastVisit;
  try { ui.follows = JSON.parse(store.get('follows') || '[]').filter((v) => typeof v === 'string'); } catch { ui.follows = []; }
  const rowOpts = () => ({ lastVisit, selfHost: location.hostname });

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

  // 被合并掉的重复条目（mergedIds）也能找到对应的主条目，旧链接 / 周刊里的引用不会失效
  const itemById = (id) => items.find((x) => x.id === id) || items.find((x) => x.mergedIds?.includes(id));

  // ================= 首页 =================
  function renderHeadline() {
    const el = $('#headline');
    if (el) el.innerHTML = A.headlineHtml(itemById(headlineId), { now: Date.now(), launch: document.body.dataset.launch });
  }
  function renderGlance() {
    const el = $('#glance');
    if (el) el.innerHTML = A.glanceHtml({ items, resets: data.resets, status: data.status, now: Date.now() });
  }

  /** 横向滚动的一行（分类、厂商）里，让选中的那个保持可见 */
  function keepVisible(row, el) {
    if (!row || !el || row.scrollWidth <= row.clientWidth) return;
    const left = el.offsetLeft - row.clientWidth / 2 + el.offsetWidth / 2;
    row.scrollTo({ left: Math.max(0, left), behavior: smooth });
  }
  function renderTabs() {
    const seg = $('#cat-tabs');
    if (!seg) return;
    seg.innerHTML = A.tabsHtml(items, ui);
    $('#vendor-chips').innerHTML = A.vendorChipsHtml(items, ui);
    keepVisible(seg, $('[aria-selected="true"]', seg));
    // 手机上的"厂商"按钮：显示当前选中的厂商
    const pick = $('#vendor-pick');
    if (pick) {
      $('b', pick).textContent = ui.vendor === 'all' ? '' : ui.vendor === 'follow' ? '：我的关注' : `：${vendorName(ui.vendor)}`;
      pick.setAttribute('aria-pressed', String(ui.vendor !== 'all'));
    }
    // "新增 N"：上次来访后出的（当前其他筛选条件下），第一次来的访客不显示
    const fb = $('#fresh-btn');
    if (fb) {
      const n = ui.since ? A.filterItems(items, { ...ui, fresh: true }).length : 0;
      $('b', fb).textContent = n;
      fb.hidden = !n && !ui.fresh;
      fb.setAttribute('aria-pressed', String(ui.fresh));
    }
    closeVendorPop();
    fitVendorChips();
  }
  /** 关注 / 取消关注一个厂商（存在本机浏览器里） */
  function toggleFollow(v) {
    ui.follows = ui.follows.includes(v) ? ui.follows.filter((x) => x !== v) : [...ui.follows, v];
    store.set('follows', JSON.stringify(ui.follows));
    if (ui.vendor === 'follow' && !ui.follows.length) ui.vendor = 'all';
    renderFeed();
  }

  // ---------- 厂商筛选：放不下的收进"更多"面板 ----------
  let vendorOverflow = []; // 被收进"更多"的厂商
  /** 一行放得下几个就显示几个，其余隐藏并计入"更多 +N"；选中的厂商始终露在外面 */
  function fitVendorChips() {
    const row = $('#vendor-chips');
    if (!row || !row.offsetParent) return; // 手机上整行是隐藏的，改用"厂商"按钮
    const more = $('.vmore', row);
    const chips = $$('button[data-vendor]', row).filter((c) => c.dataset.vendor !== 'all');
    chips.forEach((c) => c.classList.remove('off'));
    more.hidden = true;
    if (row.scrollWidth > row.clientWidth + 1) {
      more.hidden = false;
      $('.n', more).textContent = `+${chips.length}`; // 先按最宽的文字预留位置
      const follow = $('.vfollow', row);
      const limit = row.clientWidth - more.offsetWidth - 6 - (follow ? follow.offsetWidth + 6 : 0);
      for (const c of chips) if (c.offsetLeft + c.offsetWidth > limit) c.classList.add('off');
      const sel = chips.find((c) => c.getAttribute('aria-pressed') === 'true');
      if (sel?.classList.contains('off')) {
        sel.classList.remove('off');
        const vis = chips.filter((c) => c !== sel && !c.classList.contains('off'));
        while (row.scrollWidth > row.clientWidth + 1 && vis.length) vis.pop().classList.add('off');
      }
    }
    vendorOverflow = chips.filter((c) => c.classList.contains('off')).map((c) => c.dataset.vendor);
    $('.n', more).textContent = `+${vendorOverflow.length}`;
    more.hidden = !vendorOverflow.length;
  }
  let popAnchor = null;
  function openVendorPop(anchor) {
    const pop = $('#vendor-pop');
    if (!pop) return;
    const { vendors, vc, total } = A.vendorList(items, ui);
    const full = anchor.id === 'vendor-pick'; // 手机：列出全部厂商；电脑：只列放不下的那些
    if (!full) fitVendorChips(); // 先按当前宽度重新算一次，免得用到窗口变化前的结果
    const list = full ? ['all', ...vendors.filter((v) => v !== 'follow')] : vendorOverflow;
    if (!list.length) return;
    pop.innerHTML = (full ? A.followToggle(ui) + A.vendorChip('all', total, ui.vendor === 'all') + A.followChip(items, ui) : '') +
      list.filter((v) => !full || v !== 'all').map((v) => A.vendorChip(v, v === 'all' ? total : vc[v] || 0, ui.vendor === v)).join('');
    pop.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    popAnchor = anchor;
    // 面板贴着按钮下方、右边对齐，不超出筛选栏
    const head = pop.offsetParent.getBoundingClientRect(), r = anchor.getBoundingClientRect();
    pop.style.top = `${Math.round(r.bottom - head.top + 6)}px`;
    pop.style.left = `${Math.round(Math.max(0, Math.min(r.right - head.left - pop.offsetWidth, head.width - pop.offsetWidth)))}px`;
  }
  function closeVendorPop() {
    const pop = $('#vendor-pop');
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    popAnchor?.setAttribute('aria-expanded', 'false');
    popAnchor = null;
  }
  let fitRaf = 0;
  addEventListener('resize', () => { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(() => { closeVendorPop(); fitVendorChips(); fitSideSticky(); }); });

  /**
   * 右栏比屏幕高时，固定在顶部会让下面的面板（社区热议、活跃厂商）永远滚不到。
   * 这时改成"跟着页面滚，滚到右栏底部露出来再固定"：top 设成负数，让它的底边贴住屏幕底部。
   */
  function fitSideSticky() {
    const el = $('.side-col');
    if (!el) return;
    if (getComputedStyle(el).position !== 'sticky') { el.style.top = ''; return; }
    el.style.top = `${Math.min(76, innerHeight - el.offsetHeight - 16)}px`;
  }
  if ('ResizeObserver' in window && $('.side-col')) new ResizeObserver(() => fitSideSticky()).observe($('.side-col'));
  fitSideSticky();

  /** 去掉入场动画（首屏已有预渲染内容时，JS 接管不要让它们再闪一次） */
  const noAnim = (els) => els.forEach((el) => { el.style.animation = 'none'; });
  function renderFeed({ instant = false } = {}) {
    const box = $('#feed-list');
    if (!box) return;
    renderTabs();
    feed = A.feedState(A.filterItems(items, ui));
    const plain = ui.cat === 'all' && ui.vendor === 'all' && !ui.important && !ui.fresh; // 没加筛选时才显示"安静"提示
    box.innerHTML = (plain ? A.quietNoteHtml(items, data.meta?.updatedAt, Date.now()) : '') + (feed.list.length ? A.feedChunk(feed, PAGE, rowOpts()) : emptyHtml()) + endNote();
    if (instant) noAnim($$('.row, .row-group, .day-sep', box));
    $$('#vendors [data-vendor]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.vendor === ui.vendor)));
  }
  function appendRows(n) {
    $('#feed-list').insertAdjacentHTML('beforeend', A.feedChunk(feed, n, rowOpts()) + endNote());
  }
  /** 筛选结果为空：列出当前条件，给"清除筛选"按钮 */
  function emptyHtml() {
    const conds = [ui.cat !== 'all' && CAT[ui.cat], ui.vendor === 'follow' ? '我的关注' : ui.vendor !== 'all' && vendorName(ui.vendor), ui.important && '只看重要', ui.fresh && '上次来访后新增'].filter(Boolean);
    return `<div class="rows-empty"><p>近 ${data.feed?.days || 60} 天没有符合条件的动态${conds.length ? `（${conds.map(esc).join(' + ')}）` : ''}</p>${conds.length ? '<button class="btn" type="button" data-clear-filters>清除筛选</button>' : ''}</div>`;
  }
  /** 列表到底时提示：首页只放近 N 天，更早的在按日期归档里 */
  function endNote() {
    const days = data.feed?.days;
    if (!days || feed.rendered < feed.units.length) return '';
    return `<p class="rows-end">以上是近 ${days} 天的动态 · <a href="/news/">更早的按日期浏览 →</a></p>`;
  }

  function toggleOpen(el, force) {
    const open = el.classList.contains('group-head') ? el.parentElement.classList.toggle('open', force) : el.classList.toggle('open', force);
    $('.r-go', el)?.setAttribute('aria-expanded', String(open));
    hidePeek();
  }

  function jumpTo(id) {
    if (!$('#feed-list')) { location.href = `/?focus=${encodeURIComponent(id)}`; return; }
    id = itemById(id)?.id || id;
    if (!A.filterItems(items, ui).some((x) => x.id === id)) { Object.assign(ui, { cat: 'all', vendor: 'all', important: false }); $('#important').checked = false; syncUrl(); }
    renderFeed();
    const k = feed.units.findIndex((u) => (u.item ? u.item.id === id : u.group.some((y) => y.id === id)));
    if (k < 0) return;
    if (k >= feed.rendered) appendRows(k - feed.rendered + 1);
    const el = $(`.row[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    el.closest('.row-group')?.classList.add('open');
    el.classList.add('open', 'flash');
    el.scrollIntoView({ behavior: smooth, block: 'center' });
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
    peekEl.innerHTML = `<div class="hl-meta" style="margin:0">${vlogo(x.vendor)}<b>${esc(vendorName(x.vendor))}</b><span class="r-tag">${esc(CAT[x.category])}</span><span title="${esc(A.fullTime(x.publishedAt))}（北京时间）">${esc(ago(x.publishedAt))}</span></div>
      <h4>${esc(x.title)}</h4>
      ${x.summary ? `<p>${esc(x.summary)}</p>` : ''}
      ${x.originalTitle && x.originalTitle !== x.title ? `<p class="peek-orig">${esc(x.originalTitle)}</p>` : ''}
      <div class="peek-actions">${A.actionsHtml(x, rowOpts())}</div>`;
    peekEl.hidden = false;
    peekFor = row;
    const r = row.getBoundingClientRect();
    const w = peekEl.offsetWidth, h = peekEl.offsetHeight;
    const right = innerWidth - r.right;
    const left = right >= w + 24 ? r.right + 12 : Math.max(12, r.right - w - 12);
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
  function renderSide() {
    const now = Date.now();
    if ($('#digest')) $('#digest').innerHTML = A.digestHtml(data.digest, items, now);
    if ($('#trends')) $('#trends').innerHTML = A.trendsHtml(items, now);
    if ($('#vendors')) $('#vendors').innerHTML = A.vendorsHtml(items, now, ui);
  }

  // ================= 雷达（首页右上 + 雷达页） =================
  function renderRadar() {
    const blips = $('#radar-blips');
    if (!blips) return;
    const r = A.radarHtml(items, { now: Date.now(), headlineId, days: radarDays });
    $('#radar-sectors').innerHTML = r.sectors;
    blips.innerHTML = r.blips;
    const cap = $('#radar-cap');
    if (cap) cap.textContent = r.cap;
    const sw = $('#radar-sweep'); // 光点重新生成后，让扫描线也从头转，保持"扫过才闪"同步
    if (sw) { sw.style.animation = 'none'; void sw.offsetWidth; sw.style.animation = ''; }
    // 雷达页：保留读者自己点开的那条，刷新后不跳回默认那条
    const focus = radarSel && itemById(radarSel) ? radarSel : r.focusId;
    if (focus) showRadarDetail(focus);
  }
  let radarSel = null;
  const RANGES = [1, 3, 7, 30];
  let radarDays = (() => { const d = Number(new URLSearchParams(location.search).get('range')); return RANGES.includes(d) ? d : 7; })();
  // 雷达页的时间范围按钮
  $('#radar-range')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-days]');
    if (!b) return;
    radarDays = Number(b.dataset.days);
    for (const x of $$('#radar-range button')) x.setAttribute('aria-pressed', String(x === b));
    history.replaceState(null, '', radarDays === 7 ? location.pathname : `${location.pathname}?range=${radarDays}`);
    radarSel = null;
    renderRadar();
  });
  if ($('#radar-range')) for (const x of $$('#radar-range button')) x.setAttribute('aria-pressed', String(Number(x.dataset.days) === radarDays));

  // 合并点里有哪几条（新的在前）
  const clusterItems = (b) => { try { return JSON.parse(b.dataset.ids || '[]').map(itemById).filter(Boolean); } catch { return []; } };
  const clusterListHtml = (list) => `<ul class="radar-list">${list.map((x) => `<li><button type="button" data-pick="${esc(x.id)}">${vlogo(x.vendor)}<span><b>${esc(x.title)}</b><small>${esc(vendorName(x.vendor))} · ${esc(CAT[x.category])} · ${esc(ago(x.publishedAt))}</small></span></button></li>`).join('')}</ul>`;
  // 首页：点合并点，在旁边弹出这几条的小列表，点其中一条跳到下面动态列表里
  let radarPop = null;
  function openRadarPop(b, list) {
    if (!radarPop) {
      radarPop = document.createElement('div');
      radarPop.className = 'radar-pop';
      radarPop.setAttribute('role', 'dialog');
      radarPop.setAttribute('aria-label', '重叠的动态');
      document.body.appendChild(radarPop);
      radarPop.addEventListener('click', (e) => { const p = e.target.closest('[data-pick]'); if (p) { closeRadarPop(); jumpTo(p.dataset.pick); } });
    }
    radarPop.innerHTML = `<p>${list.length} 条重叠在一起的动态</p>${clusterListHtml(list)}`;
    radarPop.hidden = false;
    const r = b.getBoundingClientRect(), w = radarPop.offsetWidth, h = radarPop.offsetHeight;
    radarPop.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))}px`;
    radarPop.style.top = `${r.bottom + h + 12 < innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8)}px`;
  }
  function closeRadarPop() { if (radarPop) radarPop.hidden = true; }
  document.addEventListener('click', (e) => { if (radarPop && !radarPop.hidden && !e.target.closest('.radar-pop, .blip.cluster')) closeRadarPop(); });
  addEventListener('scroll', () => closeRadarPop(), { passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRadarPop(); });

  // 雷达滚出屏幕时暂停动画（省电）；鼠标停在雷达上时也暂停（CSS），方便点中光点
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => es.forEach((en) => en.target.classList.toggle('paused', !en.isIntersecting)));
    for (const r of $$('.radar')) io.observe(r);
  }
  function showRadarDetail(id) {
    const el = $('#radar-detail');
    const x = itemById(id);
    if (!el || !x) return;
    el.innerHTML = A.radarDetailHtml(x);
    $$('.blip').forEach((b) => b.classList.toggle('on', b.dataset.id === id || (b.dataset.ids || '').includes(JSON.stringify(id).slice(1, -1))));
  }
  bindTips($('#radar-blips'), '.blip', (el) => {
    if (el.classList.contains('cluster')) {
      const list = clusterItems(el);
      return `<small>${list.length} 条重叠的动态 · 点一下查看</small>${list.slice(0, 4).map((x) => esc(x.title)).join('<br>')}${list.length > 4 ? '<br>…' : ''}`;
    }
    const x = itemById(el.dataset.id);
    return x ? `<small>${esc(vendorName(x.vendor))} · ${esc(CAT[x.category])} · ${esc(ago(x.publishedAt))}</small>${esc(x.title)}` : '';
  });
  $('#radar-detail')?.addEventListener('click', (e) => { const p = e.target.closest('[data-pick]'); if (p) { radarSel = p.dataset.pick; showRadarDetail(radarSel); } });
  // 雷达页：点光点在右侧看详情；首页：点光点跳到下面动态列表里那条并展开
  $('#radar-blips')?.addEventListener('click', (e) => {
    const b = e.target.closest('.blip');
    if (!b) return;
    hideTip();
    if (b.classList.contains('cluster')) {
      const list = clusterItems(b);
      if ($('#radar-detail')) {
        $('#radar-detail').innerHTML = `<p class="sub" style="margin:0 0 8px">${list.length} 条重叠在一起的动态，点一条看详情</p>${clusterListHtml(list)}`;
        $$('.blip').forEach((x) => x.classList.toggle('on', x === b));
      } else openRadarPop(b, list);
      return;
    }
    if ($('#radar-detail')) { radarSel = b.dataset.id; showRadarDetail(radarSel); }
    else jumpTo(b.dataset.id);
  });

  // ================= 额度页 / 状态页（详细卡片，构建时已预渲染，这里用最新数据刷新） =================
  function renderResets() {
    const grid = $('#reset-grid');
    if (grid && (data.resets || !grid.children.length)) grid.innerHTML = A.resetCardsHtml(data.resets, Date.now());
  }
  bindTips($('#reset-grid'), '.strip-dot', (el) => `<small>${esc(el.dataset.tipDate)}</small>${esc(el.dataset.tipNote || '全员重置')}`);
  $('#reset-grid')?.addEventListener('click', (e) => {
    const d = e.target.closest('.strip-dot');
    if (d && d.dataset.url && d.dataset.url !== '#') open(d.dataset.url, '_blank', 'noopener');
  });

  function renderStatus() {
    const grid = $('#status-grid');
    if (grid && (data.status || !grid.children.length)) grid.innerHTML = A.statusCardsHtml(data.status, Date.now());
  }
  bindTips($('#status-grid'), '.bars i', (el) => esc(el.dataset.tip));
  $('#status-grid')?.addEventListener('click', (e) => {
    const b = e.target.closest('.more-btn');
    if (!b) return;
    const ul = b.previousElementSibling;
    ul.hidden = !ul.hidden;
    b.textContent = ul.hidden ? `展开更多（${b.dataset.more}）` : '收起';
    b.setAttribute('aria-expanded', String(!ul.hidden));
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
    const hits = terms.length ? items.filter((x) => match(`${x.title} ${x.summary || ''} ${x.originalTitle || ''} ${x.vendor} ${vendorName(x.vendor)} ${CAT[x.category]}`)) : [];
    const its = (terms.length ? hits.slice(0, 20) : items.filter(A.isMajor).slice(0, 6)).map((x) => ({ kind: 'item', id: x.id, vendor: x.vendor, title: x.title, sub: `${vendorName(x.vendor)} · ${ago(x.publishedAt)}` }));
    palItems = [...its, ...pages.slice(0, terms.length ? 4 : 7)];
    palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
    let i = 0;
    const li = (x) => `<li role="option" data-i="${i}" aria-selected="${i++ === palSel}">${x.kind === 'item' ? vlogo(x.vendor) : '<span class="vlogo" style="--vc:var(--line-2)">↗</span>'}<span class="pt">${esc(x.title)}</span><span class="ps">${esc(x.sub)}</span></li>`;
    const itemsHtml = its.map(li).join('');
    const pagesHtml = palItems.slice(its.length).map(li).join('');
    $('#pal-list').innerHTML = palItems.length
      ? `${its.length ? `<li class="pg">${terms.length ? `动态 · 匹配 ${hits.length} 条${hits.length > its.length ? `，显示最新 ${its.length} 条` : ''}` : '最近重要动态'}</li>` : ''}${itemsHtml}${pagesHtml ? `<li class="pg">页面</li>${pagesHtml}` : ''}`
      : `<li class="pe">近 ${data.feed?.days || 60} 天里没有找到相关内容 · <a href="/news/">按日期浏览更早的</a></li>`;
  }
  function palOpen() {
    const p = $('#palette');
    if (!p) { location.href = '/?search=1'; return; } // 这一页没有搜索面板：去首页打开
    palReturn = document.activeElement;
    for (const el of $$('body > header, body > main, body > footer, body > nav')) el.inert = true; // 背景不可操作，Tab 不会跑到弹窗后面
    p.hidden = false;
    $('#pal-q').value = '';
    palSel = 0;
    palRender();
    setTimeout(() => $('#pal-q').focus(), 0);
  }
  let palReturn = null;
  function palClose() {
    const p = $('#palette');
    if (!p || p.hidden) return;
    p.hidden = true;
    for (const el of $$('[inert]')) el.inert = false;
    palReturn?.focus?.({ preventScroll: true }); // 回到打开搜索的那个按钮
    palReturn = null;
  }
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
      else if (e.key === 'Tab') e.preventDefault(); // 弹窗里只有输入框可聚焦，焦点不离开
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
    if (scroll) el.scrollIntoView({ block: 'center', behavior: smooth });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palOpen(); return; }
    if (e.key === 'Escape' && $('#palette') && !$('#palette').hidden) { e.preventDefault(); palClose(); return; }
    if (e.key === 'Escape' && popAnchor) { const a = popAnchor; closeVendorPop(); a.focus(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches?.('input, textarea, select')) return;
    const visRows = () => $$('#feed-list .row').filter((r) => !r.closest('.row-group:not(.open) .group-body'));
    const rows = visRows();
    const i = sel ? rows.indexOf(sel) : -1;
    if (e.key === '/') { e.preventDefault(); palOpen(); }
    else if (e.key === 'j' && rows.length) { e.preventDefault(); if (i + 1 >= rows.length - 3 && feed.rendered < feed.units.length) appendRows(PAGE); const all = visRows(); select(all[Math.min(i + 1, all.length - 1)]); }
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
    const upd = m?.updatedAt || null;
    const srcs = m?.sources || [];
    const bad = srcs.filter((s) => !s.ok).length;
    foot.innerHTML = `
      <p>非官方聚合站，内容以各厂商官方发布为准；中文标题和摘要由 AI 整理，可能有误，请以原文为准。额度重置记录来自 <a href="https://claude-resets.com" target="_blank" rel="noopener">claude-resets.com</a>，并以 <a href="https://codex-resets.com" target="_blank" rel="noopener">codex-resets.com</a>（Codex）、<a href="https://claudereset.org" target="_blank" rel="noopener">claudereset.org</a>（Claude）、<a href="https://gemini-resets.com" target="_blank" rel="noopener">gemini-resets.com</a>（Gemini） 作备用。</p>
      <p>每 30 分钟检查一次信息源${upd ? ` · 最近更新 ${esc(fmtDate(upd))}（${esc(ago(upd))}）` : ''} · 全站时间均为北京时间（${A.TZ}）</p>
      <p>快捷键：<kbd>${MOD_K}</kbd> / <kbd>/</kbd> 搜索 · <kbd>j</kbd><kbd>k</kbd> 上下 · <kbd>Enter</kbd> 展开 · <kbd>o</kbd> 打开原文 · <kbd>t</kbd> 切换深浅色</p>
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

  // 手机底部导航的"更多"菜单：点别处时收起
  document.addEventListener('click', (e) => {
    for (const d of $$('.tab-more[open]')) if (!d.contains(e.target)) d.open = false;
  });
  // 窄屏上"近 7 天精选"默认折叠：点按钮展开 / 收起（右栏重画时状态保留在 #digest 上）
  for (const panel of $$('#digest, #hot')) {
    panel.addEventListener('click', (e) => {
      if (!e.target.closest('.dg-toggle')) return;
      panel.classList.toggle('open');
      $('.dg-toggle', panel)?.setAttribute('aria-expanded', String(panel.classList.contains('open')));
    });
  }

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
    // 首页额度横带："35 分钟""8 小时""12 天"
    $$('[data-since-fmt="short"]').forEach((el) => {
      const [n, unit] = A.sinceParts(now - +el.dataset.since);
      const html = `${n}<small>${unit}</small>`;
      if (el.innerHTML !== html) el.innerHTML = html;
    });
  }

  // ================= 筛选交互（首页） =================
  function syncUrl() {
    const sp = new URLSearchParams();
    if (ui.cat !== 'all') sp.set('cat', ui.cat);
    if (ui.vendor !== 'all' && ui.vendor !== 'follow') sp.set('v', ui.vendor);
    if (ui.important) sp.set('hot', '1');
    const qs = sp.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
  }
  /**
   * 切换筛选后，如果已经往下滚过了动态区顶部，平滑滚回列表起点——
   * 否则筛选结果变短时，左边会只剩一片空白（右栏还撑着页面高度）。
   * force：从右栏点进来时，无论在哪都滚到列表起点。
   */
  function scrollFeedTop(force = false, instant = false) {
    const list = $('#feed-list'), head = $('.feed-head');
    if (!list || !head) return;
    // 落点：列表第一条正好露在吸顶筛选栏（吸顶位置 + 栏高，含厂商那一行）下方
    const stick = parseFloat(getComputedStyle(head).top) || 0;
    const top = Math.max(0, Math.round(list.getBoundingClientRect().top + scrollY - stick - head.offsetHeight));
    const dist = scrollY - top;
    if (force ? Math.abs(dist) <= 4 : dist <= 4) return;
    // 距离很远时先瞬移到目标附近，只平滑滚最后一小段：一下就到位，不会拖着长尾停在半路
    if (!reduceMotion && Math.abs(dist) > innerHeight) scrollTo({ top: top + Math.sign(dist) * Math.round(innerHeight * 0.35), behavior: 'instant' });
    scrollTo({ top, behavior: instant ? "instant" : smooth });
  }
  function applyFilter(force = false) { syncUrl(); renderFeed(); scrollFeedTop(force); }
  function setCat(c, force) { ui.cat = c; applyFilter(force); }
  function setVendor(v, force) { ui.vendor = v === 'all' || ui.vendor === v ? 'all' : v; applyFilter(force); }

  function bindHome() {
    if (!$('#feed-list')) return;
    const sp = new URLSearchParams(location.search);
    ui.cat = CATS.includes(sp.get('cat')) ? sp.get('cat') : 'all';
    ui.vendor = sp.get('v') || 'all';
    ui.important = sp.get('hot') === '1';
    $('#important').checked = ui.important;
    $('#cat-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-cat]'); if (b) setCat(b.dataset.cat); });
    $('#vendor-chips').addEventListener('click', (e) => {
      const more = e.target.closest('.vmore');
      if (more) { if (popAnchor === more) closeVendorPop(); else openVendorPop(more); return; }
      const fo = e.target.closest('.vfollow');
      if (fo) { toggleFollow(fo.dataset.follow); return; }
      const b = e.target.closest('button[data-vendor]');
      if (b) setVendor(b.dataset.vendor);
    });
    $('#vendor-pick').addEventListener('click', (e) => { const b = e.currentTarget; if (popAnchor === b) closeVendorPop(); else openVendorPop(b); });
    $('#vendor-pop').addEventListener('click', (e) => {
      const fo = e.target.closest('.vfollow');
      if (fo) { closeVendorPop(); toggleFollow(fo.dataset.follow); return; }
      const b = e.target.closest('button[data-vendor]');
      if (!b) return;
      closeVendorPop();
      // 面板里点"全部厂商"或另一个厂商：直接切换（不是"再点一次取消"）
      ui.vendor = b.dataset.vendor;
      applyFilter();
    });
    // 点面板外面关闭
    document.addEventListener('click', (e) => {
      if (popAnchor && !e.target.closest('#vendor-pop, .vmore, #vendor-pick')) closeVendorPop();
    });
    $('#important').addEventListener('change', (e) => { ui.important = e.target.checked; applyFilter(); });
    $('#fresh-btn')?.addEventListener('click', () => { ui.fresh = !ui.fresh; applyFilter(); });
    $('#trends').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) setCat(b.dataset.cat, true); });
    $('#vendors').addEventListener('click', (e) => { const b = e.target.closest('[data-vendor]'); if (b) setVendor(b.dataset.vendor, true); });
    $('#feed-list').addEventListener('click', (e) => {
      if (e.target.closest('[data-clear-filters]')) {
        Object.assign(ui, { cat: 'all', vendor: 'all', important: false, fresh: false });
        $('#important').checked = false;
        applyFilter(true);
        return;
      }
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
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => { if (es[0].isIntersecting && feed.rendered < feed.units.length) appendRows(PAGE); }, { rootMargin: '600px 0px' }).observe($('#sentinel'));
    }
  }

  // ================= 加载 =================
  async function getJson(name) {
    try {
      const r = await fetch(`/data/${name}.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      if (!r.ok) return null;
      const text = await r.text();
      return { text, json: JSON.parse(text) };
    } catch { return null; }
  }

  // 每个页面只取用得到的数据：额度页不需要动态列表，状态页只要状态数据
  const NEEDS = { home: ['feed', 'resets', 'status', 'meta', 'digest', 'hot'], radar: ['feed'], resets: ['resets'], status: ['status'] };
  const needs = NEEDS[PAGE_KIND] || NEEDS.home;
  const rawText = {}; // 上次用过的原始数据，用来判断这次有没有变化
  let pendingData = null; // 首页：自动刷新拿到的新数据，等读者点提示再用

  /** 用一份数据重新渲染整页 */
  /**
   * 用一份数据重新渲染整页。missing：这次没取到的数据文件——首次加载时页面上是预渲染的内容，
   * 依赖这些数据的模块就不重画，保留原样（否则会出现"暂无动态"、雷达清空、七天 0 条）
   */
  function applyData(next, first = false, missing = []) {
    const miss = new Set(first ? missing : []);
    data = next;
    items = A.buildItems(data.feed?.items || [], data.resets, { since: data.feed?.since });
    headlineId = A.pickHeadline(items, Date.now())?.id || null;
    const pre = first && !!$('#feed-list .row'); // 首屏已有预渲染内容
    const feedOk = !miss.has('feed');
    if (feedOk) {
      renderHeadline();
      renderFeed({ instant: pre });
      renderRadar();
    }
    if (feedOk && !miss.has('resets') && !miss.has('status')) renderGlance();
    if (feedOk && !miss.has('digest')) renderSide();
    if (!miss.has('hot') && $('#hot') && data.hot) $('#hot').innerHTML = A.hotPanelHtml(data.hot);
    if (!miss.has('resets')) renderResets();
    if (!miss.has('status')) renderStatus();
    if (!miss.has('meta')) renderMeta();
  }

  function showFreshToast(n) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = `有 ${n} 条新动态 · 点击刷新`;
    t.dataset.mode = 'fresh';
    t.hidden = false; // 一直显示到读者点击，不会自己消失错过
  }
  /** 部分数据没取到：提示正在显示上次同步的内容，点一下重试 */
  function showFailToast() {
    const t = $('#toast');
    if (!t || (!t.hidden && t.dataset.mode === 'fresh')) return;
    t.textContent = '数据更新暂时失败，当前显示上次同步的内容 · 点击重试';
    t.dataset.mode = 'retry';
    t.hidden = false;
  }

  let firstLoad = true;
  async function load(auto = false) {
    const got = Object.fromEntries(await Promise.all(needs.map(async (n) => [n, await getJson(n)])));
    if (needs.every((n) => !got[n])) return; // 网络问题：保留页面上已有（预渲染）的内容
    const changed = needs.filter((n) => got[n] && got[n].text !== rawText[n]);
    if (auto && !changed.length) return; // 没有变化，什么都不动
    const hadFeed = !!rawText.feed; // 之前拿到过动态数据没有（首次加载失败过的话没有）
    const next = { ...data };
    for (const n of needs) if (got[n]) { next[n] = got[n].json; rawText[n] = got[n].text; }

    if (auto && PAGE_KIND === 'home' && hadFeed) {
      // 首页自动刷新：不在读者眼皮底下重排列表（会丢掉已展开 / 已往下加载的内容、滚动位置乱跳）。
      // 只更新横带、页脚这类不影响阅读位置的数字；有新动态就提示，点了再刷新
      const known = new Set(items.map((x) => x.id));
      const fresh = A.buildItems(next.feed?.items || [], next.resets, { since: next.feed?.since }).filter((x) => !known.has(x.id)).length;
      pendingData = next;
      Object.assign(data, { status: next.status, meta: next.meta, resets: next.resets });
      renderGlance();
      renderMeta();
      if (fresh) showFreshToast(fresh);
      return;
    }

    const failed = needs.filter((n) => !got[n]);
    applyData(next, firstLoad, failed);
    if (failed.length) showFailToast();
    if (firstLoad) {
      const sp = new URLSearchParams(location.search);
      if (sp.get('focus')) jumpTo(sp.get('focus'));
      else if (PAGE_KIND === 'home' && (sp.get('cat') || sp.get('v') || sp.get('hot'))) setTimeout(() => scrollFeedTop(true, true), 0); // 直接定位，不要动画
      else if (location.hash) { const el = document.getElementById(location.hash.slice(1)); if (el) requestAnimationFrame(() => el.scrollIntoView({ behavior: 'instant' })); }
      if (sp.get('search')) palOpen();
    }
    firstLoad = false;
  }
  $('#toast')?.addEventListener('click', () => {
    const t = $('#toast');
    t.hidden = true;
    if (t.dataset.mode === 'retry') { load(); return; } // 读者自己点的重试：直接用新数据刷新
    if (pendingData) { applyData(pendingData); pendingData = null; }
    scrollFeedTop(true);
  });

  if (location.hash) history.scrollRestoration = 'manual';
  bindHome();
  load();
  setInterval(tick, 1000);
  // 每 10 分钟检查一次新数据；标签页在后台时不检查，切回来再补一次
  let missed = false;
  setInterval(() => { if (document.hidden) missed = true; else load(true); }, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && missed) { missed = false; load(true); } });
})();
