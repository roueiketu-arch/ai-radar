#!/usr/bin/env node
// 额度重置记录的管理工具
//
//   npm run reset -- list                                   查看各产品最近一次重置和待确认消息
//   npm run reset -- add <产品ID> <时间|now> <来源链接> [备注]   手动记录一次重置
//   npm run reset -- confirm <候选ID> [产品ID] [时间]          确认一条 AI 识别出的疑似重置
//   npm run reset -- reject <候选ID>                          驳回误报
//
// 时间可以写 ISO 格式（2026-12-10T18:00:00+08:00）或 now
import { p, readJson, writeJson } from './lib/util.mjs';

const file = p('site/data/resets.json');
const data = await readJson(file);
const [cmd, ...rest] = process.argv.slice(2);
const products = new Map(data.products.map((x) => [x.id, x]));
const fmt = (iso) => new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

function parseTime(s) {
  if (!s || s === 'now') return new Date().toISOString();
  const t = Date.parse(s);
  if (!Number.isFinite(t)) throw new Error(`无法识别的时间：${s}`);
  return new Date(t).toISOString();
}

function requireProduct(id) {
  if (!products.has(id)) throw new Error(`未知产品 ID：${id}（可选：${[...products.keys()].join(', ')}）`);
}

try {
switch (cmd) {
  case 'list':
  case undefined: {
    for (const prod of data.products) {
      const last = data.events.filter((e) => e.product === prod.id).sort((a, b) => b.at.localeCompare(a.at))[0];
      const info = prod.kind === 'scheduled' ? `固定周期：${prod.rule}` : last ? `上次重置 ${fmt(last.at)}` : '暂无记录';
      console.log(`${prod.id.padEnd(18)} ${prod.name}　${info}`);
    }
    const pending = data.candidates.filter((c) => c.status === 'pending');
    console.log(`\n待确认 ${pending.length} 条：`);
    for (const c of pending) console.log(`  ${c.id}  [${c.product || '未识别'}] ${c.title}\n      ${c.url}\n      证据：${c.evidence}`);
    break;
  }
  case 'add': {
    const [product, time, url, ...note] = rest;
    requireProduct(product);
    if (!url) throw new Error('需要提供来源链接');
    data.events.push({ product, at: parseTime(time), url, note: note.join(' ') });
    console.log(`已记录：${product} 于 ${fmt(parseTime(time))} 重置`);
    break;
  }
  case 'confirm': {
    const [id, productArg, time] = rest;
    const c = data.candidates.find((x) => x.id === id);
    if (!c) throw new Error(`找不到候选：${id}`);
    const product = productArg || c.product;
    requireProduct(product);
    c.status = 'confirmed';
    c.product = product;
    data.events.push({ product, at: time ? parseTime(time) : c.publishedAt, url: c.url, note: c.title });
    console.log(`已确认：${product} 于 ${fmt(time ? parseTime(time) : c.publishedAt)} 重置`);
    break;
  }
  case 'reject': {
    const c = data.candidates.find((x) => x.id === rest[0]);
    if (!c) throw new Error(`找不到候选：${rest[0]}`);
    c.status = 'rejected';
    console.log('已驳回');
    break;
  }
  default:
    throw new Error(`未知命令：${cmd}（可用：list / add / confirm / reject）`);
}
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}

data.events.sort((a, b) => b.at.localeCompare(a.at));
await writeJson(file, data);
