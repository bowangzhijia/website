/**
 * 临时探测：Cloudflare 的出口能不能连上深交所。
 *
 * 背景：深交所对境外机房 IP 抽签，GitHub Actions 的 runner 十次里通一次，
 * 所以每天要靠用户开手机热点手动补。如果 Cloudflare 的边缘能通，
 * 就可以让它做代理，GitHub 通过我们自己的域名去取深市数据。
 *
 * 只读、只打一页、不做任何写操作。验完就删。
 */

interface Ctx {
  request: Request;
}

const SZSE =
  'https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fund_jjgm&TABKEY=tab1';

export const onRequestGet = async (ctx: Ctx): Promise<Response> => {
  const date = new URL(ctx.request.url).searchParams.get('date') || '2026-12-01';
  const url = `${SZSE}&txtStart=${date}&txtEnd=${date}&PAGENO=1`;

  const t0 = Date.now();
  let status = 0;
  let rows = 0;
  let error = '';
  let pageCount = 0;

  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        Referer: 'https://fund.szse.cn/',
      },
    });
    status = r.status;
    const text = await r.text();
    try {
      const j = JSON.parse(text) as { metadata?: { pagecount?: number }; data?: unknown[] }[];
      rows = (j?.[0]?.data || []).length;
      pageCount = j?.[0]?.metadata?.pagecount || 0;
    } catch {
      error = text.slice(0, 120);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  return new Response(
    JSON.stringify({ date, status, rows, pageCount, ms: Date.now() - t0, error }, null, 2),
    { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } }
  );
};
