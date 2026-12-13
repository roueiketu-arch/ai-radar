#!/usr/bin/env node
// 主流程：抓取所有信息源 → 去重 → 新条目交给 AI 整理 → 写入 site/data/*.json
//
// 用法：
//   node scripts/run.mjs                      常规更新（GitHub Actions 每 30 分钟跑一次）
//   node scripts/run.mjs --dry                不调用 AI，用原文模拟结果（本地调试页面用）
//   node scripts/run.mjs --backfill-days=365  回填过去 N 天的历史内容
//   node scripts/run.mjs --model=gemini-3.8-flash   临时换模型
//   node scripts/run.mjs --only=openai-news,hn      只跑指定信息源
import { rm, mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { FETCHERS, fetchArticleText } from './lib/sources.mjs';
import { enrichBatch, mockEnrich, VENDORS, CATEGORIES, providerOf, callJsonWithFallback } from './lib/enrich.mjs';
import { buildDigest, beijingWeekStart, WEEK } from './lib/digest.mjs';
import { findGroups, judgeGroups, applyMerges } from './lib/dedupe.mjs';
import { updateHot } from './lib/hot.mjs';
import { p, readJson, writeJson, loadDotEnv, parseArgs, mapLimit, sha, dayKey, sleep, DAY } from './lib/util.mjs';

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
state.migrations ??= {};
// 一次性：收录规则改为"带新功能的小版本也收录"后，把最近 7 天被丢掉的版本更新放回去，按新规则重新判断
if (!state.migrations.requeueReleases20261213) {
  const RELEASE_SRC = /^(claude-code-releases|codex-releases|gemini-cli-releases):/;
  let n = 0;
  for (const [k, v] of Object.entries(state.seen)) {
    if (RELEASE_SRC.test(k) && v.s === 'drop' && Date.now() - v.t < 7 * 86400000) { delete state.seen[k]; n++; }
  }
  state.migrations.requeueReleases20261213 = new Date().toISOString();
  if (n) console.log(`… 重新判断最近被丢掉的 ${n} 个版本更新`);
}
const feed = await readJson(p('site/data/feed.json'), { items: [] });
const resets = await readJson(p('site/data/resets.json'));

// 完整归档（site/data/archive/YYYY-MM.json）是所有条目的主存储；feed.json 只是其中近 N 天的一份
const ARCHIVE_DIR = p('site/data/archive');
const archiveRaw = new Map(); // 月份 → 文件原文，写回时用来判断有没有变化
let master = [];
for (const f of (await readdir(ARCHIVE_DIR).catch(() => [])).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort()) {
  const txt = await readFile(p('site/data/archive', f), 'utf8');
  archiveRaw.set(f.slice(0, 7), txt);
  master.push(...JSON.parse(txt).items);
}
if (!master.length && feed.items.length) {
  master = feed.items; // 第一次：从原来的 feed.json 建立归档
  console.log(`… 首次建立完整归档：从 feed.json 导入 ${master.length} 条`);
}

// 分类迁移（一次性）：旧版的 tip / other 并入"官方动态"；标题明显是额度、价格的改归"额度与价格"
if ((feed.schema || 1) < 2) {
  const quotaRe = /额度|限额|速率限制|配额|定价|降价|涨价|套餐|免费层|rate limit|pricing/i;
  let moved = 0;
  for (const x of master) {
    if (x.category === 'tip' || x.category === 'other') { x.category = 'statement'; moved++; }
    if ((x.category === 'feature' || x.category === 'statement') && quotaRe.test(x.title)) { x.category = 'quota'; moved++; }
  }
  feed.schema = 2;
  console.log(`… 分类迁移：调整 ${moved} 条`);
}

const backfillDays = Number(args['backfill-days'] ?? process.env.BACKFILL_DAYS ?? 0) || 0;
const model = (args.model && args.model !== true ? args.model : process.env.MODEL_OVERRIDE) || settings.model;
const levelFor = (m) => settings.thinkingLevel[m] ?? settings.thinkingLevel.default;
const thinkingLevel = levelFor(model);
// 主模型拥堵（503/429）时依次换用备用模型
const keys = { gemini: process.env.GEMINI_API_KEY, deepseek: process.env.DEEPSEEK_API_KEY };
// 只保留配了 key 的服务商的模型（例如没设 DEEPSEEK_API_KEY 时，DeepSeek 备用自动跳过）
const modelChain = [model, ...(settings.fallbackModels || []).filter((m) => m !== model)].filter((m) => keys[providerOf(m)]);
const apiKey = keys.gemini || keys.deepseek;
const dry = !!args.dry;
const only = typeof args.only === 'string' ? new Set(args.only.split(',')) : null;
const sources = allSources.filter((s) => !s.disabled && (!only || only.has(s.id)));

await rm(p('out'), { recursive: true, force: true });
await mkdir(p('out'), { recursive: true });

console.log(`▶ ${nowIso} 模型=${model}（思考=${thinkingLevel}） 回填=${backfillDays}天 ${dry ? '[dry 模拟]' : ''}`);
if (!apiKey && !dry) console.warn('⚠ 未设置 GEMINI_API_KEY / DEEPSEEK_API_KEY：只抓取、不整理，新条目会留在队列里等下次处理');
else if (!dry) console.log(`  可用模型顺序：${modelChain.join(' → ')}`);

// ---------- 1. 抓取 ----------
const statusOut = {};
const healthAlerts = [];
const queuedNow = [];
const resetEventsIn = [];
const articleSources = new Set(allSources.filter((s) => s.fetchArticle).map((s) => s.id));
const resetSources = new Set(allSources.filter((s) => s.detectResets).map((s) => s.id));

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
    // 同一厂商可以有多个状态源（例如 Google 的 Cloud + Workspace），合并成一张卡片
    // fetchedAt：这家这次成功同步的时间，网页据此判断数据是否过期
    const v = (statusOut[src.vendor] ??= { name: src.vendorLabel || src.name, page: src.page, items: [], filtered: false, fetchedAt: nowIso });
    if (src.page && !v.page) v.page = src.page;
    if (src.filter) v.filtered = true;
    v.items.push(...items);
    console.log(`✓ ${src.id}: ${items.length} 条状态`);
    // 故障记录也进入动态流（分类：服务状态），交给 AI 写中文标题和摘要
    items = items
      .filter((x) => x.publishedAt)
      .map((x) => ({
        id: `status:${sha(x.url || `${x.title}|${x.publishedAt}`)}`,
        sourceId: src.id,
        vendorHint: src.vendor,
        categoryHint: 'status',
        title: x.title,
        url: x.url || src.page,
        publishedAt: x.publishedAt,
        text: `${src.name}：${x.title}（${x.resolved ? '已恢复' : '处理中'}）`,
        community: false,
      }));
  }

  if (src.type.startsWith('reset-tracker')) { // claude-resets.com（数据接口）和 codex-resets.com（网页）
    resetEventsIn.push(...items);
    console.log(`✓ ${src.id}: ${items.length} 条重置记录`);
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

// 官方博客的 RSS 往往只有一句简介：对新入队的条目抓一次正文，AI 才能写出具体内容
{
  const queuedSet = new Set(queuedNow);
  const need = state.pending.filter((it) => queuedSet.has(it.id) && articleSources.has(it.sourceId) && !it.articleFetched && it.url);
  if (need.length) {
    let ok = 0;
    await mapLimit(need, 6, async (it) => {
      const body = await fetchArticleText(it.url);
      it.articleFetched = true;
      if (body.length > (it.text || '').length) {
        it.text = it.text && !body.includes(it.text.slice(0, 40)) ? `${it.text}\n${body}` : body;
        ok++;
      }
    });
    console.log(`… 抓取正文 ${ok}/${need.length} 篇`);
  }
}

// ---------- 额度重置：同步追踪站的记录 ----------
let newResetEvents = [];
{
  const productIds = new Set(resets.products.map((x) => x.id));
  const known = new Set(resets.events.flatMap((e) => [e.trackerId, e.url, ...(e.alsoIds || [])]).filter(Boolean));
  const GAP = 12 * 3600 * 1000; // 同一产品 12 小时内的多条公告视为同一次重置
  for (const e of resetEventsIn.sort((a, b) => a.at.localeCompare(b.at))) {
    if (!productIds.has(e.product)) continue;
    // 同一条帖子已经有记录、但缺原话（比如由不带原话的备用源先收录）：用这次的原话补上
    const same = resets.events.find((x) => x.product === e.product && (x.trackerId === e.trackerId || (e.url && x.url === e.url) || x.alsoIds?.includes(e.trackerId)));
    // 已有记录缺的字段，从这次的来源补上（原话、范围、类型、领取截止时间）
    if (same) for (const k of ['note', 'scope', 'type', 'usableUntil']) if (!same[k] && e[k]) same[k] = e[k];
    if (known.has(e.trackerId) || (e.url && known.has(e.url))) continue;
    const t = Date.parse(e.at);
    const near = resets.events.find((x) => x.product === e.product && Math.abs(Date.parse(x.at) - t) < GAP);
    known.add(e.trackerId);
    if (near) {
      (near.alsoIds ??= []).push(e.trackerId); // 记下来，避免下次重复判断
      continue;
    }
    resets.events.push(e);
    newResetEvents.push(e);
  }
  resets.events.sort((a, b) => b.at.localeCompare(a.at));
  if (newResetEvents.length) {
    console.log(`✓ 新增额度重置记录 ${newResetEvents.length} 条`);
    // 工作流看到这个文件会立即触发发布，让新的重置尽快上线
    await writeFile(p('out/new-resets.md'), newResetEvents.map((e) => `- ${e.product} ${e.at} ${e.url}`).join('\n'));
  }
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
    category: CATEGORIES.includes(r.category) ? r.category : it.categoryHint || 'other', // DeepSeek 不强制 schema，这里兜底
    title: r.titleZh || it.title,
    summary: r.summaryZh || '',
    originalTitle: it.title,
    url: it.url,
    publishedAt: it.publishedAt || nowIso,
    importance: Math.min(5, Math.max(1, r.importance || 3)),
    community: !!it.community,
  });
  const q = r.quotaReset;
  // 只在可能发布重置公告的来源里识别（sources.json 里标了 detectResets 的）；更新日志里的 "reset" 多半是功能或 bug
  if (q?.isReset && resetSources.has(it.sourceId) && q.confidence >= settings.resetCandidateMinConfidence) {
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

const canCallAi = dry || modelChain.length > 0;
const work = canCallAi ? state.pending.slice(0, maxItems) : [];
const batches = [];
for (let i = 0; i < work.length; i += settings.batchSize) batches.push(work.slice(i, i + settings.batchSize));

const processed = new Set();
let budgetHit = false;
let timeHit = false;
let modelIdx = 0;
const aiStart = Date.now();
const aiTimeLimit = (backfillDays ? settings.aiMinutesPerRunBackfill : settings.aiMinutesPerRun) * 60_000;
// 硬性截止：时长上限之后最多再给在途请求 2 分钟，之后无论如何都停下来保存
const hardDeadline = aiStart + aiTimeLimit + 2 * 60_000;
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
      if (!usedModel) {
        // 所有模型都拥堵：时间够就冷却 1 分钟后从主模型重新试；不够就留在队列等下次（不计失败次数）
        if (Date.now() - aiStart + 90_000 > aiTimeLimit) return;
        await sleep(60_000);
        if (!modelChain[modelIdx]) {
          modelIdx = 0;
          console.warn(`… 冷却结束，重新尝试 ${modelChain[0]}`);
        }
        continue;
      }
      try {
        res = await enrichBatch(batch, { apiKey: keys[providerOf(usedModel)], model: usedModel, thinkingLevel: levelFor(usedModel), products, deadline: hardDeadline });
      } catch (e) {
        if (e.deadline) {
          timeHit = true;
          return; // 到截止时间：这批留在队列，下次再处理
        }
        // 拥堵（503/429）或模型已下线（404）：换下一个模型，不算条目失败
        if (!e.transient && !e.modelUnavailable) throw e;
        if (modelChain[modelIdx] === usedModel) {
          modelIdx++;
          console.warn(`⚠ ${usedModel} ${e.modelUnavailable ? '不可用（已下线或无权限）' : '暂时拥堵'}${modelChain[modelIdx] ? `，改用 ${modelChain[modelIdx]}` : '，备用模型也已用完'}`);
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

// 单次 AI 调用（带备用模型），去重和周刊都用它；自动记入用量和费用
const aiCall = async ({ system, input, schema }) => {
  const r = await callJsonWithFallback({ chain: modelChain, keys, levelFor, system, input, schema, deadline: Date.now() + 4 * 60_000 });
  const [pin, pout] = settings.pricesPerMillionUsd[r.model] || [0, 0];
  usageToday.input += r.usage.input;
  usageToday.output += r.usage.output;
  usageToday.thought += r.usage.thought;
  usageToday.calls += 1;
  usageToday.costUsd = (usageToday.costUsd || 0) + (r.usage.input * pin + (r.usage.output + r.usage.thought) * pout) / 1e6;
  return r;
};

// ---------- 3. 写出数据 ----------
{
  // 在完整归档上合并新条目、去重；不再按条数或天数删除旧条目（日期归档页要长期可访问）
  const byId = new Map(master.map((x) => [x.id, x]));
  for (const x of newFeedItems) byId.set(x.id, x);
  feed.items = [...byId.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

  // 跨信息源合并同一件事（官方博客 + OpenRouter 上架 + 更新日志……）：规则粗筛候选，AI 判断，保留最官方的一条
  const { groups, clean } = findGroups(feed.items);
  for (const x of clean) x.dd = 1; // 没有任何候选，不用问 AI
  if (groups.length && !dry && modelChain.length && !budgetHit) {
    const todo = groups.slice(0, settings.dedupeMaxGroupsPerRun ?? 90);
    const pairs = [];
    for (let i = 0; i < todo.length; i += 15) {
      const chunk = todo.slice(i, i + 15);
      try {
        for (const [a, b] of await judgeGroups(chunk, aiCall)) pairs.push([a, b]);
        chunk.forEach((g) => { g.item.dd = 1; });
      } catch (e) {
        console.warn(`⚠ 去重判断失败，下次再试：${String(e.message || e).slice(0, 200)}`);
        break;
      }
    }
    const r = applyMerges(feed.items, pairs);
    feed.items = r.items;
    console.log(`… 去重：检查 ${todo.length} 组候选，合并 ${r.merged} 条重复${groups.length > todo.length ? `（还有 ${groups.length - todo.length} 组下次检查）` : ''}`);
  }
  master = feed.items;

  // 完整归档：按月份写进 site/data/archive/YYYY-MM.json，永不因为数量或时间删除（日期归档页、RSS 用它）
  const byMonth = new Map([...archiveRaw.keys()].map((m) => [m, []])); // 整月都被合并掉的也要写空文件
  for (const x of master) {
    const m = x.publishedAt.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(x);
  }
  let monthsWritten = 0;
  for (const [m, its] of byMonth) {
    const txt = JSON.stringify({ month: m, items: its }, null, 2) + '\n';
    if (archiveRaw.get(m) === txt) continue;
    await mkdir(ARCHIVE_DIR, { recursive: true });
    await writeFile(p('site/data/archive', `${m}.json`), txt);
    monthsWritten++;
  }
  if (monthsWritten) console.log(`… 归档：更新 ${monthsWritten} 个月份文件，共 ${master.length} 条`);

  // feed.json 只放近 feedDays 天（网页加载用，体积小）；起点按北京时间整天算，一天只变一次
  const days = settings.feedDays ?? 60;
  const since = Math.floor((now + 8 * 3600e3) / DAY) * DAY - 8 * 3600e3 - days * DAY;
  feed.items = master.filter((x) => Date.parse(x.publishedAt) >= since);
  feed.since = new Date(since).toISOString();
  feed.days = days;
  feed.total = master.length;
  if (newFeedItems.length || !feed.updatedAt) feed.updatedAt = nowIso;
  await writeJson(p('site/data/feed.json'), feed);
}

// ---------- 3b. 社区热议 ----------
// Hacker News / V2EX / GitHub 趋势 / Hugging Face 里和 AI 相关的热门内容；每次重抓刷新热度，AI 只整理新条目
if (!only && settings.hot?.enabled !== false) {
  try {
    const cache = await readJson(p('state/hot-cache.json'), {});
    const r = await updateHot({ now, ai: !dry && modelChain.length && !budgetHit ? aiCall : null, cache, maxItems: settings.hot?.maxItems || 40 });
    await writeJson(p('site/data/hot.json'), { ...r.hot, homeCount: settings.hot?.homeCount || 5 });
    if (!dry) await writeJson(p('state/hot-cache.json'), r.cache);
  } catch (e) {
    console.warn(`⚠ 社区热议更新失败，保留上次的：${String(e.message || e).slice(0, 200)}`);
  }
}

// ---------- 4. 周刊精选 ----------
// 近 7 天滚动精选（首页右栏，12 小时更新一次）+ 每周一期（周一生成上一周）
if (!only) {
  const ai = !dry && modelChain.length && !budgetHit ? aiCall : null;

  const digestPath = p('site/data/digest.json');
  const prevDigest = await readJson(digestPath, null);
  if (dry || !prevDigest || now - Date.parse(prevDigest.generatedAt) > 12 * 3600 * 1000) {
    const d = await buildDigest({ items: master, start: now - WEEK, end: now, ai });
    if (d) {
      await writeJson(digestPath, d);
      console.log(`✓ 近 7 天精选：${d.items.length} 条（${d.model || '按重要程度兜底'}）`);
    }
  }

  const thisWeek = beijingWeekStart(now);
  const lastWeekStart = thisWeek.ts - WEEK;
  const lastWeek = new Date(lastWeekStart + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const indexPath = p('site/data/weekly/index.json');
  const weeklyIndex = await readJson(indexPath, { issues: [] });
  if (!weeklyIndex.issues.some((x) => x.week === lastWeek)) {
    const d = await buildDigest({ items: master, start: lastWeekStart, end: thisWeek.ts, ai });
    if (d) {
      const issue = weeklyIndex.issues.length + 1;
      await writeJson(p('site/data/weekly', `${lastWeek}.json`), { ...d, issue, week: lastWeek });
      weeklyIndex.issues.unshift({ issue, week: lastWeek, lead: d.items[0]?.title || '', count: d.total });
      await writeJson(indexPath, weeklyIndex);
      console.log(`✓ 周刊第 ${issue} 期（${lastWeek} 那一周）已生成`);
    }
  }
}

if (Object.keys(statusOut).length) {
  for (const v of Object.values(statusOut)) {
    // 保留最近 30 天（状态页要画 30 天的故障柱），最多 40 条
    v.items = v.items
      .filter((x) => x.publishedAt && now - Date.parse(x.publishedAt) <= 30 * DAY)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      .slice(0, 40);
  }
  const prev = await readJson(p('site/data/status.json'), { vendors: {} });
  await writeJson(p('site/data/status.json'), { updatedAt: nowIso, vendors: { ...prev.vendors, ...statusOut } });
}

// AI 识别出的疑似重置：如果追踪站已有同产品 ±24 小时内的记录，就不再重复提醒
const coveredByTracker = (c) =>
  c.product && resets.events.some((e) => e.product === c.product && Math.abs(Date.parse(e.at) - Date.parse(c.publishedAt)) < DAY);
const freshCandidates = newCandidates.filter((c) => !resets.candidates.some((x) => x.id === c.id) && !coveredByTracker(c));
if (freshCandidates.length) {
  if (settings.autoConfirmResets) {
    for (const c of freshCandidates.filter((c) => c.product && c.confidence >= settings.autoConfirmMinConfidence)) {
      c.status = 'confirmed';
      resets.events.push({ product: c.product, at: c.publishedAt, url: c.url, note: c.title, auto: true });
    }
  }
  resets.candidates.push(...freshCandidates);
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
await writeJson(p('site/data/resets.json'), resets);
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
