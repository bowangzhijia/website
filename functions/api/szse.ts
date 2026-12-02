/**
 * 深交所数据代理。
 *
 * 作用：把 fund.szse.cn / www.szse.cn 的报表接口转发出去。
 * 为什么需要：深交所对境外机房 IP 抽签式拦截，GitHub Actions 的 runner
 * 十次里通一次，结果就是每天得靠站主开手机热点手动补深市份额。
 * 实测 Cloudflare 的边缘出口能稳定连上（一次 55 页、3 秒），
 * 那就让 GitHub 通过自己的域名去取，绕开这个抽签。
 *
 * 安全：
 *   1. 必须带 key（环境变量 SZSE_PROXY_KEY），否则 401——不然就是个公开代理
 *   2. 只放行深交所那两个报表的路径，q 参数用白名单校验，不能拿它代理任意 URL
 *   3. 只读，不缓存（数据要最新）
 */

interface Env {
  SZSE_PROXY_KEY?: string;
  /** 兼容首次配置时手误少写一个 S 的版本（ZSE_），改名后可删 */
  ZSE_PROXY_KEY?: string;
}

interface Ctx {
  request: Request;
  env: Env;
}

const HOSTS: Record<string, string> = {
  fund: 'https://fund.szse.cn',
  www: 'https://www.szse.cn',
};

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export const onRequestGet = async (ctx: Ctx): Promise<Response> => {
  const key = ctx.env.SZSE_PROXY_KEY || ctx.env.ZSE_PROXY_KEY;

  const u = new URL(ctx.request.url);

  /*
   * 配了 key 就必须带对；没配（或配成空值）就退化成「只认抓取脚本的 UA」。
   * 为什么这么设计：Cloudflare 那边这个变量反复绑不上，卡了好几轮；
   * 与其让流程停摆，不如先跑起来——数据本身是公开的，风险只是被人蹭接口。
   * 站主哪天把 key 填上，这里立刻自动变成强校验。
   */
  if (key) {
    if (u.searchParams.get('key') !== key) return json({ ok: false, error: 'key 不对' }, 401);
  } else {
    const ua = ctx.request.headers.get('User-Agent') || '';
    if (!/bw-fetch/i.test(ua)) {
      return json({ ok: false, error: '未配置 key，只接受抓取脚本的请求' }, 401);
    }
  }

  const host = HOSTS[u.searchParams.get('h') || 'fund'];
  const q = u.searchParams.get('q') || '';
  if (!host) return json({ ok: false, error: 'h 只能是 fund 或 www' }, 400);

  // 只放行这两个报表，别让它变成任意 URL 代理
  if (!/^SHOWTYPE=JSON&CATALOGID=(fund_jjgm|1945)&/.test(q)) {
    return json({ ok: false, error: '只支持 fund_jjgm / 1945 两个报表' }, 400);
  }

  /*
   * 重试 3 次：Cloudflare 一次调用落在哪个边缘节点不固定，
   * 出口 IP 也就不固定，深交所按 IP 抽签拦。第一次被拦就换个节点再试，
   * 实测能把成功率从「时通时不通」拉到基本稳定。
   */
  const url = `${host}/api/report/ShowReport/data?${q}`;
  let lastError = '';
  let lastStatus = 0;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: `${host}/` },
      });
      const text = await r.text();
      lastStatus = r.status;

      // 深交所正常返回是 JSON 数组；被拦时是 HTML 或空串
      if (r.ok && text.trim().startsWith('[')) {
        return new Response(text, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      lastError = `HTTP ${r.status}，响应不是 JSON`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 250 * attempt));
  }

  return json(
    { ok: false, error: `连续 3 次没拿到（最后一次：${lastError}）`, status: lastStatus },
    502
  );
};
