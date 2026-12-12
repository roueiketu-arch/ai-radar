# AI 星志（AI STARLOG）

网站：https://aistarlog.com（Cloudflare Pages 项目 ai-radar，原地址 ai-radar-4cd.pages.dev 会自动跳转过来）

聚合各大 AI 厂商的**新模型发布、新功能、官方动态、使用技巧**，并给 **Claude / Codex / Gemini 的全员额度重置**计时：显示"距上次重置多久"、平均间隔和历史记录。重置记录自动同步自 [claude-resets.com](https://claude-resets.com)（它汇总了官方人员在 X 上的公告），每条都链接原帖。

全部跑在免费服务上，唯一的花费是 Gemini API（用 Google AI Pro 每月送的 $10 赠金就够）。

## 怎么运转

```
GitHub Actions（每 30 分钟）
  └─ scripts/run.mjs
       1. 抓取 config/sources.json 里的信息源（RSS、GitHub Releases、OpenRouter、Hugging Face、更新日志页、HN、状态页）
       2. 用"链接 + 内容"去重，只有新条目进入队列
       3. 新条目按 8 条一批交给 Gemini：筛选、分类、写中文标题和摘要、识别"额度重置"
       4. 写入 site/data/*.json 并提交到仓库
       5. 发现疑似额度重置 / 信息源连续失败 → 自动开 GitHub issue 提醒你

GitHub Actions（每 2 小时，有变化才发布）
  └─ 把 site/ 发布到 Cloudflare Pages → https://<项目名>.pages.dev
```

网页是纯静态的（HTML + 原生 JS），倒计时和"距上次多久"都在浏览器里实时计算。

## 你需要做的（一次性，约 15 分钟）

### 1. Gemini API key
1. 打开 [Google AI Studio → API 密钥](https://aistudio.google.com/apikey)
2. 在**已绑定结算账号的那个项目**下创建 key（这样才会用到赠金，并且数据不会被拿去训练）
3. 先复制下来，第 4 步要用。**不要发给任何人，也不要写进代码**

### 2. GitHub 仓库
新建一个**公开**仓库（公开仓库的 Actions 免费且不限时长），把本文件夹推上去：

```bash
git init -b main
git add .
git commit -m "init"
git remote add origin https://github.com/<你的用户名>/ai-radar.git
git push -u origin main
```

### 3. Cloudflare
1. 注册 / 登录 [Cloudflare](https://dash.cloudflare.com)
2. 首页右侧（或任意域名页右下角）找到 **Account ID**，复制
3. 右上角头像 → My Profile → API Tokens → Create Token → Create Custom Token
   - 权限：**Account → Cloudflare Pages → Edit**
   - 创建后复制 token（只显示一次）

### 4. 把密钥填进 GitHub
仓库页面 → Settings → Secrets and variables → Actions：

| 类型 | 名称 | 值 |
|---|---|---|
| Secret | `GEMINI_API_KEY` | 第 1 步的 key |
| Secret | `CLOUDFLARE_API_TOKEN` | 第 3 步的 token |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | 第 3 步的 Account ID |
| Variable | `CF_PAGES_PROJECT` | 项目名，决定网址 `<项目名>.pages.dev`。如果这个子域名已被别人占用，Cloudflare 会自动加后缀（本站就是 `ai-radar-4cd.pages.dev`），实际网址以 deploy 日志里的 "Successfully created" 那一行为准 |

### 5. 第一次运行
1. 仓库 → Actions → **update** → Run workflow
   - 想先补历史（推荐 12 月 31 日前做，3.8 Flash 年底前是半价）：回填天数填 `365`，模型填 `gemini-3.8-flash`，大约几美元
   - 不回填就直接运行，会收录最近 10 天的内容
2. 跑完后：Actions → **deploy** → Run workflow
3. 打开 `https://<项目名>.pages.dev`

之后全自动：每 30 分钟抓取，每 2 小时发布。

### 6. 建议：设个预算提醒
Google Cloud 控制台 → 结算 → 预算和提醒 → 每月 $10 时发邮件。程序如果出 bug（比如去重失效），会先悄悄消耗赠金，有提醒才能及时发现。

## 日常维护

**收到"疑似额度重置待确认"的 issue 时**：点开原文核对，然后二选一——
- 在 GitHub 网页上直接编辑 `site/data/resets.json`：把那条候选的 `status` 改成 `confirmed`，并在 `events` 里加一条记录
- 或者在本地运行命令后推送：

```bash
npm run reset -- confirm <候选ID>
```

```bash
npm run reset -- reject <候选ID>
```

**重置记录一般不用管**：每 30 分钟会从 claude-resets.com 同步一次（每家另有一个备用来源：Codex 用 codex-resets.com，Claude 用 claudereset.org，Gemini 用 gemini-resets.com。谁先收录就用谁的，同一条公告不会重复）。只有它漏掉、而你自己看到了重置消息时，才需要手动补记：

```bash
npm run reset -- add codex 2026-12-01T10:00:00+08:00 https://x.com/... 备注
```

```bash
npm run reset -- list
```

推送后网站会立即重新发布。

**收到"数据源异常"的 issue**：通常是对方网站改版或限流。不处理也不影响其他信息源；想修就改 `config/sources.json` 里对应的配置，或者加 `"disabled": true` 停用它。

## Cloudflare 定时器（让更新按时跑）

GitHub 自带的定时任务经常延迟、甚至一直不触发，所以由 Cloudflare Worker 每 30 分钟调用一次 GitHub 接口来启动 `update` 工作流；`update` 有新数据时会自己触发 `deploy`。代码在 `cron-worker/worker.js`。

1. GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token：只选 `ai-radar` 仓库，权限 **Actions: Read and write**
2. Cloudflare → Workers 和 Pages → 创建 → Worker，名字 `ai-radar-cron`，部署后"编辑代码"，粘贴 `cron-worker/worker.js` 全部内容并部署
3. 该 Worker → 设置 → 变量和机密 → 添加**机密** `GH_TOKEN`，值为第 1 步的 token
4. 该 Worker → 设置 → 触发事件 → 添加 Cron 触发器：`17,47 * * * *`

token 到期前 GitHub 会发邮件提醒，届时重新生成并更新第 3 步的机密即可。

## 页面结构

| 页面 | 内容 |
|---|---|
| `/` 今日 | 头条（近 36 小时最重要的一条）、近 14 天动态量示波器、额度 / 状态 / 七天动态横带、按五类筛选的动态列表、本周值得关注、趋势速览、活跃厂商 |
| `/radar/` 雷达 | 近 7 天动态的雷达图，点光点看详情 |
| `/reset/` 额度 | Claude / Codex / Gemini 重置计时卡片，及各产品的完整记录页 |
| `/status/` 状态 | 各家官方状态页近 30 天的故障 |
| `/weekly/` 周刊 | 每周一 AI 挑出上一周最值得关注的 5 条；首页右栏是近 7 天的滚动精选（每 12 小时更新） |
| `/news/` 归档 | 按日期浏览 |

动态分五类：**模型发布、功能更新、额度与价格、官方动态、服务状态**（状态页的故障也会进入动态流）。搜索：任意页面按 `⌘K` / `Ctrl+K` 或 `/`。

## 数据存放

- `site/data/archive/YYYY-MM.json`：全部动态的完整归档，按月份存放，永不因为数量或时间删除（按日期归档页、RSS、sitemap 用它）
- `site/data/feed.json`：只放近 `feedDays`（默认 60）天的动态，给网页加载，体积小
- 同一件事被多个来源报道时会合并成一条（官方来源为主，其余显示为"也见于"）

## Telegram 推送

新的全员额度重置、以及网站上标"重要"的动态，会推送到 Telegram 频道（`scripts/notify.mjs`，每次更新后运行）。

- 配置：仓库 Settings → Secrets and variables → Actions，Secret 加 `TELEGRAM_BOT_TOKEN`，Variable 加 `TELEGRAM_CHAT_ID`（如 `@频道用户名`）。没配置就自动跳过。
- 第一次运行只记下现有内容，不发消息；之后只推送 48 小时内的新内容，每次最多 6 条（`config/settings.json` 的 `notify` 可调）。
- 测试：Actions → update → Run workflow，勾选"只给 Telegram 频道发一条测试消息"。
- 本地预览：`node scripts/notify.mjs --preview`（只打印，不发送）。

## 改网站名

网站名、英文名、标语都在 `config/settings.json`：`siteName`（中文名，页面标题和顶栏）、`siteNameEn`（英文名，顶栏小字）、`siteTagline`（标语，页脚、关于页和分享描述）。改完推送即可，所有页面、RSS 会跟着变。另外两处是图片，需要单独换：`site/favicon.svg`（图标）和 `site/og.png`（分享卡片图）。

## 发布时自动生成的内容（scripts/build.mjs）

发布前会把 `site/` 复制到 `dist/`，再用最新数据生成：

- 预渲染的首页（搜索引擎不执行 JS 也能看到内容）
- 额度重置专题页：`/reset/claude/`、`/reset/codex/`、`/reset/gemini/`
- 每日归档：`/news/` 和 `/news/2026-12-10/` 这样的日期页
- 关于页 `/about/`（含联系方式）、404 页
- `rss.xml`（动态）、`resets.xml`（全员重置）、`sitemap.xml`、`robots.txt`、`llms.txt`
- 分享卡片图 `site/og.png` 是静态图片，想改设计就替换这个文件

本地看效果：`npm run preview`，然后打开 http://localhost:8787

## 联系方式与访问统计

- **联系方式**：`config/settings.json` 的 `contact`，填了的才会显示在页脚和关于页（GitHub、邮箱、X、Telegram）。邮箱建议用专门的别名，不要用私人邮箱
- **访问统计**：Cloudflare 后台 → Workers 和 Pages → ai-radar → 指标（Metrics）→ 启用 Web Analytics，不用改代码。如果那里启用不了，就在 Cloudflare 的 Web Analytics 页面添加站点，把拿到的 token 填进 `config/settings.json` 的 `analytics.cloudflareToken`

## 常改的配置

| 想改什么 | 改哪里 |
|---|---|
| 加 / 删信息源 | `config/sources.json` |
| 加一个要计时的额度产品 | `site/data/resets.json` 的 `products`（`kind` 填 `adhoc` 或 `scheduled`） |
| 换模型、备用模型顺序、每日 token 上限、每次最多处理几条 | `config/settings.json`（`model`、`fallbackModels`） |
| 网站名 | `config/settings.json` 的 `siteName`，以及 `site/index.html` 的标题 |
| AI 的筛选和写作规则 | `scripts/lib/enrich.mjs` 里的提示词 |

费用保护：`dailyTokenBudget`（默认每天 200 万 token）用完就停，剩下的条目下次再处理；队列最多积压 600 条。页面底部会显示本月估算费用。

## 本地调试

```bash
npm run update:dry
```

```bash
npm run dev
```

`update:dry` 不调用 AI，用原文代替摘要，方便看页面效果；它不会保存去重状态，但会改写 `site/data/`，**调试完别提交**（`git checkout site/data` 可还原）。

想在本地用真实 AI 跑一次：把 `.env.example` 复制成 `.env`，填入你的 key，然后：

```bash
npm run update -- --only=openai-news --max-llm=8
```

## 已知限制

- **官方人员在 X 上的发言没有直接接入**（X 的接口收费且不稳定）。额度重置靠 claude-resets.com 的汇总数据（三家各有一个备用来源；其中 codex-resets.com 没有数据接口，是解析网页的。任何一个来源解析不出数据都会触发"数据源异常"提醒）；如果这个第三方站点停更或改版，会收到"数据源异常"提醒，届时需要手动补记或换数据源。
- Google 没有专门的 Gemini 故障订阅，服务状态里的 Google 卡片是从 Google Cloud / Workspace 状态订阅中筛出的 Gemini 相关故障，可能不全，卡片上附了 AI Studio 官方状态页链接。
- Reddit 屏蔽了自动抓取，没有接入。
- Anthropic 新闻页没有 RSS，是解析网页抓的；对方改版后可能失效，届时会收到异常提醒。
- 中文摘要由 AI 生成，可能有误，页面上已注明以原文为准。
