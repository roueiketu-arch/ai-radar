// 子页面（重置专题页、每日归档、关于）用的小脚本：深浅色切换 + 实时计时
(() => {
  'use strict';
  const btn = document.getElementById('theme-btn');
  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('theme', next); } catch (e) {}
    });
  }
  // 社区热议页：按来源筛选
  const hotFilter = document.querySelector('.hot-filter');
  if (hotFilter) {
    hotFilter.addEventListener('click', (e) => {
      const b = e.target.closest('[data-hot-filter]');
      if (!b) return;
      const k = b.dataset.hotFilter;
      for (const x of hotFilter.querySelectorAll('[data-hot-filter]')) x.setAttribute('aria-pressed', String(x === b));
      for (const li of document.querySelectorAll('.hot-page .hot-item')) li.hidden = k !== 'all' && li.dataset.src !== k;
    });
  }
  // 手机底部导航的"更多"菜单：点别处时收起
  document.addEventListener('click', (e) => {
    for (const d of document.querySelectorAll('.tab-more[open]')) if (!d.contains(e.target)) d.open = false;
  });
  // 搜索快捷键的显示：Mac 是 ⌘K，其他系统是 Ctrl K
  if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
    for (const k of document.querySelectorAll('kbd.mod-k')) k.textContent = '⌘K';
  }
  // 子页面没有搜索面板：点搜索跳到首页并打开
  const sb = document.getElementById('search-btn');
  if (sb) sb.addEventListener('click', () => { location.href = '/?search=1'; });
  document.addEventListener('keydown', (e) => {
    if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !e.target.matches('input, textarea'))) {
      e.preventDefault();
      location.href = '/?search=1';
    }
  });
  // 邮箱链接：HTML 里存的是倒序片段，这里拼回来
  for (const a of document.querySelectorAll('.mail-link')) {
    const m = `${[...a.dataset.u].reverse().join('')}@${[...a.dataset.d].reverse().join('')}`;
    a.href = `mailto:${m}`;
    a.textContent = m;
  }
  const pad = (n) => String(n).padStart(2, '0');
  const els = [...document.querySelectorAll('[data-since]')];
  if (!els.length) return;
  const tick = () => {
    const now = Date.now();
    for (const el of els) {
      const t = Math.max(0, Math.floor((now - Number(el.dataset.since)) / 1000));
      const d = Math.floor(t / 86400), h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
      el.innerHTML = `${d ? `<span class="d">${d}</span><span class="u">天</span>` : ''}${pad(h)}:${pad(m)}:${pad(s)}`;
    }
  };
  tick();
  setInterval(tick, 1000);
})();
