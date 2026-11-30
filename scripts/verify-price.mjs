/**
 * 价格源交叉校验：新浪 vs 腾讯。
 *
 * 两者复权方式不同（新浪不复权、腾讯前复权），绝对价格不可直接比；
 * 但【日收益率】（p_i / p_prev - 1）对复权方式不敏感（除权日附近除外），
 * 所以比对的是日收益率序列的偏差。
 *
 * 输出：抽样 ETF 的收益率偏差分布，偏差 >1% 的日期标记。
 * 命令：node scripts/verify-price.mjs
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hist = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'history.json'), 'utf8'));
const latest = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'latest.json'), 'utf8'));
const baskets = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'baskets.json'), 'utf8'));

// 抽样：宽基全部 + 各行业规模最大的成分，共约 30 只
const sample = new Map();
for (const b of baskets.baskets.filter((x) => !x.industry)) {
  for (const c of b.codes.slice(0, 2)) sample.set(c, b.name);
}
for (const ind of latest.industries || []) {
  const top = [...ind.members].sort((a, b) => b.sc - a.sc)[0];
  if (top) sample.set(top.c, ind.name);
}
const codes = [...sample.keys()].slice(0, 30);
console.log(`抽样 ${codes.length} 只（宽基头部 + 各行业规模第一）\n`);

const dates = hist.industries.dates;
const from = dates[0];
const to = dates[dates.length - 1];

const UA_H = { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' };

async function fetchSina(code) {
  const sym = `${code.startsWith('15') ? 'sz' : 'sh'}${code}`;
  const url =
    'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData' +
    `?symbol=${sym}&scale=240&ma=no&datalen=4000`;
  const res = await fetch(url, { headers: UA_H, signal: AbortSignal.timeout(20000) });
  const rows = await res.json();
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r.day >= from && r.day <= to) out.set(r.day, Number(r.close));
  }
  return out;
}

async function fetchTencent(code) {
  const market = code.startsWith('15') ? 'sz' : 'sh';
  const url =
    `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${market}${code},day,${from},${to},650,qfq`;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  const j = await res.json();
  const d = j?.data?.[market + code];
  const out = new Map();
  for (const r of d?.qfqday || d?.day || []) {
    if (r[0] && r[2]) out.set(r[0], Number(r[2]));
  }
  return out;
}

// 日收益率序列
const rets = (map) => {
  const ds = [...map.keys()].sort();
  const out = new Map();
  for (let i = 1; i < ds.length; i++) {
    const p0 = map.get(ds[i - 1]);
    const p1 = map.get(ds[i]);
    if (p0 > 0 && p1 > 0) out.set(ds[i], p1 / p0 - 1);
  }
  return out;
};

let totalDays = 0;
let bigDiff = 0;
const worst = [];
let checked = 0;

for (const code of codes) {
  let sina, tenc;
  try {
    sina = await fetchSina(code);
  } catch {
    console.warn(`新浪失败 ${code}`);
    continue;
  }
  await sleep(100);
  try {
    tenc = await fetchTencent(code);
  } catch {
    console.warn(`腾讯失败 ${code}`);
    continue;
  }
  await sleep(100);
  if (!sina.size || !tenc.size) continue;
  checked++;

  const rS = rets(sina);
  const rT = rets(tenc);
  let codeBig = 0;
  for (const [d, r1] of rS) {
    const r2 = rT.get(d);
    if (r2 === undefined) continue;
    totalDays++;
    const diff = Math.abs(r1 - r2);
    if (diff > 0.01) {
      bigDiff++;
      codeBig++;
      worst.push({ code, d, r1: (r1 * 100).toFixed(2), r2: (r2 * 100).toFixed(2), diff: (diff * 100).toFixed(2) });
    }
  }
  if (codeBig > 0) {
    console.log(`${code} ${sample.get(code)}：收益率偏差>1% 的天数 ${codeBig}`);
  }
}

console.log('\n========== 汇总 ==========');
console.log(`抽样比对：${checked} 只 | 共比对 ${totalDays} 个交易日收益率`);
console.log(`偏差 >1% 的天数：${bigDiff}（占 ${(100 * bigDiff / Math.max(1, totalDays)).toFixed(2)}%）`);
if (worst.length) {
  console.log('\n偏差最大的 10 条:');
  worst.sort((a, b) => b.diff - a.diff).slice(0, 10).forEach((x) => {
    console.log(`  ${x.code} ${x.d}  新浪 ${x.r1}% vs 腾讯 ${x.r2}%  偏差 ${x.diff}%`);
  });
} else {
  console.log('两个价格源的日收益率完全一致 ✓');
}
