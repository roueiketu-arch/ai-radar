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
