#!/usr/bin/env node
// 推送到 Telegram 频道：新的全员额度重置（每次都推）+ 重要动态（和网站上标"重要"的口径一致）。
//
// 需要在 GitHub 仓库 → Settings → Secrets and variables → Actions 里配置：
//   TELEGRAM_BOT_TOKEN（Secret）   @BotFather 给的机器人 token
//   TELEGRAM_CHAT_ID  （Variable） 频道用户名，比如 @aistarlog；私有频道填数字 ID（-100 开头）
// 没配置就直接跳过。第一次运行只把现有内容记为"已推送"，不发消息，避免把历史刷屏。
//
// 用法：node scripts/notify.mjs            正常推送
//       node scripts/notify.mjs --preview  只在终端打印将要发送的内容，不发送、不改记录
//       node scripts/notify.mjs --test     给频道发一条测试消息（配置好后用来确认能发出去）
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { p, readJson, writeJson, loadDotEnv, parseArgs, truncate, sleep } from './lib/util.mjs';

loadDotEnv();
await import(pathToFileURL(p('site/shared.js')).href); // 复用网站的"重要"判定和北京时间格式
const A = globalThis.AIR;

const args = parseArgs(process.argv.slice(2));
const settings = await readJson(p('config/settings.json'));
const cfg = { news: true, resets: true, maxPerRun: 6, maxAgeHours: 48, ...(settings.notify || {}) };
const SITE = settings.siteUrl.replace(/\/$/, '');
const token = process.env.TELEGRAM_BOT_TOKEN;
const chat = process.env.TELEGRAM_CHAT_ID;
const preview = !!args.preview;

if (!preview && (!token || !chat)) {
  console.log('ℹ 未配置 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID，跳过推送');
  process.exit(0);
}

const h = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const attr = (s) => h(s).replace(/"/g, '&quot;');
const link = (url, text) => (/^https?:\/\//.test(url || '') ? `<a href="${attr(url)}">${h(text)}</a>` : '');

async function send(text) {
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) {
    // 被限速时按 Telegram 给的时间等一下再试一次
    if (j.parameters?.retry_after) { await sleep((j.parameters.retry_after + 1) * 1000); return send(text); }
    throw new Error(`Telegram 发送失败：${j.description || r.status}`); // 不打印 token
  }
}

if (args.test) {
  await send(`✅ <b>${h(settings.siteName)}</b> 推送测试成功\n以后有新的额度重置和重要动态会发到这里。\n${link(SITE, SITE.replace(/^https:\/\//, ''))}`);
  console.log('✓ 测试消息已发送');
  process.exit(0);
}

const feed = await readJson(p('site/data/feed.json'), { items: [] });
const resets = await readJson(p('site/data/resets.json'), { products: [], events: [] });
const statePath = p('state/notify.json');
const st = await readJson(statePath, null);
const now = Date.now();

const resetId = (e) => `reset:${e.trackerId || e.at}`;
const items = feed.items.map((x) => ({ ...x, category: A.catOf(x.category) }));
const prod = Object.fromEntries(resets.products.map((x) => [x.id, x]));

// 第一次运行：只记录，不发
if (!st) {
  const sent = [...resets.events.map(resetId), ...items.flatMap((x) => [x.id, ...(x.mergedIds || [])])];
  if (!preview) await writeJson(statePath, { initializedAt: new Date(now).toISOString(), sent: sent.slice(0, 5000) });
  console.log(`ℹ 第一次运行：已记下现有 ${sent.length} 条，之后只推送新的`);
  process.exit(0);
}

const sentSet = new Set(st.sent || []);
const fresh = (t) => now - Date.parse(t) <= cfg.maxAgeHours * 3600 * 1000;
const queue = [];

if (cfg.resets) {
  for (const e of [...resets.events].sort((a, b) => a.at.localeCompare(b.at))) {
    if (sentSet.has(resetId(e)) || !fresh(e.at) || !prod[e.product]) continue;
    const pr = prod[e.product];
    const info = A.resetInfo(e); // 只有明确全员才写"全员"；需领取的单独说明
    queue.push({
      id: resetId(e),
      text: [
        `🔄 <b>${h(A.resetTitle(A.pname(pr), e))}</b>`,
        `适用范围：${h(info.scopeLabel)}${info.banked ? ` · 需要自己领取${e.usableUntil ? `（${h(A.fmtDate(e.usableUntil, false))}前有效）` : ''}` : ''}`,
        `${h(A.fullTime(e.at))}（北京时间）`,
        e.note ? `\n官方原话：${h(truncate(e.note, 300))}` : '',
        `\n${[link(e.url, '官方原帖'), link(`${SITE}/reset/${pr.id}/`, '重置记录与计时')].filter(Boolean).join(' · ')}`,
      ].filter(Boolean).join('\n'),
    });
  }
}

if (cfg.news) {
  for (const x of [...items].reverse()) { // 从旧到新发，频道里按时间顺序排
    // 合并过的条目：任何一个来源推过了就不再推（比如 OpenRouter 上架先推了，官方博客合并进来后不重复推）
    if ([x.id, ...(x.mergedIds || [])].some((id) => sentSet.has(id)) || !fresh(x.publishedAt) || !A.isMajor(x)) continue;
    queue.push({
      id: x.id,
      ids: [x.id, ...(x.mergedIds || [])],
      text: [
        `<b>${h(x.title)}</b>`,
        `${h(A.vendorName(x.vendor))} · ${h(A.CAT[x.category])} · ${h(A.fullTime(x.publishedAt))}`,
        x.summary ? `\n${h(truncate(x.summary, 400))}` : '',
        `\n${[link(x.url, '阅读原文'), link(`${SITE}/?focus=${encodeURIComponent(x.id)}`, `在 ${settings.siteName} 查看`)].filter(Boolean).join(' · ')}`,
      ].filter(Boolean).join('\n'),
    });
  }
}

if (!queue.length) { console.log('ℹ 没有需要推送的新内容'); process.exit(0); }

// 一次最多发 maxPerRun 条，其余的下次再发（重置排在前面，优先保证）
const batch = queue.slice(0, cfg.maxPerRun);
if (preview) {
  for (const m of batch) console.log(`---\n${m.text}`);
  console.log(`\nℹ 预览：共 ${queue.length} 条待推送，本次会发 ${batch.length} 条（未发送）`);
  process.exit(0);
}

let ok = 0;
for (const m of batch) {
  try {
    await send(m.text);
    for (const id of m.ids || [m.id]) sentSet.add(id);
    ok++;
    await sleep(1500); // 频道每分钟限 20 条，留足间隔
  } catch (e) {
    console.warn(`⚠ ${e.message}`);
    break;
  }
}
await writeJson(statePath, { ...st, sent: [...sentSet].slice(-5000) });
if (ok) await mkdir(p('out'), { recursive: true });
if (ok) await writeFile(p('out/pushed.txt'), String(ok)); // 告诉工作流：推送过了，尽快发布网站，消息里的站内链接才能打开
console.log(`✓ 已推送 ${ok} 条${queue.length > ok ? `，还有 ${queue.length - ok} 条下次发` : ''}`);
