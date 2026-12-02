/**
 * 手动触发一次份额抓取。
 *
 * 干什么：调 GitHub Actions 的 workflow_dispatch，让 etf-share.yml 立刻跑一轮
 * （抓数据 → 出榜单 → 重算沪深300追踪表 → 构建 → 部署）。
 *
 * 为什么必须校验口令：
 *   /api/* 不在 _middleware.ts 的拦截范围里（那里只挡了页面和数据文件），
 *   这个接口又能触发 GitHub Actions，不校验就等于给全网开了个按钮，
 *   被人刷起来会一直排队、一直构建。
 *
 * 需要的环境变量：GH_TOKEN —— 细粒度 PAT，只给本仓库、只勾 Actions: write。
 * 没配就返回 500 并说明原因，不要静默失败。
 */

import { isUnlocked, type Env as AuthEnv } from '../_lib/auth';

interface Env extends AuthEnv {
  GH_TOKEN?: string;
}

interface Ctx {
  request: Request;
  env: Env;
}

const REPO = 'bowangzhijia/website';
const WORKFLOW = 'etf-share.yml';
/** 冷却时间：刚跑过就别再触发，Actions 排队也白等 */
const COOLDOWN_MS = 3 * 60 * 1000;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });

export const onRequestPost = async (ctx: Ctx): Promise<Response> => {
  const { request, env } = ctx;

  if (!env.GH_TOKEN) {
    return json({ ok: false, error: '服务端还没配 GH_TOKEN（Cloudflare 环境变量）' }, 500);
  }

  if (!(await isUnlocked(request, env))) {
    return json({ ok: false, error: '口令已过期，请重新输入' }, 401);
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${env.GH_TOKEN}`,
    'User-Agent': 'bw-refresh-button',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  // 冷却：看一眼最近一次运行时间
  try {
    const r = await fetch(
      `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=1`,
      { headers }
    );
    if (r.ok) {
      const j = (await r.json()) as { workflow_runs?: { created_at: string }[] };
      const last = j.workflow_runs?.[0];
      const age = last ? Date.now() - Date.parse(last.created_at) : Number.POSITIVE_INFINITY;
      if (age < COOLDOWN_MS) {
        return json({ ok: false, error: '刚触发过，等两分钟再点' }, 429);
      }
    }
  } catch {
    /* 查不到就继续，不因为冷却检查失败挡住触发 */
  }

  const res = await fetch(
    `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
    {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ ref: 'main' }),
    }
  );

  if (res.status !== 204) {
    const detail = (await res.text()).slice(0, 200);
    return json({ ok: false, error: `GitHub 返回 ${res.status}：${detail}` }, 502);
  }

  return json({ ok: true, message: '已触发，1~3 分钟后刷新看结果' });
};

export const onRequestGet = (): Response => json({ ok: false, error: '只支持 POST' }, 405);
