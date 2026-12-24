/**
 * 宽基指数日收盘价（用于和份额水位对照）→ index-price.json
 * 数据源：东方财富行情日线（指数，不复权）
 * 用法：node scripts/index-price.mjs            # 默认沪深300
 *       node scripts/index-price.mjs hs300 cyb
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'index-price.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'index-price.json');

const MAP = {
  hs300: { name: '沪深300', code: '000300', secid: '1.000300' },
  sz50: { name: '上证50', code: '000016', secid: '1.000016' },
  zz500: { name: '中证500', code: '000905', secid: '1.000905' },
  zz1000: { name: '中证1000', code: '000852', secid: '1.000852' },
  a500: { name: '中证A500', code: '000510', secid: '1.000510' },
  kc50: { name: '科创50', code: '000688', secid: '1.000688' },
  cyb: { name: '创业板指', code: '399006', secid: '0.399006' },
};

const ids = process.argv.slice(2).filter((x) => MAP[x]);
const list = ids.length ? ids : ['hs300'];

let old = {};
if (existsSync(OUT)) {
  try {
    old = JSON.parse(readFileSync(OUT, 'utf8')).indices || {};
  } catch {}
}

async function fetchIndex(id) {
  const m = MAP[id];
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${m.secid}` +
    `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58` +
    `&klt=101&fqt=0&beg=20110101&end=20500101&lmt=10000`;
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json();
  const kl = j.data?.klines || [];
  const points = kl
    .map((s) => {
      const a = s.split(',');
      return [a[0], Number(a[2])];
    })
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x[0]) && x[1] > 0);
  if (!points.length) throw new Error(`${id} 无数据`);
  return { name: m.name, code: m.code, points };
}

const out = { updated: new Date().toISOString(), indices: { ...old } };
for (const id of list) {
  try {
    const data = await fetchIndex(id);
    out.indices[id] = data;
    const p = data.points;
    console.log(`${id} ${data.name}：${p.length} 天，${p[0][0]} ${p[0][1]} → ${p[p.length - 1][0]} ${p[p.length - 1][1]}`);
  } catch (e) {
    console.error(`${id} 抓取失败：${String(e).slice(0, 100)}`);
  }
}

const json = JSON.stringify(out);
for (const p of [OUT, PUB]) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, json);
}
console.log(`已写入 ${OUT}`);
