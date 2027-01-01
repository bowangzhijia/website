/**
 * 把当日快照（latest.json）的流入金额改成净值口径。
 *
 * 原来：amt = 份额变化 × 收盘价（有折溢价误差）
 * 现在：amt = 份额变化 × 当日净值（申赎成交基准）
 *
 * 只重算金额字段（rows.amt / baskets / industries / netAmount），份额、价格、结构不动。
 * 命令：node scripts/latest-nav.mjs
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isQdiiName } from './lib/qdii.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LATEST = join(ROOT, 'src', 'data', 'etf-share', 'latest.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'latest.json');

const CACHE_DIR = join(ROOT, 'scripts', '.nav-cache');
mkdirSync(CACHE_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

const latest = JSON.parse(readFileSync(LATEST, 'utf8'));
const date = latest.date;
// --retry：只补昨天没抓到净值的品种（后续时段复核时调用，避免整表重抓两分钟）
const RETRY = process.argv.includes('--retry');
console.log(`重算 ${date} 的金额为净值口径（${latest.rows.length} 只${RETRY ? '，仅补缺失' : ''}）`);

/**
 * 净值缓存（和 rebuild-nav-history 共用 scripts/.nav-cache）。
 *
 * 一份 {日期: 净值} 全历史，一次请求就能存下整只基金的净值。
 * 有了它，一天跑四轮只有第一轮要联网，后面三轮直接读缓存。
 */
function readCache(code) {
  try {
    const m = JSON.parse(readFileSync(join(CACHE_DIR, `${code}.json`), 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null;
  }
}

function writeCache(code, map) {
  try {
    writeFileSync(join(CACHE_DIR, `${code}.json`), JSON.stringify(map));
  } catch {
    /* 写不进去不影响主流程 */
  }
}

async function fetchNav(code, date) {
  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: `https://fund.eastmoney.com/${code}.html` },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
    if (!m) return 0;
    const arr = JSON.parse(m[1]);
    /*
     * 只认当天净值。跨境（QDII）ETF 净值 T+1 才出，当天就是没有——
     * 拿前一天的净值顶上等于编数字，宁可显示「未出」。
     */
    for (let i = arr.length - 1; i >= 0; i--) {
      const d = new Date(arr[i].x + 8 * 3600e3).toISOString().slice(0, 10);
      if (d === date) return arr[i].y;
      if (d < date) break;
    }
    return 0;
  } catch {
    return 0;
  }
}

// 1. 抓净值（只对份额有变化的；retry 模式只抓还没出金额的）
// 海外 QDII 净值 T+1 才出，直接不抓，页面保持「未出」
const isQdiiRow = (r) => isQdiiName(r.n);
const todo = (RETRY ? latest.rows.filter((r) => r.d && r.amt == null) : latest.rows.filter((r) => r.d)).filter(
  (r) => !isQdiiRow(r)
);
const qdiiSkipped = latest.rows.filter((r) => r.d && isQdiiRow(r)).length;
if (qdiiSkipped) console.log(`跳过 QDII ${qdiiSkipped} 只（净值 T+1，不抓）`);
if (RETRY && !todo.length) {
  console.log('没有待补净值的品种');
  process.exit(0);
}
const navByCode = new Map();
let done = 0;
for (const r of todo) {
  // 每天一律重抓当天净值（不信旧缓存/旧 latest 里的值，它们可能是盘中估算）
  const cached = readCache(r.c);
  const nav = await fetchNav(r.c, date);
  if (nav > 0) {
    navByCode.set(r.c, nav);
    // 抓到的只是当天一个数，但接口其实给了全历史——顺手合并进缓存
    const map = cached || {};
    map[date] = nav; // 新抓的覆盖旧值
    // 用「今天」而不是数据日期：rebuild-nav-history 靠它判断当天是否已经试过
    map.__fetchedAt = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    writeCache(r.c, map);
  }
  done++;
  if (done % 100 === 0) console.log(`  净值 ${done}/${todo.length}（有效 ${navByCode.size}）`);
  await sleep(60);
}
console.log(`净值有效 ${navByCode.size} 只 / 份额有变化 ${todo.length} 只`);

// 2. 重算 rows.amt（净值优先，缺则保留原值）
let replaced = 0;
for (const r of latest.rows) {
  if (!r.d) {
    // 份额没变化 = 净流入 0（不是「未公布」），也不需要净值
    if (!RETRY) {
      r.amt = 0;
      delete r.noNav;
    }
    continue;
  }
  const nav = navByCode.get(r.c);
  const d = r.dr ?? r.d;
  if (!nav) {
    if (RETRY && r.amt != null) continue; // 已有金额的保持不动
    // 净值没出：金额就是不知道。宁可空着显示「未出」，也不拿收盘价或前一天净值凑
    r.amt = null;
    r.noNav = 1;
    continue;
  }
  // 用原始份额变化（dr），不是四舍五入到 2 位的 d：
  // 华泰柏瑞 12-02 原始 -4.788 亿份 × 4.1529 = -19.88，先舍成 -4.79 会变成 -19.89
  r.amt = Math.round(d * nav * 100) / 100;
  r.nav = nav; // 存下来，以后重算不用再抓
  delete r.noNav;
  replaced++;
}
if (RETRY && replaced === 0) {
  console.log('净值仍未发布，本次不写盘');
  process.exit(0);
}
console.log(`rows 金额替换 ${replaced} 只`);

// 3. 聚合 baskets / industries / netAmount
const amtByCode = new Map(latest.rows.map((r) => [r.c, r.amt]));
for (const b of latest.baskets || []) {
  let sum = 0;
  let miss = 0;
  for (const m of b.members || []) {
    const a = amtByCode.get(m.c);
    if (a == null) {
      m.amt = null;
      miss++;
    } else {
      m.amt = a;
      sum += a;
    }
  }
  // 页面读的是 b.amt（当日合计），b.d 是历史遗留字段，一起写避免两边不一致
  b.miss = miss; // 几只净值未出（合计偏小，页面上要标出来）
  // 全都没出就是「未出」，不能显示 0
  // 有缺口且已知部分恰好为 0（只剩下没动的），合计就是「不知道」，不能显示 0
  const bVal = Math.round(sum * 100) / 100;
  b.amt = miss && bVal === 0 ? null : bVal;
  b.d = b.amt;
}
for (const ind of latest.industries || []) {
  let sum = 0;
  let miss = 0;
  for (const m of ind.members || []) {
    const a = amtByCode.get(m.c);
    if (a == null) {
      m.amt = null;
      miss++;
    } else {
      m.amt = a;
      sum += a;
    }
  }
  ind.miss = miss;
  const iVal = Math.round(sum * 100) / 100;
  ind.flow = miss && iVal === 0 ? null : iVal;
}
// 债券板块（科创债、国债等）也要一起换口径，不然页面下面那几张卡片还是收盘价
for (const bd of latest.bonds || []) {
  let sum = 0;
  let miss = 0;
  for (const m of bd.members || []) {
    const a = amtByCode.get(m.c);
    if (a == null) {
      m.amt = null;
      miss++;
    } else {
      m.amt = a;
      sum += a;
    }
  }
  bd.miss = miss;
  const dVal = Math.round(sum * 100) / 100;
  bd.flow = miss && dVal === 0 ? null : dVal;
}

// 份额异动清单的金额也要跟着净值口径重算（之前漏了，异动清单一律显示未出）
for (const an of latest.anomalies || []) {
  const a = amtByCode.get(an.c);
  an.amt = a == null ? null : a;
}

latest.netAmount = Math.round(latest.rows.reduce((s, r) => s + (r.amt || 0), 0) * 100) / 100;
latest.noNavCount = latest.rows.filter((r) => r.noNav).length;
latest.hasPrice = true;
latest.generatedAt = new Date().toISOString();

writeFileSync(LATEST, JSON.stringify(latest));
mkdirSync(join(ROOT, 'public', 'data', 'etf-share'), { recursive: true });
writeFileSync(PUB, JSON.stringify(latest));

console.log('\n重算后:');
console.log('  netAmount:', latest.netAmount, '亿');
for (const b of (latest.baskets || []).slice(0, 3)) {
  console.log(`  篮子 ${b.name}: ${b.d > 0 ? '+' : ''}${b.d} 亿`);
}
const semi = (latest.industries || []).find((x) => x.name === '半导体');
if (semi) console.log(`  半导体: ${semi.flow > 0 ? '+' : ''}${semi.flow} 亿`);
console.log('\n✔ latest.json 已改为净值口径');
