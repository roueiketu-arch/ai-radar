// 首页 / 雷达 / 额度 / 状态页共用的渲染函数。
//   浏览器：页面先加载 /shared.js（挂到 window.AIR），app.js 用它渲染和刷新；
//   构建时：scripts/build.mjs 在 Node 里 import 同一个文件，把首屏 HTML 直接预渲染进页面。
// 两边用同一份代码，输出的 HTML 一致，页面打开时不会"先空白、再被 JS 撑开"而跳动。
// 时间一律按北京时间（UTC+8）。中国不实行夏令时，直接加 8 小时偏移即可，不依赖访客电脑的时区。
(function (root) {
  'use strict';

  // ================= 基础 =================
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const linkOf = (u) => (/^https?:\/\//i.test(u || '') || /^\/[^/]/.test(u || '') ? u : '#'); // 允许站内相对路径
  const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const hash01 = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return ((h >>> 0) % 10000) / 10000; };
  const pad = (n) => String(n).padStart(2, '0');
  const DAY = 86400000;

  // ================= 北京时间 =================
  const BJ = 8 * 3600000;
  const TZ = 'UTC+8';
  const ts = (t) => new Date(t).getTime();
  /** 北京时间的年月日时分、星期 */
  function bj(t) {
    const d = new Date(ts(t) + BJ);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), w: d.getUTCDay() };
  }
  /** 北京时间当天 0 点的时间戳 */
  const dayStart = (t) => { const x = ts(t) + BJ; return x - (((x % DAY) + DAY) % DAY) - BJ; };
  const sameDay = (a, b) => dayStart(a) === dayStart(b);
  const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function fmtDate(t, withTime = true, now = Date.now()) {
    const p = bj(t);
    const y = p.y !== bj(now).y ? `${p.y}年` : '';
    const tm = withTime ? ` ${pad(p.h)}:${pad(p.mi)}` : '';
    if (withTime && sameDay(t, now)) return `今天${tm}`;
    if (withTime && sameDay(t, now - DAY)) return `昨天${tm}`;
    return `${y}${p.mo}月${p.d}日${tm}`;
  }
  const fullTime = (t) => { const p = bj(t); return `${p.y}年${p.mo}月${p.d}日 ${pad(p.h)}:${pad(p.mi)}`; };
  function ago(t, now = Date.now()) {
    const s = (now - ts(t)) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
    return fmtDate(t, false, now);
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

  // ================= 分类 / 厂商 =================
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
  // 厂商图标来自 Simple Icons（CC0），放在 /icons/；OpenAI、xAI、智谱不在图标库里，用首字母徽章
  const ICONS = { Anthropic: '/icons/anthropic.svg', Google: '/icons/google.svg', DeepSeek: '/icons/deepseek.svg', Qwen: '/icons/qwen.svg', Mistral: '/icons/mistral.svg', Moonshot: '/icons/moonshot.svg', MiniMax: '/icons/minimax.svg', Meta: '/icons/meta.svg', GitHub: '/icons/github.svg' };
  const vendorName = (v) => VENDOR[v] || v;
  const vcolor = (v) => VCOLOR[v] || VCOLOR.Other;
  const vlogo = (v, cls = '') =>
    ICONS[v]
      ? `<span class="vlogo img ${cls}" style="--vc:${vcolor(v)};--icon:url(${ICONS[v]})" aria-hidden="true"><i></i></span>`
      : `<span class="vlogo ${cls}" style="--vc:${vcolor(v)}" aria-hidden="true">${esc(INITIAL[v] || String(v).slice(0, 1))}</span>`;
  const pname = (p) => p.name.replace(/\s*额度$/, '');
  /**
   * 每条动态的固定地址码（12 位十六进制），由动态编号算出，浏览器和构建脚本结果一致、以后不会变。
   * 用两个不同的 FNV-1a 散列拼起来，几千条内基本不会撞（构建时还会再检查一遍）
   */
  function itemSlug(id) {
    let a = 0x811c9dc5, b = 0x5bd1e995;
    for (const c of String(id)) {
      const k = c.codePointAt(0);
      a = Math.imul(a ^ k, 16777619);
      b = Math.imul(b ^ k, 2246822519);
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0').slice(0, 4);
  }
  /** 某条动态的站内详情页地址（额度重置记录没有详情页，指向它的重置记录页） */
  const itemPath = (x) => (x.synthetic ? '' : `/item/${itemSlug(x.id)}/`);

  // ================= 额度重置：适用范围和生效方式 =================
  // 只有明确覆盖全体用户时才写"全员"；没写范围的显示"范围未注明"，不再默认当成全员。
  // 计时和其他追踪站（claude-resets.com、claudereset.org 等）一致："距上次重置"按最近一次重置算，不论范围和类型，
  // 旁边标出范围、是否需要自己领取；最近一次不是全员自动的，另起一行写"上次全员自动重置"。
  // 只调整额度上限、计数器没清零的公告不算重置（采集时就排除了）。
  const ALL_SCOPE = /^(all|everyone|all users|all plans|全员)/i;
  const ALL_NOTE = /\b(everyone|everybody|all users|for all users|all plans|all paid plans)\b/i;
  const PLAN_NOTE = /\b(business|enterprise|edu|team|teams|pro|plus|max|ultra)\b/i;
  /**
   * 一条重置记录的性质：
   *   scopeKind  all（明确全员）/ limited（指定套餐或人群）/ unknown（没写范围）
   *   banked     需要领取（存入账户的重置次数），不是自动到账
   *   allAuto    是否"全员自动"的重置：不限套餐、不需要领取（没写范围的也算）
   */
  function resetInfo(e) {
    const scope = String(e.scope || '').trim();
    const note = String(e.note || '');
    const banked = e.type === 'banked' || !!e.usableUntil || /\bbanked\b/i.test(note);
    let scopeKind = 'unknown', scopeLabel = '范围未注明';
    if (ALL_SCOPE.test(scope)) { scopeKind = 'all'; scopeLabel = '全员'; }
    else if (scope) { scopeKind = 'limited'; scopeLabel = scope; }
    else if (ALL_NOTE.test(note)) { scopeKind = 'all'; scopeLabel = '全员'; }
    else if (PLAN_NOTE.test(note)) { scopeKind = 'limited'; scopeLabel = '指定套餐（见原话）'; }
    return { scopeKind, scopeLabel, banked, allAuto: scopeKind !== 'limited' && !banked };
  }
  /** 一条重置记录的标题，比如"Codex 全员额度重置""Claude 发放可领取的重置次数（Pro, Max）" */
  function resetTitle(name, e) {
    const r = resetInfo(e);
    if (r.banked) return `${name} 发放可领取的重置次数${r.scopeKind === 'limited' ? `（${r.scopeLabel}）` : ''}`;
    if (r.scopeKind === 'all') return `${name} 全员额度重置`;
    if (r.scopeKind === 'limited') return `${name} 额度重置（${r.scopeLabel}）`;
    return `${name} 额度重置`;
  }
  /** 范围 / 方式的小标签（列表、记录表里用） */
  function resetBadges(e) {
    const r = resetInfo(e);
    return `<span class="rs-tag${r.scopeKind === 'all' ? ' all' : r.scopeKind === 'limited' ? ' lim' : ''}">${esc(r.scopeLabel)}</span>${r.banked ? `<span class="rs-tag bank" title="存入账户的重置次数，需要在产品里自己使用${e.usableUntil ? `，${untilText(e)}` : ''}">需领取</span>` : ''}`;
  }
  /** 某产品的全部重置记录（新的在前）：计时、平均间隔都按它算 */
  const productResets = (r, productId) =>
    (r?.events || []).filter((e) => e.product === productId).sort((a, b) => b.at.localeCompare(a.at));
  /** 最近一次"全员自动"的重置（不限套餐、不需领取） */
  const lastAllAuto = (events) => events.find((e) => resetInfo(e).allAuto) || null;
  /** 横带里放在日期后面的短标签：只标"仅限定套餐""需领取"，全员的不标 */
  function resetShortTags(e) {
    const r = resetInfo(e);
    return [r.scopeKind === 'limited' && '仅限定套餐', r.banked && '需领取'].filter(Boolean).join(' · ');
  }
  /** "上次全员自动重置：9 月 1 日（102 天前）"——最近一次不是全员自动时才需要这一行 */
  function allAutoLine(events, now) {
    const last = events[0];
    if (!last || resetInfo(last).allAuto) return '';
    const a = lastAllAuto(events);
    const label = a && resetInfo(a).scopeKind === 'unknown' ? '上次自动重置（范围未注明）' : '上次全员自动重置';
    return a ? `${label}：${fmtDate(a.at, false, now)}（${Math.floor((now - ts(a.at)) / DAY)} 天前）` : '暂无全员自动重置的记录';
  }
  /** 需领取的重置次数：截止时间之前写"X 前可用"，过了写"已于 X 过期" */
  const untilText = (e, now = Date.now()) =>
    !e.usableUntil ? '' : ts(e.usableUntil) > now ? `${fmtDate(e.usableUntil, false, now)}前可用` : `已于 ${fmtDate(e.usableUntil, false, now)} 过期`;

  // ================= 数据整理 =================
  /**
   * 动态 + 额度重置事件（重置作为"额度与价格"类动态显示，标记 synthetic，不参与头条 / 七天统计）
   * since：只并入这个时间之后的重置，和动态的时间窗口保持一致（首页只加载近一段时间的动态）
   */
  function buildItems(feedItems, resets, { since } = {}) {
    const from = since ? ts(since) : -Infinity;
    const base = (feedItems || []).map((x) => ({ ...x, category: catOf(x.category) }));
    const extra = [];
    if (resets) {
      const prod = Object.fromEntries((resets.products || []).map((p) => [p.id, p]));
      for (const e of resets.events || []) {
        const p = prod[e.product];
        if (!p || ts(e.at) < from) continue;
        extra.push({
          id: `reset:${e.trackerId || e.at}`,
          vendor: p.vendor,
          category: 'quota',
          title: resetTitle(pname(p), e),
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
    return base.concat(extra).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  }
  // "近 7 天"全站统一口径：北京时间今天在内的 7 个自然日，不含额度重置记录
  const weekStart = (now) => dayStart(now) - 6 * DAY;
  const weekItems = (items, now) => { const s = weekStart(now); return items.filter((x) => !x.synthetic && ts(x.publishedAt) >= s); };
  // 重要 = 5 分，或 4 分且是模型发布 / 额度与价格（读者最关心的两类）；AI 给 4 分偏多，全标重要就没有层次了
  const isMajor = (x) => !x.synthetic && (x.importance >= 5 || (x.importance >= 4 && (x.category === 'model' || x.category === 'quota')));
  // "只看重要"筛选：重要动态 + 额度重置
  const isImportant = (x) => isMajor(x) || !!x.synthetic;
  const tierOf = (x) => (isMajor(x) ? 't-major' : x.importance <= 2 ? 't-minor' : '');
  /** 今日头条：近 36 小时里最重要的一条 */
  function pickHeadline(items, now) {
    const pool = items.filter((x) => x.category !== 'status' && !x.synthetic);
    const recent = pool.filter((x) => now - ts(x.publishedAt) <= 36 * 3600 * 1000);
    return [...(recent.length ? recent : pool)].sort((a, b) => b.importance - a.importance || b.publishedAt.localeCompare(a.publishedAt))[0] || null;
  }

  // ================= 首页：头条 =================
  function headlineHtml(pick, { now, launch }) {
    if (!pick) return '<p class="sub">暂无动态</p>';
    const n = bj(now);
    const wk = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][n.w];
    const L = Date.parse(launch || '');
    const dayN = Number.isFinite(L) ? Math.round((dayStart(now) - dayStart(L)) / DAY) + 1 : 0;
    const url = esc(safeUrl(pick.url));
    return `<div class="hl-top"><i class="dot-live"></i><span>LOG · ${n.y}.${pad(n.mo)}.${pad(n.d)} ${wk}</span><span class="tz" title="全站时间均为北京时间">${TZ}</span>${dayN > 0 ? `<span>上线第 ${dayN} 天</span>` : ''}</div>
      <div class="hl-meta">${vlogo(pick.vendor)}<b>${esc(vendorName(pick.vendor))}</b><span class="r-tag" style="--card-c:var(--c-${pick.category})">${esc(CAT[pick.category])}</span><span>${esc(ago(pick.publishedAt, now))}</span>${isMajor(pick) ? '<span class="badge hot">重要</span>' : ''}</div>
      <h1 class="hl-title ${pick.title.length > 30 ? 'xl-long' : pick.title.length > 20 ? 'long' : ''}"><a href="${url}" target="_blank" rel="noopener">${esc(pick.title)}</a></h1>
      ${pick.summary ? `<p class="hl-sum">${esc(pick.summary)}</p>` : ''}
      <div class="hl-actions"><a class="btn" href="${url}" target="_blank" rel="noopener">阅读原文 ↗</a><button class="ghost-btn" type="button" data-jump="${esc(pick.id)}">在动态里展开</button></div>`;
  }

  // ================= 首页：一眼看全的横带 =================
  function smooth(pts) {
    if (pts.length < 2) return '';
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[Math.max(0, i - 1)], [x1, y1] = pts[i], [x2, y2] = pts[i + 1], [x3, y3] = pts[Math.min(pts.length - 1, i + 2)];
      d += ` C${(x1 + (x2 - x0) / 6).toFixed(2)},${(y1 + (y2 - y0) / 6).toFixed(2)} ${(x2 - (x3 - x1) / 6).toFixed(2)},${(y2 - (y3 - y1) / 6).toFixed(2)} ${x2.toFixed(2)},${y2.toFixed(2)}`;
    }
    return d;
  }
  /** 近 7 天（含今天）每天的资讯数（北京时间自然日，不含额度重置记录），画成迷你波形，和旁边的"七天动态"数字同一口径 */
  function sparkHtml(items, now) {
    const N = 7;
    const today = dayStart(now);
    const counts = Array.from({ length: N }, (_, i) => {
      const s = today - (N - 1 - i) * DAY;
      return items.filter((x) => { const t = ts(x.publishedAt); return !x.synthetic && t >= s && t < s + DAY; }).length;
    });
    const max = Math.max(...counts, 1);
    const pts = counts.map((c, i) => [(i / (N - 1)) * 100, 92 - (c / max) * 80]);
    const line = smooth(pts);
    const last = pts[N - 1];
    const first = bj(today - (N - 1) * DAY);
    return `<div class="spark" title="近 7 天每天：${counts.join(' / ')}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--scan)" stop-opacity=".35"/><stop offset="1" stop-color="var(--scan)" stop-opacity="0"/></linearGradient></defs>
        <path class="area" d="${line} L100,100 L0,100 Z"/><path class="line" d="${line}"/>
      </svg>
      <i class="peak" style="left:${last[0]}%;top:${last[1].toFixed(2)}%"></i>
    </div><div class="spark-axis"><span>${first.mo}/${first.d}</span><span>今日 ${counts[N - 1]} 条</span></div>`;
  }
  const STATUS_LABEL = { Anthropic: 'Claude', OpenAI: 'OpenAI', Google: 'Gemini' };
  // ---------- 服务状态：首页横带和状态页共用同一套判断 ----------
  // 进行中 = 还没标"已恢复"、且是近 7 天内开始的故障（更早的多半是官方没更新状态）；
  // 某家的数据超过 3 小时没同步成功，就显示"数据暂不可用"，不显示绿色的"运行正常"
  const STATUS_STALE = 3 * 3600 * 1000;
  function vendorStatus(v, now) {
    const its = (v?.items || []).filter((x) => x.publishedAt);
    const active = its.filter((x) => !x.resolved && now - ts(x.publishedAt) < 7 * DAY);
    const stale = !!v?.fetchedAt && now - ts(v.fetchedAt) > STATUS_STALE;
    const level = stale ? 'stale' : active.length ? 'down' : its.some((x) => now - ts(x.publishedAt) < DAY) ? 'warn' : 'ok';
    const label = { stale: '数据暂不可用', down: `${active.length} 个故障处理中`, warn: '24 小时内有波动', ok: '运行正常' }[level];
    const short = { stale: '数据暂不可用', down: '故障中', warn: '24 小时内有波动', ok: '运行正常' }[level];
    return { its, active, level, label, short, fetchedAt: v?.fetchedAt || null };
  }
  /** 距今多久："35 分钟""8 小时""12 天"（当天的不显示"0 天"） */
  function sinceParts(ms) {
    if (ms < 3600 * 1000) return [Math.max(1, Math.floor(ms / 60000)), '分钟'];
    if (ms < DAY) return [Math.floor(ms / 3600000), '小时'];
    return [Math.floor(ms / DAY), '天'];
  }
  function glanceHtml({ items, resets, status, now }) {
    const r = resets;
    const cells = (r?.products || []).map((p) => {
      const ev = productResets(r, p.id); // 全部重置记录，和其他追踪站同一口径
      const last = ev[0];
      const waited = last ? now - ts(last.at) : 0;
      const gaps = ev.slice(0, -1).map((e, i) => ts(e.at) - ts(ev[i + 1].at));
      const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
      const weeks = Array.from({ length: 12 }, (_, k) => {
        const end = now - (11 - k) * 7 * DAY;
        return ev.filter((e) => { const t = ts(e.at); return t < end && t >= end - 7 * DAY; }).length;
      });
      const lp = last ? bj(last.at) : null;
      return `<a class="g-cell" href="/reset/${esc(p.id)}/" style="--card-c:${vcolor(p.vendor)}" title="近 12 周每周重置次数：${weeks.join(' / ')}">
        <span class="g-name">${vlogo(p.vendor)}${esc(pname(p))}${avg && waited > avg ? '<small class="g-overavg" style="color:var(--accent)">· 超平均</small>' : ''}</span>
        <span class="g-num"${last ? ` data-since="${ts(last.at)}" data-since-fmt="short"` : ''}>${last ? `${sinceParts(waited)[0]}<small>${sinceParts(waited)[1]}</small>` : '—<small>天</small>'}</span>
        <span class="g-bars" aria-hidden="true">${weeks.map((c) => `<i class="${c ? 'on' : ''}" style="height:${c ? 8 + Math.min(c, 3) * 7 : 3}px"></i>`).join('')}</span>
        <span class="g-meta"${last && allAutoLine(ev, now) ? ` title="${esc(allAutoLine(ev, now))}"` : ''}>${last ? `上次 ${lp.mo}/${lp.d}${resetShortTags(last) ? `<span class="g-tag"> · ${resetShortTags(last)}</span>` : ''}<span class="g-more">${avg ? ` · 平均 ${Math.round(avg / DAY)} 天一次` : ''} · 共 ${ev.length} 次</span>` : '暂无记录'}</span>
      </a>`;
    });
    const sv = status?.vendors || {};
    const rows = ['Anthropic', 'OpenAI', 'Google'].filter((v) => sv[v]).map((v) => {
      const s = vendorStatus(sv[v], now);
      const cls = { down: 'down', warn: 'warn', stale: 'stale', ok: '' }[s.level];
      const dot = { down: 'bad', warn: 'warn', stale: 'stale', ok: '' }[s.level];
      return `<li class="${cls}"><span class="dot ${dot}"></span><span>${esc(STATUS_LABEL[v] || v)}</span><span>${s.short}</span></li>`;
    });
    const n7 = weekItems(items, now).length;
    const inc7 = Object.values(sv).reduce((n, v) => n + (v.items || []).filter((x) => x.publishedAt && ts(x.publishedAt) >= weekStart(now)).length, 0);
    return `
      <div class="g-block g-resets-wrap">
        <div class="g-label"><b>额度重置</b><small title="按最近一次重置算，不论范围；只给指定套餐、或需要自己领取的会在日期后面标出">距上次重置</small><a href="/reset/">全部记录 →</a></div>
        <div class="g-resets">${cells.join('') || '<span class="sub">暂无数据</span>'}</div>
      </div>
      <div class="g-block g-status">
        <div class="g-label"><b>服务状态</b><small>近 24 小时</small><a href="/status/">详情 →</a></div>
        <ul>${rows.join('') || '<li><span></span><span class="sub">暂无数据</span><span></span></li>'}</ul>
        <p class="g-foot">近 7 天三家共 ${inc7} 起故障记录</p>
      </div>
      <a class="g-block g-signal" href="/radar/">
        <div class="g-label"><b>七天动态</b><small>资讯，不含额度重置</small></div>
        <div class="g-num">${n7}<small>条</small></div>
        <div class="spark-wrap">${sparkHtml(items, now)}</div>
      </a>`;
  }

  // ================= 雷达 =================
  const RADAR_MAX = 200;
  const CLUSTER_GAP = 3.4; // 两个光点中心距离小于雷达宽度的 3.4% 就会互相挡住，合成一个带数字的点
  /** 某个时间范围内的动态（不含额度重置）：24 小时按滚动时间，其余按北京时间自然日（含今天） */
  function radarItems(items, now, days = 7) {
    if (days === 7) return weekItems(items, now);
    if (days <= 1) return items.filter((x) => !x.synthetic && now - ts(x.publishedAt) <= DAY);
    const s = dayStart(now) - (days - 1) * DAY;
    return items.filter((x) => !x.synthetic && ts(x.publishedAt) >= s);
  }
  const rangeLabel = (days) => (days <= 1 ? '最近 24 小时' : `最近 ${days} 天`);
  /**
   * 每条动态一个光点：按厂商分区，越靠近中心越新，越大越重要。
   * 靠得太近会互相挡住、点不中的，合成一个带数字的点（重要的、头条优先当"代表"）
   */
  function radarHtml(items, { now, headlineId, days = 7 }) {
    const WIN = days <= 1 ? DAY : days * DAY;
    const pool = radarItems(items, now, days);
    const shown = pool.slice(0, RADAR_MAX);
    const cnt = {};
    for (const x of shown) cnt[x.vendor] = (cnt[x.vendor] || 0) + 1;
    const vendors = Object.keys(cnt).sort((p, q) => cnt[q] - cnt[p] || p.localeCompare(q));
    const span = 360 / Math.max(vendors.length, 1);
    const pos = (deg, r) => [50 + 50 * r * Math.sin((deg * Math.PI) / 180), 50 - 50 * r * Math.cos((deg * Math.PI) / 180)];
    const sectors = vendors
      .map((v, i) => { const [x, y] = pos((i + 0.5) * span, 0.86); return `<span style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%">${esc(vendorName(v)).toUpperCase()}</span>`; })
      .join('');
    const pts = shown.map((x) => {
      const i = vendors.indexOf(x.vendor);
      const deg = i * span + span * (0.12 + 0.76 * hash01(x.id));
      const r = 0.12 + 0.68 * Math.sqrt(Math.min(1, Math.max(0, now - ts(x.publishedAt)) / WIN));
      const [left, top] = pos(deg, r);
      return { x, deg, left, top };
    });
    // 合并：重要的、头条先占位，后面离得太近的并进去
    const rank = (p) => (p.x.id === headlineId ? 2 : 0) + (isMajor(p.x) ? 1 : 0);
    const clusters = [];
    for (const p of [...pts].sort((m, n) => rank(n) - rank(m) || n.x.publishedAt.localeCompare(m.x.publishedAt))) {
      const c = clusters.find((k) => Math.hypot(k.left - p.left, k.top - p.top) < CLUSTER_GAP);
      if (c) c.members.push(p.x);
      else clusters.push({ left: p.left, top: p.top, deg: p.deg, members: [p.x] });
    }
    const style = (c, x) => `left:${c.left.toFixed(2)}%;top:${c.top.toFixed(2)}%;--b:var(--c-${esc(x.category)});--d:${((c.deg / 360) * 6).toFixed(2)}s`;
    const blips = clusters
      .map((c) => {
        const lead = c.members[0];
        const hl = c.members.some((x) => x.id === headlineId) ? ' hl' : '';
        if (c.members.length === 1) {
          return `<button class="blip${isMajor(lead) ? ' big' : ''}${hl}" type="button" data-id="${esc(lead.id)}" style="${style(c, lead)}" aria-label="${esc(lead.title)}"></button>`;
        }
        const ids = [...c.members].sort((m, n) => n.publishedAt.localeCompare(m.publishedAt)).map((x) => x.id);
        return `<button class="blip cluster${c.members.some(isMajor) ? ' big' : ''}${hl}" type="button" data-id="${esc(lead.id)}" data-ids="${esc(JSON.stringify(ids))}" style="${style(c, lead)}" aria-label="${c.members.length} 条重叠的动态：${esc(c.members.map((x) => x.title).join('；').slice(0, 200))}"><span>${c.members.length}</span></button>`;
      })
      .join('');
    const merged = clusters.filter((c) => c.members.length > 1).length;
    const cap = pool.length
      ? `${rangeLabel(days)} ${pool.length} 条动态${pool.length > shown.length ? `（显示最新 ${shown.length} 条）` : ''} · 点光点查看${merged ? ' · 带数字的是重叠在一起的几条' : ''}${headlineId && shown.some((x) => x.id === headlineId) ? ' · 橙色光圈是今日头条' : ''}`
      : `${rangeLabel(days)}暂无动态`;
    return { sectors, blips, cap, focusId: (shown.find(isMajor) || shown[0])?.id || null };
  }
  /** 雷达页右侧的详情卡 */
  function radarDetailHtml(x, now = Date.now()) {
    if (!x) return '';
    return `<div class="hl-meta" style="margin-top:0">${vlogo(x.vendor)}<b>${esc(vendorName(x.vendor))}</b><span class="r-tag" style="--card-c:var(--c-${x.category})">${esc(CAT[x.category])}</span><span title="${esc(fullTime(x.publishedAt))}（北京时间）">${esc(ago(x.publishedAt, now))}</span></div>
      <h3 class="r-title" style="margin-top:10px">${esc(x.title)}</h3>
      ${x.summary ? `<p class="dg-why" style="margin-top:6px;font-size:13.5px">${esc(x.summary)}</p>` : ''}
      <div class="hl-actions"><a class="btn" href="${esc(linkOf(x.url))}" target="_blank" rel="noopener">阅读原文 ↗</a><a class="ghost-btn" href="/?focus=${encodeURIComponent(x.id)}">在首页查看</a></div>`;
  }

  // ================= 筛选 =================
  /**
   * ui.vendor：all / 某个厂商 / follow（我关注的厂商，ui.follows）
   * ui.fresh：只看上次来访（ui.since）之后的
   */
  function filterItems(items, ui, ignore) {
    const follows = ui.follows || [];
    return items.filter((x) =>
      (ignore === 'cat' || ui.cat === 'all' || x.category === ui.cat) &&
      (ignore === 'vendor' || ui.vendor === 'all' || (ui.vendor === 'follow' ? follows.includes(x.vendor) : x.vendor === ui.vendor)) &&
      (!ui.important || isImportant(x)) &&
      (ignore === 'fresh' || !ui.fresh || ts(x.publishedAt) > (ui.since || 0)));
  }
  function tabsHtml(items, ui) {
    const base = filterItems(items, ui, 'cat');
    const cnt = {};
    for (const x of base) cnt[x.category] = (cnt[x.category] || 0) + 1;
    return ['all', ...CATS]
      .map((c) => `<button role="tab" type="button" data-cat="${c}" aria-selected="${ui.cat === c}">${c === 'all' ? '全部' : CAT[c]}<span class="n">${c === 'all' ? base.length : cnt[c] || 0}</span></button>`)
      .join('');
  }
  /** 当前筛选条件下各厂商的条数（不考虑厂商筛选本身），按条数排序，"其他"放最后 */
  function vendorList(items, ui) {
    const base = filterItems(items, ui, 'vendor');
    const vc = {};
    for (const x of base) vc[x.vendor] = (vc[x.vendor] || 0) + 1;
    const vendors = Object.keys(vc).sort((a, b) => (a === 'Other') - (b === 'Other') || vc[b] - vc[a] || a.localeCompare(b));
    if (ui.vendor !== 'all' && !vc[ui.vendor]) vendors.unshift(ui.vendor);
    return { vendors, vc, total: base.length };
  }
  const vendorChip = (v, n, pressed) =>
    v === 'all'
      ? `<button type="button" data-vendor="all" aria-pressed="${pressed}">全部厂商<span class="n">${n}</span></button>`
      : `<button type="button" data-vendor="${esc(v)}" aria-pressed="${pressed}" style="--vc:${vcolor(v)}">${vlogo(v)}${esc(vendorName(v))}<span class="n">${n}</span></button>`;
  /**
   * 厂商快捷筛选：一行小标签（图标 + 名字 + 条数）。放不下的由页面脚本收进行末的"更多"按钮，
   * 点开是列出其余厂商的面板——不靠横向滚动（电脑上鼠标滚轮滚不动横向，会看不到后面的厂商）
   */
  function vendorChipsHtml(items, ui) {
    const { vendors, vc, total } = vendorList(items, ui);
    return vendorChip('all', total, ui.vendor === 'all') +
      followChip(items, ui) +
      vendors.filter((v) => v !== 'follow').map((v) => vendorChip(v, vc[v] || 0, ui.vendor === v)).join('') +
      '<button type="button" class="vmore" aria-haspopup="true" aria-expanded="false" hidden>更多<span class="n"></span><i class="caret" aria-hidden="true"></i></button>' +
      followToggle(ui);
  }
  /** "★ 我的关注"：只看关注的厂商（关注了至少一家才出现） */
  function followChip(items, ui) {
    const follows = ui.follows || [];
    if (!follows.length) return '';
    const n = filterItems(items, ui, 'vendor').filter((x) => follows.includes(x.vendor)).length;
    return `<button type="button" data-vendor="follow" aria-pressed="${ui.vendor === 'follow'}" style="--vc:var(--accent)" title="${esc(follows.map(vendorName).join('、'))}">★ 我的关注<span class="n">${n}</span></button>`;
  }
  /** 选中某个厂商时出现的"关注 / 已关注"开关 */
  function followToggle(ui) {
    if (ui.vendor === 'all' || ui.vendor === 'follow') return '';
    const on = (ui.follows || []).includes(ui.vendor);
    return `<button type="button" class="vfollow" data-follow="${esc(ui.vendor)}" aria-pressed="${on}">${on ? '★ 已关注' : '☆ 关注'} ${esc(vendorName(ui.vendor))}</button>`;
  }

  // ================= 动态列表 =================
  /** 用 Google 网页翻译打开原文的中文版（X 帖子、站内页面不适用） */
  function translateUrl(u, selfHost = '') {
    try {
      const x = new URL(u);
      if (!/^https?:$/.test(x.protocol) || /(^|\.)(x|twitter)\.com$/.test(x.hostname) || x.hostname === selfHost) return null;
      const host = x.hostname.replace(/-/g, '--').replace(/\./g, '-');
      const sp = new URLSearchParams(x.search);
      sp.set('_x_tr_sl', 'auto'); sp.set('_x_tr_tl', 'zh-CN'); sp.set('_x_tr_hl', 'zh-CN');
      return `https://${host}.translate.goog${x.pathname}?${sp}${x.hash}`;
    } catch { return null; }
  }
  const CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function actionsHtml(x, o = {}) {
    const tr = translateUrl(x.url, o.selfHost);
    const page = o.noDetail ? '' : itemPath(x);
    return `${page ? `<a class="ghost-btn" href="${page}" title="本站详情页，可分享">详情页</a>` : ''}${tr ? `<a class="ghost-btn" href="${esc(tr)}" target="_blank" rel="noopener nofollow" title="用 Google 翻译打开原文的中文版">机翻阅读 ↗</a>` : ''}<a class="btn" href="${esc(linkOf(x.url))}" target="_blank" rel="noopener">阅读原文 ↗</a>`;
  }
  // 分级排版：重要 → 大标题 + 两行摘要；一般 → 标题 + 一行摘要；琐碎 → 只有一行标题
  function rowHtml(x, i = 0, o = {}) {
    const p = bj(x.publishedAt);
    const isNew = o.lastVisit && ts(x.publishedAt) > o.lastVisit;
    const showOrig = x.originalTitle && x.originalTitle !== x.title;
    return `<article class="row cat-${esc(x.category)} ${tierOf(x)}" tabindex="0" data-id="${esc(x.id)}" style="--i:${i}">
      <time class="r-time" datetime="${esc(x.publishedAt)}" title="${esc(fullTime(x.publishedAt))}（北京时间）" data-vendor="${esc(vendorName(x.vendor))}"><b>${pad(p.mo)}.${pad(p.d)}</b><span>${pad(p.h)}:${pad(p.mi)}</span></time>
      <span class="r-vendor">${vlogo(x.vendor)}<span>${esc(vendorName(x.vendor))}</span></span>
      <div class="r-main">
        <h3 class="r-title">${esc(x.title)}${isNew ? '<span class="badge new">NEW</span>' : ''}${isMajor(x) ? '<span class="badge hot">重要</span>' : ''}${x.community ? '<span class="badge com">社区</span>' : ''}</h3>
        ${x.summary ? `<p class="r-sum">${esc(x.summary)}</p>` : ''}
        <div class="r-more"><div><div class="r-more-in">
          <span class="orig">${showOrig ? `${esc(x.originalTitle)} · ` : ''}${esc(x.sourceName || '')}${x.url ? ` · ${esc(domain(x.url) || '本站')}` : ''}${x.also?.length ? `<span class="also"> · 也见于 ${x.also.map((a) => `<a href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener">${esc(a.sourceName || domain(a.url))}</a>`).join('、')}</span>` : ''}</span>
          <span class="r-actions">${actionsHtml(x, o)}</span>
        </div></div></div>
      </div>
      <span class="r-tag">${esc(CAT[x.category])}</span>
      <button class="r-go" type="button" aria-label="展开 / 收起" aria-expanded="false">${CHEVRON}</button>
    </article>`;
  }
  // 同一来源在 1 小时内连发 3 条以上（比如博客一次推送一批），合成一组，避免刷屏
  function buildUnits(arr) {
    const out = [];
    for (let i = 0; i < arr.length; ) {
      const x = arr[i];
      let j = i + 1;
      while (
        j < arr.length && x.source && arr[j].source === x.source &&
        ts(arr[j - 1].publishedAt) - ts(arr[j].publishedAt) <= 3600 * 1000 &&
        sameDay(arr[j].publishedAt, x.publishedAt)
      ) j++;
      if (j - i >= 3) { out.push({ group: arr.slice(i, j) }); i = j; }
      else { out.push({ item: x }); i++; }
    }
    return out;
  }
  const unitFirst = (u) => u.item || u.group[0];
  function groupHtml(g, i, o = {}) {
    const x = g[0];
    const cc = {};
    for (const y of g) cc[y.category] = (cc[y.category] || 0) + 1;
    const main = Object.entries(cc).sort((a, b) => b[1] - a[1])[0][0];
    const p = bj(x.publishedAt);
    const hot = g.filter(isMajor).length;
    return `<div class="row-group" data-gid="${esc(x.id)}" style="--i:${i}">
      <div class="row group-head cat-${esc(main)}" tabindex="0">
        <time class="r-time" datetime="${esc(x.publishedAt)}" title="${esc(fullTime(x.publishedAt))}（北京时间）" data-vendor="${esc(vendorName(x.vendor))}"><b>${pad(p.mo)}.${pad(p.d)}</b><span>${pad(p.h)}:${pad(p.mi)}</span></time>
        <span class="r-vendor">${vlogo(x.vendor)}<span>${esc(vendorName(x.vendor))}</span></span>
        <div class="r-main">
          <h3 class="r-title">${esc(x.sourceName || vendorName(x.vendor))} 集中发布了 ${g.length} 条${hot ? `<span class="badge hot">含 ${hot} 条重要</span>` : ''}</h3>
          <ul class="gh-list">${g.slice(0, 3).map((y) => `<li>${esc(y.title)}</li>`).join('')}${g.length > 3 ? `<li class="more">还有 ${g.length - 3} 条…</li>` : ''}</ul>
        </div>
        <span class="r-tag gh-count">${g.length} 条</span>
        <button class="r-go" type="button" aria-label="展开这一组" aria-expanded="false">${CHEVRON}</button>
      </div>
      <div class="group-body"><div>${g.map((y) => rowHtml(y, 0, o)).join('')}</div></div>
    </div>`;
  }
  const dayLabel = ([n, r] = [0, 0]) => [n ? `${n} 条` : '', r ? `重置 ${r} 次` : ''].filter(Boolean).join(' · ') || '0 条';
  /** 新建一份列表状态（筛选结果 → 分组单元） */
  function feedState(list) {
    const dayCount = new Map(); // 某天的 [资讯条数, 额度重置次数]
    for (const x of list) { const k = dayStart(x.publishedAt); const c = dayCount.get(k) || [0, 0]; c[x.synthetic ? 1 : 0]++; dayCount.set(k, c); }
    return { list, units: buildUnits(list), rendered: 0, lastDayKey: null, dayCount };
  }
  /** 接着往下渲染 n 个单元，按天（北京时间）插分隔线；--i 让新加载的一批依次浮入 */
  /** 安静的时候（最新一条官方资讯超过 12 小时）在列表顶部说明一下，让访客知道网站在正常工作 */
  function quietNoteHtml(items, checkedAt, now) {
    const latest = items.find((x) => !x.synthetic);
    if (!latest) return '';
    const gap = now - ts(latest.publishedAt);
    if (gap < 12 * 3600 * 1000) return '';
    return `<p class="quiet-note">过去 ${Math.floor(gap / 3600000)} 小时各家没有发布新的官方内容${checkedAt ? ` · 上次检查 ${esc(ago(checkedAt, now))}` : ''} · 可以看看<a href="/hot/">社区热议</a></p>`;
  }
  function feedChunk(st, n, o = {}) {
    const now = o.now ?? Date.now();
    const end = Math.min(st.units.length, st.rendered + n);
    const today = dayStart(now);
    let html = '';
    for (let k = st.rendered; k < end; k++) {
      const t = unitFirst(st.units[k]).publishedAt;
      const key = dayStart(t);
      if (key !== st.lastDayKey) {
        st.lastDayKey = key;
        const p = bj(t);
        const label = key === today ? '今天' : key === today - DAY ? '昨天' : WEEKDAY[p.w];
        html += `<div class="day-sep" style="--i:${k - st.rendered}"><b>${label}</b><span>${p.mo}月${p.d}日</span><i></i><small>${dayLabel(st.dayCount.get(key))}</small></div>`;
      }
      const u = st.units[k];
      html += u.item ? rowHtml(u.item, k - st.rendered, o) : groupHtml(u.group, k - st.rendered, o);
    }
    st.rendered = end;
    return html;
  }

  // ================= 首页：右栏 =================
  function digestHtml(dg, items, now) {
    let picks = dg?.items || [];
    let note = dg?.model ? 'AI 精选' : '按重要程度';
    if (!picks.length) {
      picks = weekItems(items, now).filter((x) => x.category !== 'status')
        .sort((a, b) => b.importance - a.importance || b.publishedAt.localeCompare(a.publishedAt)).slice(0, 5);
      note = '按重要程度';
    }
    return `
      <div class="panel-head"><h2>近 7 天精选</h2><small>${note}</small><button class="dg-toggle" type="button" aria-controls="digest"><span class="when-closed">展开 ${picks.length} 条</span><span class="when-open">收起</span></button><a href="/weekly/">周刊 →</a></div>
      ${dg?.intro ? `<p class="dg-intro">${esc(dg.intro)}</p>` : ''}
      <ol class="dg-list">${picks.map((x) => `<li><div>
        <a class="dg-title" href="${esc(safeUrl(x.url))}" data-jump="${esc(x.id)}">${esc(x.title)}</a>
        ${x.why || x.summary ? `<p class="dg-why">${esc(x.why || (x.summary || '').slice(0, 60) + '…')}</p>` : ''}
        <div class="dg-meta">${vlogo(x.vendor)}${esc(vendorName(x.vendor))} · ${esc(CAT[catOf(x.category)])}</div>
      </div></li>`).join('')}</ol>`;
  }
  function trendsHtml(items, now) {
    const week = weekItems(items, now);
    const days = Array.from({ length: 7 }, (_, i) => weekStart(now) + i * DAY);
    const tiles = CATS.map((c) => {
      const per = days.map((s) => week.filter((x) => x.category === c && ts(x.publishedAt) >= s && ts(x.publishedAt) < s + DAY).length);
      const total = per.reduce((a, b) => a + b, 0);
      const mx = Math.max(...per, 1);
      return `<button class="trend" type="button" data-cat="${c}" style="--card-c:var(--c-${c})" title="${CAT[c]}：近 7 天每天 ${per.join(' / ')}">
        <span class="tb">${per.map((n) => `<i style="height:${n ? (4 + (n / mx) * 20).toFixed(1) : 2}px"></i>`).join('')}</span><b>${total}</b><span>${CAT[c]}</span></button>`;
    });
    return `<div class="panel-head"><h2>趋势速览</h2><small>近 7 天 · 点一下筛选</small></div><div class="trend-grid">${tiles.join('')}</div>`;
  }
  function vendorsHtml(items, now, ui) {
    const vc = {};
    for (const x of weekItems(items, now)) vc[x.vendor] = (vc[x.vendor] || 0) + 1;
    const top = Object.entries(vc).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 7);
    const mx = top[0]?.[1] || 1;
    return `<div class="panel-head"><h2>活跃厂商</h2><small>近 7 天</small></div>
      <ul class="vendor-list">${top.map(([v, n]) => `<li><button type="button" data-vendor="${esc(v)}" aria-pressed="${ui.vendor === v}">
        ${vlogo(v)}<span>${esc(vendorName(v))}</span><span class="vbar" style="--vc:${vcolor(v)};width:${Math.max(6, (n / mx) * 100).toFixed(1)}%"></span><em>${n}</em></button></li>`).join('')}</ul>`;
  }

  // ================= 社区热议 =================
  // 和官方动态分开：明确标注"社区内容，非官方"，不进头条、不进推送
  const HOT_SRC = { hn: 'HN', v2ex: 'V2EX', github: 'GitHub', hf: 'HF' };
  function hotMetric(x) {
    const m = x.metric || {};
    if (x.src === 'hn') return `▲ ${m.up || 0} · ${m.comments || 0} 评论`;
    if (x.src === 'v2ex') return `${m.comments || 0} 回复`;
    if (x.src === 'github') return `今日 +${m.stars || 0} 星`;
    if (x.kind === 'paper') return `${m.up || 0} 赞`;
    return `热度 ${m.trend || 0} · ${m.likes || 0} 赞`;
  }
  function hotItemHtml(x) {
    return `<li class="hot-item" data-src="${esc(x.src)}"><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener nofollow">
      <span class="hot-src s-${esc(x.src)}" title="${esc(x.source || '')}">${HOT_SRC[x.src] || esc(x.src)}</span>
      <span class="hot-main"><b>${esc(x.titleZh || x.title)}</b>${x.why ? `<small>${esc(x.why)}</small>` : ''}</span>
      <em>${esc(hotMetric(x))}</em></a></li>`;
  }
  /** 首页展示的几条：按热度，同一来源最多 2 条，免得被一家占满 */
  function hotTop(hot, n = 5) {
    const its = hot?.items || [];
    const per = {};
    const top = [];
    for (const x of its) {
      if (top.length >= n) break;
      if ((per[x.src] || 0) >= 2) continue;
      per[x.src] = (per[x.src] || 0) + 1;
      top.push(x);
    }
    for (const x of its) { if (top.length >= n) break; if (!top.includes(x)) top.push(x); }
    return top;
  }
  function hotPanelHtml(hot, n = 5) {
    const top = hotTop(hot, hot?.homeCount || n);
    return `<div class="panel-head"><h2>社区热议</h2><small title="来自 Hacker News、V2EX、GitHub 趋势榜、Hugging Face，不是官方消息">社区内容 · 非官方</small><button class="dg-toggle" type="button" aria-controls="hot"><span class="when-closed">展开 ${top.length} 条</span><span class="when-open">收起</span></button><a href="/hot/">全部 →</a></div>
      ${top.length ? `<ol class="hot-list">${top.map(hotItemHtml).join('')}</ol>` : '<p class="sub hot-list">暂时没有数据</p>'}`;
  }
  /** /hot/ 页面：全部条目，按来源筛选 */
  function hotPageHtml(hot) {
    const its = hot?.items || [];
    const cnt = {};
    for (const x of its) cnt[x.src] = (cnt[x.src] || 0) + 1;
    const btn = (k, label, n) => `<button type="button" data-hot-filter="${k}" aria-pressed="${k === 'all'}">${label}<span class="n">${n}</span></button>`;
    return `<div class="seg hot-filter" role="group" aria-label="按来源筛选">${btn('all', '全部', its.length)}${Object.keys(HOT_SRC).filter((k) => cnt[k]).map((k) => btn(k, { hn: 'Hacker News', v2ex: 'V2EX', github: 'GitHub 趋势', hf: 'Hugging Face' }[k], cnt[k])).join('')}</div>
      ${its.length ? `<ol class="hot-list hot-page">${its.map(hotItemHtml).join('')}</ol>` : '<p class="sub">暂时没有数据</p>'}`;
  }

  // ================= 额度页：详细卡片 =================
  const chars = (s) => [...s].map((c) => (c === ':' ? '<span class="ch sep">:</span>' : `<span class="ch">${c}</span>`)).join('');
  function odoParts(ms) { const { d, h, m, s } = split(ms); return { d: String(d), hms: `${pad(h)}:${pad(m)}:${pad(s)}` }; }
  function odoHtml(ms) {
    const { d, hms } = odoParts(ms);
    return `${d !== '0' ? `<span class="d">${chars(d)}</span><span class="u">天</span>` : ''}<span class="h">${chars(hms)}</span>`;
  }
  function resetCardsHtml(r, now) {
    if (!r) return '<p class="empty-state">额度数据加载失败</p>';
    const pendingAll = (r.candidates || []).filter((c) => c.status === 'pending');
    const RANGE = 180 * DAY;
    return (r.products || []).map((p) => {
      const pending = pendingAll.filter((x) => x.product === p.id);
      const pendingHtml = pending.length
        ? `<div class="pending"><b>${pending.length} 条疑似重置待确认</b>：${pending.slice(0, 2).map((x) => `<a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>`).join('；')}</div>`
        : '';
      const top = (tag) => `<div class="rc-top"><span class="rc-vendor">${vlogo(p.vendor, 'lg')}${esc(vendorName(p.vendor))}</span>${tag}</div>
        <h3><a href="/reset/${esc(p.id)}/">${esc(p.name)}</a></h3><p class="scope">${esc(p.scope || '')}</p>`;
      const all = (r.events || []).filter((e) => e.product === p.id).sort((a, b) => b.at.localeCompare(a.at)); // 全部记录（含指定套餐、需领取）
      const events = all; // 计时、间隔都按全部重置记录算（和其他追踪站一致）
      const link = (e) => (e.url ? `<a class="src" href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">${/x\.com|twitter\.com/.test(e.url) ? '原帖' : '来源'} ↗</a>` : '');
      const history = all.length
        ? `<details class="history"><summary>全部记录（${all.length}）· <a href="/reset/${esc(p.id)}/">完整页面 →</a></summary><ol>${all
          .slice(0, 40)
          .map((e) => `<li><b>${esc(fmtDate(e.at, true, now))}</b>${resetBadges(e)} ${link(e)}${e.note ? `<span>${esc(e.note)}</span>` : ''}</li>`)
          .join('')}</ol></details>`
        : '';
      if (!events.length) {
        return `<article class="rc" style="--card-c:${vcolor(p.vendor)}">${top('<span class="tag">不定期</span>')}
          <div class="rc-label">距上次重置</div><div class="odo empty">暂无记录</div>${history}${pendingHtml}</article>`;
      }
      const last = events[0];
      const lastT = ts(last.at);
      const waited = now - lastT;
      const gaps = events.slice(0, -1).map((e, i) => ts(e.at) - ts(events[i + 1].at));
      const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
      const longest = Math.max(waited, ...gaps);
      const over = avg && waited > avg;
      const max = Math.max(avg * 2, waited * 1.05) || 1;
      // 时间轴：所有记录都画出来，不计入计时的（指定套餐 / 需领取）用空心点
      const dots = all
        .filter((e) => now - ts(e.at) <= RANGE)
        .map((e) => {
          const info = resetInfo(e);
          return `<button class="strip-dot${e === last ? ' last' : ''}${info.allAuto ? '' : ' off'}" type="button" style="left:${(100 - ((now - ts(e.at)) / RANGE) * 100).toFixed(2)}%"
            data-tip-date="${esc(fmtDate(e.at, true, now))} · ${esc(info.scopeLabel)}${info.banked ? ' · 需领取' : ''}" data-tip-note="${esc((e.note || '').slice(0, 140))}" data-url="${esc(safeUrl(e.url))}" aria-label="${esc(fmtDate(e.at, true, now))} 的重置"></button>`;
        })
        .join('');
      return `<article class="rc" style="--card-c:${vcolor(p.vendor)}">
        ${top(over ? '<span class="tag hot">已超平均间隔</span>' : '<span class="tag">不定期</span>')}
        <div class="rc-label">距上次重置</div>
        <div class="odo" data-since="${lastT}">${odoHtml(waited)}</div>
        <p class="rc-scope">这次：${resetBadges(last)}${last.usableUntil ? `<span class="rc-until">${esc(untilText(last, now))}</span>` : ''}</p>
        ${allAutoLine(events, now) ? `<p class="rc-alt">${esc(allAutoLine(events, now))}</p>` : ''}
        ${avg ? `<div class="meter${over ? ' over' : ''}" title="已等待时长（中间刻度是历史平均间隔）">
            <div class="meter-fill" style="width:${((waited / max) * 100).toFixed(1)}%"></div>
            <i class="meter-avg" style="left:${((avg / max) * 100).toFixed(1)}%"></i></div>
          <p class="meter-text">按 ${events.length} 次记录，平均每 <b>${durText(avg)}</b> 一次${over ? `，这次已等到平均的 <b>${(waited / avg).toFixed(1)} 倍</b>` : `，按平均还差 <b>${durText(avg - waited)}</b>`}（历史间隔不能预测下一次）</p>` : ''}
        <div class="strip">${dots}<i class="strip-now"></i></div>
        <div class="strip-axis"><span>${esc(fmtDate(now - RANGE, false, now))}</span><span class="strip-key"><i></i>全员 / 未注明 <i class="off"></i>限定套餐或需领取</span><span>今天</span></div>
        ${last.note ? `<blockquote class="quote">${esc(last.note)}</blockquote>` : ''}
        <div class="rc-foot"><span>上次 ${esc(fmtDate(lastT, true, now))} ${resetBadges(last)} ${link(last)}</span><span>累计 ${events.length} 次 · 最长 ${durText(longest)}</span></div>
        ${history}
        ${pendingHtml}</article>`;
    }).join('');
  }

  // ================= 状态页：详细卡片 =================
  function statusCardsHtml(s, now) {
    if (!s?.vendors || !Object.keys(s.vendors).length) return '<p class="empty-state">暂无状态数据</p>';
    const order = ['Anthropic', 'OpenAI', 'Google'];
    const today = dayStart(now);
    return Object.entries(s.vendors)
      .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
      .map(([vendor, v]) => {
        const st = vendorStatus(v, now);
        const its = st.its;
        const bars = Array.from({ length: 30 }, (_, k) => {
          const start = today - (29 - k) * DAY;
          const hit = its.filter((x) => { const t = ts(x.publishedAt); return t >= start && t < start + DAY; });
          const lvl = hit.length === 0 ? '' : hit.length >= 2 || hit.some((x) => !x.resolved) ? 'l2' : 'l1';
          const label = `${fmtDate(start, false, now)} · ${hit.length ? `${hit.length} 起故障：${hit.map((x) => x.title).join('；')}` : '无故障'}`;
          return `<i class="${lvl}" data-tip="${esc(label.slice(0, 220))}"></i>`;
        }).join('');
        const isActive = (x) => st.active.includes(x);
        const row = (x) => `<li><span class="dot${isActive(x) ? ' bad' : ''}"></span><div><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(x.title)}</a>
          <time datetime="${esc(x.publishedAt)}">${esc(fmtDate(x.publishedAt, true, now))} · ${x.resolved ? '已恢复' : isActive(x) ? '处理中' : '官方未更新状态'}</time></div></li>`;
        const more = Math.min(its.length, 20) - 4;
        const list = its.length
          ? `<ul>${its.slice(0, 4).map(row).join('')}</ul>${its.length > 4 ? `<ul hidden>${its.slice(4, 20).map(row).join('')}</ul><button class="more-btn" type="button" aria-expanded="false" data-more="${more}">展开更多（${more}）</button>` : ''}`
          : `<p class="status-empty"><span class="dot"></span>近 30 天没有相关故障记录</p>`;
        const nowLine = st.level === 'stale'
          ? `<span class="dot stale"></span>数据暂不可用 · 上次同步 ${esc(ago(st.fetchedAt, now))}`
          : `<span class="dot${st.active.length ? ' bad' : ''}"></span>${st.active.length ? `${st.active.length} 个故障处理中` : '当前没有进行中的故障'}${st.fetchedAt ? `<small>同步于 ${esc(ago(st.fetchedAt, now))}</small>` : ''}`;
        return `<div class="st" style="--card-c:${vcolor(vendor)}">
          <h3>${esc(v.filtered ? v.name : vendorName(vendor))}${v.page ? `<a href="${esc(safeUrl(v.page))}" target="_blank" rel="noopener">官方状态页 ↗</a>` : ''}</h3>
          <div class="st-now">${nowLine}</div>
          <div class="bars">${bars}</div><div class="bars-axis"><span>${esc(fmtDate(today - 29 * DAY, false, now))}</span><span>今天</span></div>${list}</div>`;
      })
      .join('');
  }

  root.AIR = {
    esc, safeUrl, linkOf, domain, hash01, itemSlug, itemPath, pad, DAY, TZ, ts, bj, dayStart, sameDay, WEEKDAY, fmtDate, fullTime, ago, split, durText,
    CAT, CATS, catOf, VENDOR, VCOLOR, INITIAL, ICONS, vendorName, vcolor, vlogo, pname,
    buildItems, weekStart, weekItems, isMajor, isImportant, tierOf, pickHeadline, headlineHtml,
    resetInfo, resetTitle, resetBadges, productResets, lastAllAuto, resetShortTags, allAutoLine, untilText, vendorStatus, sinceParts,
    sparkHtml, glanceHtml, radarHtml, radarItems, radarDetailHtml, filterItems, tabsHtml, vendorList, vendorChip, vendorChipsHtml, followChip, followToggle,
    translateUrl, actionsHtml, rowHtml, buildUnits, unitFirst, groupHtml, feedState, feedChunk,
    digestHtml, trendsHtml, vendorsHtml, quietNoteHtml, hotMetric, hotItemHtml, hotTop, hotPanelHtml, hotPageHtml, chars, odoParts, odoHtml, resetCardsHtml, statusCardsHtml,
  };
})(typeof window !== 'undefined' ? window : globalThis);
