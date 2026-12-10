#!/usr/bin/env node
// 主流程：抓取所有信息源 → 去重 → 新条目交给 AI 整理 → 写入 site/data/*.json
//
// 用法：
//   node scripts/run.mjs                      常规更新（GitHub Actions 每 30 分钟跑一次）
//   node scripts/run.mjs --dry                不调用 AI，用原文模拟结果（本地调试页面用）
//   node scripts/run.mjs --backfill-days=365  回填过去 N 天的历史内容
//   node scripts/run.mjs --model=gemini-3.8-flash   临时换模型
//   node scripts/run.mjs --only=openai-news,hn      只跑指定信息源
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { FETCHERS } from './lib/sources.mjs';
import { enrichBatch, mockEnrich, VENDORS } from './lib/enrich.mjs';
import { p, readJson, writeJson, loadDotEnv, parseArgs, mapLimit, sha, dayKey, DAY } from './lib/util.mjs';

loadDotEnv();
const args = parseArgs(process.argv.slice(2));
const now = Date.now();
const nowIso = new Date(now).toISOString();

const settings = await readJson(p('config/settings.json'));
const allSources = await readJson(p('config/sources.json'));
const state = await readJson(p('state/state.json'), {});
state.seen ??= {};
state.pending ??= [];
state.sources ??= {};
state.usage ??= {};
const feed = await readJson(p('site/data/feed.json'), { items: [] });
const resets = await readJson(p('site/data/resets.json'));

const backfillDays = Number(args['backfill-days'] ?? process.env.BACKFILL_DAYS ?? 0) || 0;
const model = (args.model && args.model !== true ? args.model : process.env.MODEL_OVERRIDE) || settings.model;
const levelFor = (m) => settings.thinkingLevel[m] ?? settings.thinkingLevel.default;
const thinkingLevel = levelFor(model);
// 主模型拥堵（503/429）时依次换用备用模型
const modelChain = [model, ...(settings.fallbackModels || []).filter((m) => m !== model)];
const apiKey = process.env.GEMINI_API_KEY;
const dry = !!args.dry;
const only = typeof args.only === 'string' ? new Set(args.only.split(',')) : null;
const sources = allSources.filter((s) => !s.disabled && (!only || only.has(s.id)));

await rm(p('out'), { recursive: true, force: true });
await mkdir(p('out'), { recursive: true });

console.log(`▶ ${nowIso} 模型=${model}（思考=${thinkingLevel}） 回填=${backfillDays}天 ${dry ? '[dry 模拟]' : ''}`);
if (!apiKey && !dry) console.warn('⚠ 未设置 GEMINI_API_KEY：只抓取、不整理，新条目会留在队列里等下次处理');

// ---------- 1. 抓取 ----------
const statusOut = {};
const healthAlerts = [];
const queuedNow = [];

const ageOk = (item, days) => !item.publishedAt || now - Date.parse(item.publishedAt) <= days * DAY;

await mapLimit(sources, 4, async (src) => {
  const st = (state.sources[src.id] ??= { failures: 0 });
  let items;
  try {
    items = await FETCHERS[src.type](src, { now, backfillDays, isSeen: (id) => !!state.seen[id] });
    st.failures = 0;
    st.lastSuccess = nowIso;
    st.lastError = null;
    st.lastCount = items.length;
  } catch (e) {
    st.failures = (st.failures || 0) + 1;
    st.lastError = String(e.message || e).slice(0, 300);
    console.warn(`✗ ${src.id}: ${st.lastError}`);
    if (st.failures === settings.healthAlertAfterFailures) {
      healthAlerts.push(`- **${src.name || src.id}** 已连续失败 ${st.failures} 次：\`${st.lastError}\``);
    }
    return;
  }

  if (src.type === 'status') {
    statusOut[src.vendor] = { name: src.name, page: src.page, items: items.slice(0, 8) };
    console.log(`✓ ${src.id}: ${items.length} 条状态`);
    return;
  }

  // 首次接入某个源时，只收最近 baselineDays 天的内容，避免一次灌进几百条旧闻
  const firstRun = !st.initialized;
  const windowDays = Math.max(backfillDays, firstRun ? settings.baselineDays : settings.maxAgeDaysForNew);
  let queued = 0;
  for (const it of items) {
    const seen = state.seen[it.id];
    if (it.skip) {
      if (!seen) state.seen[it.id] = { s: 'skip', t: now };
      continue;
    }
    const requeue = backfillDays > 0 && seen?.s === 'skip';
    if (seen && !requeue) continue;
    if (ageOk(it, windowDays)) {
      state.pending.push({ ...it, attempts: 0 });
      state.seen[it.id] = { s: 'q', t: now };
      queuedNow.push(it.id);
      queued++;
    } else if (!seen) {
      state.seen[it.id] = { s: 'skip', t: now };
    }
  }
  st.initialized = true;
  console.log(`✓ ${src.id}: ${items.length} 条，新入队 ${queued}`);
});

// 去掉重复入队的条目，队列过长时丢弃最旧的（防止 AI 费用失控）
{
  const byId = new Map(state.pending.map((x) => [x.id, x]));
  state.pending = [...byId.values()].sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  const cap = backfillDays ? settings.pendingCapBackfill : settings.pendingCap;
  for (const dropped of state.pending.splice(cap)) state.seen[dropped.id] = { s: 'skip', t: now };
}

// ---------- 2. AI 整理 ----------
const today = dayKey(now);
const usageToday = (state.usage[today] ??= { input: 0, output: 0, thought: 0, cached: 0, calls: 0 });
const budget = backfillDays ? settings.dailyTokenBudgetBackfill : settings.dailyTokenBudget;
const maxItems = Number(args['max-llm']) || (backfillDays ? settings.pendingCapBackfill : settings.maxLlmItemsPerRun);
const products = resets.products;
const productIds = new Set(products.map((x) => x.id));

const newFeedItems = [];
const newCandidates = [];
const sourceName = Object.fromEntries(allSources.map((s) => [s.id, s.name || s.id]));

function applyResult(it, r) {
  if (!r) return false;
  if (!r.keep) {
    state.seen[it.id] = { s: 'drop', t: now };
    return true;
  }
  newFeedItems.push({
    id: it.id,
    source: it.sourceId,
    sourceName: sourceName[it.sourceId],
    vendor: VENDORS.includes(r.vendor) ? r.vendor : it.vendorHint || 'Other',
    category: r.category,
    title: r.titleZh || it.title,
    summary: r.summaryZh || '',
    originalTitle: it.title,
    url: it.url,
    publishedAt: it.publishedAt || nowIso,
    importance: Math.min(5, Math.max(1, r.importance || 3)),
    community: !!it.community,
  });
  const q = r.quotaReset;
  if (q?.isReset && q.confidence >= settings.resetCandidateMinConfidence) {
    newCandidates.push({
      id: sha(`${it.url}|${q.product}`),
      product: productIds.has(q.product) ? q.product : null,
      title: r.titleZh || it.title,
      url: it.url,
      source: sourceName[it.sourceId],
      publishedAt: it.publishedAt || nowIso,
      detectedAt: nowIso,
      confidence: Math.round(q.confidence * 100) / 100,
      evidence: q.evidence,
      status: 'pending',
    });
  }
  state.seen[it.id] = { s: 'done', t: now };
  return true;
}

const canCallAi = dry || !!apiKey;
const work = canCallAi ? state.pending.slice(0, maxItems) : [];
const batches = [];
for (let i = 0; i < work.length; i += settings.batchSize) batches.push(work.slice(i, i + settings.batchSize));

const processed = new Set();
let budgetHit = false;
let timeHit = false;
let modelIdx = 0;
const aiStart = Date.now();
const aiTimeLimit = (backfillDays ? settings.aiMinutesPerRunBackfill : settings.aiMinutesPerRun) * 60_000;
if (batches.length) console.log(`… AI 整理 ${work.length} 条，共 ${batches.length} 批`);
await mapLimit(batches, settings.concurrency, async (batch, k) => {
  const spent = usageToday.input + usageToday.output + usageToday.thought;
  if (!dry && spent >= budget) {
    budgetHit = true;
    return;
  }
  if (Date.now() - aiStart > aiTimeLimit) {
    timeHit = true;
    return;
  }
  const t0 = Date.now();
  let res, usedModel;
  try {
    if (dry) res = mockEnrich(batch);
    while (!res) {
      usedModel = modelChain[modelIdx];
      if (!usedModel) return; // 所有模型都不可用：这批留在队列里，下次再试（不计失败次数）
      try {
        res = await enrichBatch(batch, { apiKey, model: usedModel, thinkingLevel: levelFor(usedModel), products });
      } catch (e) {
        if (!e.transient) throw e;
        if (modelChain[modelIdx] === usedModel) {
          modelIdx++;
          console.warn(`⚠ ${usedModel} 暂时不可用${modelChain[modelIdx] ? `，改用 ${modelChain[modelIdx]}` : '，备用模型也已用完，本次停止整理'}`);
        }
      }
    }
    const { results, usage } = res;
    if (!dry) {
      const [pin, pout] = settings.pricesPerMillionUsd[usedModel] || [0, 0];
      usageToday.costUsd = (usageToday.costUsd || 0) + (usage.input * pin + (usage.output + usage.thought) * pout) / 1e6;
      console.log(`  · 批次 ${k + 1}/${batches.length} [${usedModel}]：${((Date.now() - t0) / 1000).toFixed(1)}s，输入 ${usage.input} / 输出 ${usage.output} / 思考 ${usage.thought}`);
    }
    usageToday.input += usage.input;
    usageToday.output += usage.output;
    usageToday.thought += usage.thought;
    usageToday.cached += usage.cached;
    usageToday.calls += dry ? 0 : 1;
    const byI = new Map(results.map((r) => [r.i, r]));
    batch.forEach((it, i) => {
      if (applyResult(it, byI.get(i))) processed.add(it.id);
      else it.attempts++;
    });
  } catch (e) {
    // 只有请求本身的问题（4xx、返回内容解析失败）才计失败次数
    console.warn(`✗ AI 整理失败（${batch.length} 条）：${String(e.message || e).slice(0, 300)}`);
    batch.forEach((it) => it.attempts++);
  }
});
if (modelIdx >= modelChain.length) console.warn('⚠ 所有模型都暂时不可用，剩余条目留在队列，下次运行再处理');
if (budgetHit) console.warn(`⚠ 今日 token 预算（${budget}）已用完，剩余条目下次处理`);
if (timeHit) console.warn(`⚠ 本次 AI 整理已达时长上限（${aiTimeLimit / 60000} 分钟），剩余条目下次处理`);

// 连续失败 3 次的条目：官方来源保留原标题收录，社区来源直接丢弃
for (const it of state.pending) {
  if (processed.has(it.id) || it.attempts < 3) continue;
  if (it.community) state.seen[it.id] = { s: 'drop', t: now };
  else
    applyResult(it, {
      keep: true,
      category: it.categoryHint || 'other',
      vendor: it.vendorHint,
      titleZh: it.title,
      summaryZh: '',
      importance: 2,
    });
  processed.add(it.id);
}
state.pending = state.pending.filter((x) => !processed.has(x.id));

// ---------- 3. 写出数据 ----------
{
  const byId = new Map(feed.items.map((x) => [x.id, x]));
  for (const x of newFeedItems) byId.set(x.id, x);
  const minTime = now - settings.feedMaxDays * DAY;
  feed.items = [...byId.values()]
    .filter((x) => Date.parse(x.publishedAt) >= minTime)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, settings.feedMaxItems);
  if (newFeedItems.length || !feed.updatedAt) feed.updatedAt = nowIso;
  await writeJson(p('site/data/feed.json'), feed);
}

if (Object.keys(statusOut).length) {
  const prev = await readJson(p('site/data/status.json'), { vendors: {} });
  await writeJson(p('site/data/status.json'), { updatedAt: nowIso, vendors: { ...prev.vendors, ...statusOut } });
}

const freshCandidates = newCandidates.filter((c) => !resets.candidates.some((x) => x.id === c.id));
if (freshCandidates.length) {
  if (settings.autoConfirmResets) {
    for (const c of freshCandidates.filter((c) => c.product && c.confidence >= settings.autoConfirmMinConfidence)) {
      c.status = 'confirmed';
      resets.events.push({ product: c.product, at: c.publishedAt, url: c.url, note: c.title, auto: true });
    }
  }
  resets.candidates.push(...freshCandidates);
  await writeJson(p('site/data/resets.json'), resets);
  const md = [
    '检测到疑似"额度重置"的消息，请核对原文后确认或驳回：',
    '',
    ...freshCandidates.map(
      (c) =>
        `- [${c.title}](${c.url})\n  - 产品：\`${c.product || '未识别'}\`，置信度 ${c.confidence}，来源：${c.source}\n  - 证据：${c.evidence}\n  - 确认：\`npm run reset -- confirm ${c.id}\`　驳回：\`npm run reset -- reject ${c.id}\``,
    ),
  ].join('\n');
  await writeFile(p('out/new-candidates.md'), md);
}
if (healthAlerts.length) {
  await writeFile(p('out/health-alerts.md'), ['以下信息源持续抓取失败，可能是网站改版或被限流：', '', ...healthAlerts].join('\n'));
}

// 用量与费用估算（按 settings 里的单价，思考 token 按输出价计）
for (const k of Object.keys(state.usage)) if (now - Date.parse(k) > 62 * DAY) delete state.usage[k];
const month = today.slice(0, 7);
const monthUsage = Object.entries(state.usage)
  .filter(([k]) => k.startsWith(month))
  .reduce(
    (a, [, u]) => ({
      input: a.input + u.input,
      output: a.output + u.output + u.thought,
      calls: a.calls + u.calls,
      cost: a.cost + (u.costUsd || 0), // 每次调用按实际使用的模型单价累计
    }),
    { input: 0, output: 0, calls: 0, cost: 0 },
  );
await writeJson(p('site/data/meta.json'), {
  siteName: settings.siteName,
  updatedAt: nowIso,
  model,
  pending: state.pending.length,
  usageMonth: { input: monthUsage.input, output: monthUsage.output, calls: monthUsage.calls, estCostUsd: Math.round(monthUsage.cost * 100) / 100 },
  sources: allSources
    .filter((s) => !s.disabled)
    .map((s) => ({
      id: s.id,
      name: s.name || s.id,
      ok: (state.sources[s.id]?.failures || 0) === 0,
      lastSuccess: state.sources[s.id]?.lastSuccess || null,
      lastError: state.sources[s.id]?.lastError || null,
    })),
});

// seen 只保留 400 天，避免状态文件无限增长
for (const [k, v] of Object.entries(state.seen)) if (now - v.t > 400 * DAY) delete state.seen[k];
if (dry) {
  // 模拟模式不保存去重状态，否则这些条目会被当成"已处理"，真实运行时被跳过
  console.log('ℹ dry 模式：未保存 state/；site/data 里是模拟数据，调试完请勿提交（git checkout site/data 可还原）');
} else {
  await writeJson(p('state/state.json'), state);
}

console.log(
  `■ 完成：新收录 ${newFeedItems.length} 条，丢弃 ${processed.size - newFeedItems.length} 条，队列剩余 ${state.pending.length} 条，` +
    `疑似重置 ${freshCandidates.length} 条，今日 token 输入 ${usageToday.input} / 输出 ${usageToday.output + usageToday.thought}`,
);
