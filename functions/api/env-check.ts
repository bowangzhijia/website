/**
 * 临时诊断：看运行时能读到哪些环境变量（只回布尔值，不泄露任何值）。
 * 用来判断 Cloudflare 的变量到底绑到哪个环境上了。验完删。
 */

interface Env {
  SZSE_PROXY_KEY?: string;
  ZSE_PROXY_KEY?: string;
  GH_TOKEN?: string;
  SITE_PASSWORD?: string;
  CLOUDFLARE_API_TOKEN?: string;
}

export const onRequestGet = async ({ env }: { env: Env }): Promise<Response> => {
  const all = env as unknown as Record<string, unknown>;
  const flags = {
    SZSE_PROXY_KEY: Boolean(env.SZSE_PROXY_KEY),
    ZSE_PROXY_KEY: Boolean(env.ZSE_PROXY_KEY),
    GH_TOKEN: Boolean(env.GH_TOKEN),
    SITE_PASSWORD: Boolean(env.SITE_PASSWORD),
    // 真实存在的变量名（只列名字不列值）：名字打错、带空格时一眼能看出来
    keys: Object.keys(all).filter((k) => /PROXY|SZSE|GH|PASSWORD|TOKEN/i.test(k)).sort(),
  };

  return new Response(JSON.stringify(flags, null, 2), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
};
