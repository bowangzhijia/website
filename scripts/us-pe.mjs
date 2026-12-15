/**
 * 海外指数市盈率（自算）：Σ成分股总市值 ÷ Σ净利润(TTM)
 *
 * 为什么自算：海外指数没有免费 PE 源（中证不管、东财指数字段=0、同花顺只到A股、Yahoo 要授权）。
 * 成分股来自维基百科标普500列表；市值与 PE(TTM) 来自东财美股接口。
 *
 * 命令：node scripts/us-pe.mjs
 * 输出：合并进 src/data/etf-share/pe.json（带 market:'US'），并同步 public/
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'pe.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'pe.json');
const UA = { 'User-Agent': 'Mozilla/5.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function spxTickers() {
  const r = await fetch('https://en.wikipedia.org/wiki/List_of_S%26P_500_companies?action=raw', { headers: UA });
  const t = await r.text();
  const re = /\{\{(NasdaqSymbol|NyseSymbol|NyseArcaSymbol|CboeSymbol|NYSE|NASDAQ)\|([A-Z][A-Z0-9.\-]{0,5})\}\}/g;
  const out = [];
  let m;
  while ((m = re.exec(t))) out.push({ ticker: m[2].replace('.', '-'), ex: m[1] });
  return [...new Map(out.map((x) => [x.ticker, x])).values()];
}

async function quote(list) {
  // 东财美股市场：105=纳斯达克 106=纽交所 107=美交所
  const secids = list.map((x) => {
    const mk = /Nasdaq/i.test(x.ex) ? 105 : /Nyse/i.test(x.ex) ? 106 : 106;
    return `${mk}.${x.ticker}`;
  });
  const got = new Map();
  for (let i = 0; i < secids.length; i += 50) {
    const batch = secids.slice(i, i + 50);
    const r = await fetch(
      `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f20,f115&secids=${batch.join(',')}`,
      { headers: UA }
    );
    const j = await r.json().catch(() => ({}));
    for (const d of j.data?.diff || []) got.set(d.f12, d);
    await sleep(150);
  }
  return got;
}

const tks = await spxTickers();
console.log(`标普500 成分：${tks.length}`);
const q = await quote(tks);
let cap = 0;
let np = 0;
let used = 0;
for (const t of tks) {
  const d = q.get(t.ticker);
  if (!d) continue;
  const c = Number(d.f20);
  const pe = Number(d.f115);
  if (!c || !pe || !isFinite(pe)) continue;
  cap += c;
  np += c / pe;
  used++;
}
const pe = Math.round((cap / np) * 100) / 100;
console.log(`标普500  成分有效 ${used}/${tks.length}  PE(TTM) ${pe}  总市值 ${(cap / 1e12).toFixed(2)} 万亿  净利润 ${(np / 1e12).toFixed(2)} 万亿`);

const data = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { items: [] };
data.items = data.items.filter((x) => x.market !== 'US');
data.items.push({
  id: 'us_spx',
  name: '标普500',
  code: 'SPX',
  market: 'US',
  pe,
  date: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10),
  pct5y: null,
  pctAll: null,
  note: 'PE 为成分股加总自算（维基成分 + 东财报价）',
});
data.updated = new Date().toISOString();
writeFileSync(OUT, JSON.stringify(data, null, 1));
copyFileSync(OUT, PUB);
