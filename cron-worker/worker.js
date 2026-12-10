// Cloudflare Worker：每 30 分钟触发一次 GitHub Actions 的 update 工作流
// （GitHub 自带的定时任务不可靠，经常延迟或不触发，所以用 Cloudflare 的定时器代替）
//
// 部署方法见 README「Cloudflare 定时器」一节。需要一个密钥：
//   GH_TOKEN：GitHub fine-grained token，只授权 ai-radar 仓库，权限 Actions: Read and write
const OWNER = 'roueiketu-arch';
const REPO = 'ai-radar';
const WORKFLOW = 'update.yml';

export default {
  // 定时触发（在 Worker 的"触发事件"里配置 Cron：17,47 * * * *）
  async scheduled(event, env, ctx) {
    ctx.waitUntil(dispatch(env));
  },
  // 直接访问 Worker 网址时只显示说明，不会触发任何东西
  async fetch() {
    return new Response('ai-radar 定时器：每 30 分钟触发一次 GitHub Actions 更新。', {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  },
};

async function dispatch(env) {
  if (!env.GH_TOKEN) {
    console.log('缺少 GH_TOKEN 密钥，未触发');
    return;
  }
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'ai-radar-cron-worker',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  // 成功返回 204；失败时把原因打到 Worker 日志里（Cloudflare 后台 → 该 Worker → 日志）
  console.log(res.status === 204 ? '已触发 update 工作流' : `触发失败 HTTP ${res.status}: ${await res.text()}`);
}
