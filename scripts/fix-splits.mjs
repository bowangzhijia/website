/**
 * 历史资金流体检 + 修复。
 *
 * 背景：ETF 份额折算（2 份并 1 份之类）会让「份额减少」被算成巨额赎回。
 * 2024-09-20 沪深300 的 -1834 亿就是这么来的：510310 份额 1218→623 亿份，
 * 同时价格 1.599→3.213 翻倍，规模其实没变。
 *
 * 做法：
 *   1. 拉所有篮子成分的日收盘价（东财，一只一次，缓存到 price-history.json）
 *   2. 逐只 ETF 找折算日：份额比值和价格比值互为倒数
 *   3. 用「份额 × 价格」重算每个篮子每一天的净流入，折算日跳过该只
 *   4. 输出体检报告：折算日、仍存在的异常值、缺失天数
 *
 * 命令：node scripts/fix-splits.mjs            （只体检，不改数据）
 *       node scripts/fix-splits.mjs --write    （写入 history.json）
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'src', 'data', 'etf-share');
const PUB = join(ROOT, 'public', 'data', 'etf-share');
const WRITE = process.argv.includes('--write');

const UA = { 'User-Agent': 'Mozilla/5.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const baskets = JSON.parse(readFileSync(join(D, 'baskets.json'), 'utf8')).baskets || [];
const codes = [...new Set(baskets.flatMap((b) => b.codes || []))];
console.log(`篮子 ${baskets.length} 个，成分 ${codes.length} 只`);

/* ---------- 1. 价格 ---------- */
const PX_FILE = join(D, 'price-history.json');
let pxStore = existsSync(PX_FILE) ? JSON.parse(readFileSync(PX_FILE, 'utf8')) : {};
let fetched = 0;

async function fetchPrice(code) {
  const market = /^(5|6|9)/.test(code) ? '1' : '0';
  const url =
    'https://push2his.eastmoney.com/api/qt/stock/kline/get' +
    `?secid=${market}.${code}&klt=101&fqt=0&beg=20151201&end=20500101` +
    '&fields1=f1,f2&fields2=f51,f53';
  for (let a = 0; a < 4; a++) {
    try {
      const res = await fetch(url, { headers: UA });
      const j = await res.json();
      const ks = j?.data?.klines;
      if (!Array.isArray(ks)) return null;
      const o = {};
      for (const line of ks) {
        const [d, c] = line.split(',');
        o[d] = Number(c);
      }
      return o;
    } catch {
      await sleep(1200 * (a + 1));
    }
  }
  return null;
}

let need = codes.filter((c) => !pxStore[c]);
if (need.length) console.log(`拉价格：需要 ${need.length} 只`);
for (const code of need) {
  const p = await fetchPrice(code);
  if (p) {
    pxStore[code] = p;
    fetched++;
  }
  await sleep(120);
  if (fetched % 25 === 0 && fetched) console.log(`   价格 ${fetched}/${need.length}`);
}
if (fetched) writeFileSync(PX_FILE, JSON.stringify(pxStore));
console.log(`价格就绪：${Object.keys(pxStore).length} 只（本次新拉 ${fetched}）`);

/* ---------- 1.5 净值（净申赎的成交基准，不能用收盘价） ---------- */
const NAV_FILE = join(D, 'nav-history.json');
let navStore = existsSync(NAV_FILE) ? JSON.parse(readFileSync(NAV_FILE, 'utf8')) : {};

async function fetchNav(code) {
  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  for (let a = 0; a < 3; a++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: `https://fund.eastmoney.com/${code}.html` },
        signal: AbortSignal.timeout(25000),
      });
      const text = await res.text();
      const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
      if (!m) return null;
      const arr = JSON.parse(m[1]);
      const o = {};
      for (const r of arr) {
        const d = new Date(r.x + 8 * 3600e3).toISOString().slice(0, 10);
        if (r.y > 0) o[d] = r.y;
      }
      return Object.keys(o).length ? o : null;
    } catch {
      await sleep(800 * (a + 1));
    }
  }
  return null;
}

const needNav = codes.filter((c) => !navStore[c]);
if (needNav.length) console.log(`拉净值：需要 ${needNav.length} 只`);
let navGot = 0;
for (const code of needNav) {
  const n = await fetchNav(code);
  if (n) {
    navStore[code] = n;
    navGot++;
  }
  await sleep(150);
  if (navGot % 25 === 0 && navGot) console.log(`   净值 ${navGot}/${needNav.length}`);
}
if (navGot) writeFileSync(NAV_FILE, JSON.stringify(navStore));
console.log(`净值就绪：${Object.keys(navStore).length} 只（本次新拉 ${navGot}）`);

/* ---------- 2. 份额 ---------- */
const shardDir = join(D, 'hist-shares');
const shardFiles = existsSync(shardDir)
  ? readdirSync(shardDir).filter((f) => f.endsWith('.json')).sort()
  : [];
const sharesByDate = new Map(); // date -> {code: share}
for (const f of shardFiles) {
  const j = JSON.parse(readFileSync(join(shardDir, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = sharesByDate.get(d) || {};
    for (const [c, v] of Object.entries(row)) {
      if (c.startsWith('__')) continue;
      if (v) m[c] = v;
    }
    sharesByDate.set(d, m);
  }
}
// 最近的日快照也补进来（分片可能滞后）
const dailyDir = join(D, 'daily');
if (existsSync(dailyDir)) {
  for (const f of readdirSync(dailyDir).filter((x) => x.endsWith('.json'))) {
    const d = f.replace('.json', '');
    const j = JSON.parse(readFileSync(join(dailyDir, f), 'utf8'));
    const m = sharesByDate.get(d) || {};
    for (const it of j.items || []) if (it.share) m[it.code] = it.share;
    sharesByDate.set(d, m);
  }
}
const allDates = [...sharesByDate.keys()].sort();
console.log(`份额：${allDates.length} 天（${allDates[0]} ~ ${allDates[allDates.length - 1]}）`);

/* ---------- 3. 折算日 + 重算 ---------- */
const isSplit = (code, d1, d2) => {
  const s1 = sharesByDate.get(d1)?.[code];
  const s2 = sharesByDate.get(d2)?.[code];
  const p1 = pxStore[code]?.[d1];
  const p2 = pxStore[code]?.[d2];
  if (!s1 || !s2 || !p1 || !p2) return false;
  const r = s2 / s1;
  /*
   * 单只 ETF 一天份额变动超过 25%，一律不当申赎处理。
   * 两种情况都符合：份额折算（价格同步反向跳）和份额源数据出错。
   * 真实申赎极少超过 25%，宁可少一天数据，也不要凭空多出上千亿。
   * （2024-09-20 的 510310 就是份额先减半、价格隔两天才翻倍，按同日比价是抓不到的）
   */
  return Math.abs(r - 1) > 0.25;
};

const splitLog = [];
for (let i = 1; i < allDates.length; i++) {
  const d1 = allDates[i - 1];
  const d2 = allDates[i];
  for (const c of codes) if (isSplit(c, d1, d2)) splitLog.push([d2, c]);
}
console.log(`检测到份额折算 ${splitLog.length} 处`);
const splitSet = new Set(splitLog.map(([d, c]) => `${d}|${c}`));
for (const [d, c] of splitLog.slice(0, 10)) console.log(`   ${d}  ${c}`);

/** 重算：日期 -> 篮子 -> 净流入(亿元) */
const recomputed = new Map(); // basketId -> Map(date -> flow)
for (const b of baskets) recomputed.set(b.id, new Map());

for (let i = 1; i < allDates.length; i++) {
  const d1 = allDates[i - 1];
  const d2 = allDates[i];
  const prev = sharesByDate.get(d1) || {};
  const cur = sharesByDate.get(d2) || {};
  for (const b of baskets) {
    let amt = 0;
    for (const c of b.codes) {
      const s1 = prev[c];
      const s2 = cur[c];
      if (!s1 || !s2) continue;
      if (splitSet.has(`${d2}|${c}`)) continue;
      // 申赎按当日净值成交；净值缺失才退回收盘价（会带一点折溢价误差）
      const p = navStore[c]?.[d2] ?? navStore[c]?.[d1] ?? pxStore[c]?.[d2] ?? pxStore[c]?.[d1];
      if (!p) continue;
      amt += (s2 - s1) * p;
    }
    recomputed.get(b.id).set(d2, Math.round(amt / 1e6) / 100);
  }
}

/* ---------- 4. 体检 ---------- */
const hist = JSON.parse(readFileSync(join(D, 'history.json'), 'utf8'));
const flowDates = hist.flowDates || [];
const report = [];
for (const b of hist.baskets || []) {
  const arr = b.flow || [];
  const oldBad = [];
  const abs = arr.filter((v) => v != null).map(Math.abs).sort((x, y) => x - y);
  const med = abs[Math.floor(abs.length / 2)] || 1;
  arr.forEach((v, i) => {
    if (v != null && Math.abs(v) > Math.max(med * 20, 200)) oldBad.push([flowDates[i], v]);
  });
  const rec = recomputed.get(b.id) || new Map();
  const diff = [];
  arr.forEach((v, i) => {
    const nv = rec.get(flowDates[i]);
    if (nv != null && v != null && Math.abs(nv - v) > 20) diff.push([flowDates[i], v, nv]);
  });
  report.push({ id: b.name, med: med.toFixed(2), oldBad: oldBad.length, diff: diff.length, sample: diff.slice(0, 3) });
}
console.table(report);
for (const r of report) {
  if (r.sample.length) {
    console.log(`\n${r.id} 差异样本：`);
    for (const [d, o, n] of r.sample) console.log(`   ${d}  原 ${o} → 新 ${n}`);
  }
}

/* ---------- 5. 写入 ---------- */
if (WRITE) {
  /*
   * 只修「明显错的」：原来的值是 null，或者绝对值超过该篮子中位数 20 倍且 >200 亿。
   * 不做全量覆盖——行业篮子的口径和宽基不同，整体重写会把正常数据改坏。
   */
  let n = 0;
  const fixed = [];
  for (const b of hist.baskets || []) {
    const rec = recomputed.get(b.id);
    if (!rec) continue;
    /*
     * 只补「明显坏掉的格子」：原值为空，或绝对值超过该篮子中位数 20 倍且 >200 亿。
     * 主流程本来就按净值算，正常格子不要动——全量覆盖会把我这套更粗暴的
     * 折算跳过规则（>25% 就跳过）带进历史，反而改坏真实数据。
     */
    const abs = (b.flow || []).filter((v) => v != null).map((v) => Math.abs(v)).sort((x, y) => x - y);
    const med = abs[Math.floor(abs.length / 2)] || 1;
    const limit = Math.max(med * 20, 200);
    b.flow = (b.flow || []).map((v, i) => {
      const nv = rec.get(flowDates[i]);
      if (nv == null) return v;
      if (v == null || Math.abs(v) > limit) {
        n++;
        fixed.push([flowDates[i], b.name, v, nv]);
        return nv;
      }
      return v;
    });
  }
  const body = JSON.stringify(hist);
  writeFileSync(join(D, 'history.json'), body);
  writeFileSync(join(PUB, 'history.json'), body);
  console.log(`\n✔ 已写入：修正 ${n} 个单元格（${splitLog.length} 处折算日已跳过）`);
  for (const [d, nm, o, v] of fixed.slice(0, 12)) console.log(`   ${d} ${nm}  ${o} → ${v}`);
} else {
  console.log('\n（体检模式，未改数据。加 --write 写入）');
}
