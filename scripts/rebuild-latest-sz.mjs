/**
 * 重建 latest 的深市部分（沪市保留原快照）。
 *
 * 场景：Actions 晚上跑时深市 T+1 还没发布 → latest 只有沪市（partial=1）。
 * 次日深市发布后，用 hist-shares 的当日份额 + 净值补进 rows，重算篮子/行业/净额。
 *
 * 命令：node scripts/rebuild-latest-sz.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LATEST = join(ROOT, 'src', 'data', 'etf-share', 'latest.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'latest.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

const latest = JSON.parse(readFileSync(LATEST, 'utf8'));
const day = latest.date;
const month = day.slice(0, 7);
const hs = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'hist-shares', `${month}.json`), 'utf8'));
const prevDay = latest.prevDate || null;
const prevHs = prevDay ? JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'hist-shares', `${prevDay.slice(0, 7)}.json`), 'utf8')) : null;

const row = hs.data[day] || {};
const prevRow = prevHs?.data?.[prevDay] || {};
const szCodes = Object.keys(row).filter((c) => /^(15|16)/.test(c) && row[c] != null);
console.log(`${day}: 深市 ${szCodes.length} 只有份额（prevDate=${prevDay}）`);

// 名称：东财基金代码表
let nameMap = new Map();
try {
  const res = await fetch('http://fund.eastmoney.com/js/fundcode_search.js', {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  const m = text.match(/\[([\s\S]*)\]/);
  if (m) {
    const arr = JSON.parse('[' + m[1] + ']');
    for (const r of arr) if (r[1]) nameMap.set(r[0], r[2]);
  }
} catch {}
console.log('名称表:', nameMap.size, '条');

// 净值（只抓深市有份额变化的）
async function fetchNav(code) {
  try {
    const res = await fetch(`https://fund.eastmoney.com/pingzhongdata/${code}.js`, {
      headers: { 'User-Agent': UA, Referer: `https://fund.eastmoney.com/${code}.html` },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
    if (!m) return 0;
    const arr = JSON.parse(m[1]);
    for (let i = arr.length - 1; i >= 0; i--) {
      const d = new Date(arr[i].x + 8 * 3600e3).toISOString().slice(0, 10);
      if (d === day) return arr[i].y;
      if (d < day) break;
    }
  } catch {}
  return 0;
}

const newRows = [];
let done = 0;
for (const c of szCodes) {
  const s0 = prevRow[c];
  const s1 = row[c];
  if (!s1) continue;
  const delta = s0 ? (s1 - s0) / 1e8 : 0;
  if (!s0) continue; // 没有前一日无法算变化
  const nav = await fetchNav(c);
  done++;
  if (done % 100 === 0) console.log(`  净值 ${done}/${szCodes.length}`);
  await sleep(50);
  newRows.push({
    c,
    n: nameMap.get(c) || c,
    m: 'sz',
    s: Math.round((s1 / 1e8) * 100) / 100,
    d: Math.round(delta * 100) / 100,
    p: s0 ? Math.round((s1 / s0 - 1) * 10000) / 100 : 0,
    px: nav || null,
    chg: null,
    amt: nav ? Math.round(delta * nav * 100) / 100 : null,
    sc: nav ? Math.round(delta * nav * 100) / 100 : 0,
    b: 0,
    ni: 0,
    st: 0,
  });
}
console.log(`深市新行: ${newRows.length}`);

// 并入 rows，重算汇总
latest.rows = [...latest.rows.filter((r) => r.m === 'sh'), ...newRows];
const amtByCode = new Map(latest.rows.map((r) => [r.c, r.amt ?? 0]));
for (const b of latest.baskets || []) {
  let sum = 0;
  for (const m of b.members || []) {
    const a = amtByCode.get(m.c);
    if (a !== undefined) {
      m.amt = a;
      sum += a;
    }
  }
  b.d = Math.round(sum * 100) / 100;
}
for (const ind of latest.industries || []) {
  let sum = 0;
  for (const m of ind.members || []) {
    const a = amtByCode.get(m.c);
    if (a !== undefined) {
      m.amt = a;
      sum += a;
    }
  }
  ind.flow = Math.round(sum * 100) / 100;
}
latest.netAmount = Math.round(latest.rows.reduce((s, r) => s + (r.amt || 0), 0) * 100) / 100;
latest.partial = 0;
latest.total = latest.rows.length;
latest.generatedAt = new Date().toISOString();

writeFileSync(LATEST, JSON.stringify(latest));
writeFileSync(PUB, JSON.stringify(latest));
console.log(`✔ 重建完成: rows=${latest.rows.length}（沪 ${latest.rows.filter((r) => r.m === 'sh').length} / 深 ${latest.rows.filter((r) => r.m === 'sz').length}）`);
console.log('netAmount:', latest.netAmount, '亿 | partial:', latest.partial);
