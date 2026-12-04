/**
 * 用净值重算历史资金流（一次性，之后走增量）。
 *
 * 现状：当日看板是净值口径（Δ份额 × 当日净值），但 history.json 里
 * aggregate（全市场每日净流入）和篮子的早期区间还是收盘价口径，
 * 同一天能差出 10 亿——所以右上的 K 线瀑布图和下面的当日数字对不上。
 *
 * 做法：
 *   1. 每只 ETF 抓一次天天基金的净值历史（一次请求能拿到全部日期）
 *   2. 缓存在 scripts/.nav-cache/，中断可续跑，不用重头再来
 *   3. 按 hist-shares 的每日份额算 Δ份额 × 当日净值，重写 aggregate 和篮子的 flow
 *
 * 防封：单线程、每次请求间隔 220-380ms 随机、失败退避重试、
 *       连续两次 403/429 就停 60 秒。全量约 1800 只，预计 15-20 分钟。
 *
 * 命令：node scripts/rebuild-nav-history.mjs
 */

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HS_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
const HIST = join(ROOT, 'src', 'data', 'etf-share', 'history.json');
const BASKETS = join(ROOT, 'src', 'data', 'etf-share', 'baskets.json');
const BONDS = join(ROOT, 'src', 'data', 'etf-share', 'bonds.json');
const CACHE = join(ROOT, 'scripts', '.nav-cache');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 今天（北京），用来标记缓存当天已尝试过 */
const todayStr = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const jitter = (a, b) => a + Math.random() * (b - a);

mkdirSync(CACHE, { recursive: true });

// ---------- 1. 份额历史 ----------

const shareByDate = new Map(); // date -> Map(code -> share)
const allCodes = new Set();

for (const f of readdirSync(HS_DIR)) {
  if (!f.endsWith('.json') || f === 'progress.json') continue;
  const j = JSON.parse(readFileSync(join(HS_DIR, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = new Map();
    for (const [code, share] of Object.entries(row)) {
      if (code.startsWith('__')) continue;
      if (share > 0) {
        m.set(code, share);
        allCodes.add(code);
      }
    }
    if (m.size) shareByDate.set(d, m);
  }
}

// 每日快照（daily/）比 hist-shares 更全：最近几天只在这里
const DAY_DIR = join(ROOT, 'src', 'data', 'etf-share', 'daily');
if (existsSync(DAY_DIR)) {
  for (const f of readdirSync(DAY_DIR)) {
    if (!f.endsWith('.json')) continue;
    const d = f.replace('.json', '');
    try {
      const snap = JSON.parse(readFileSync(join(DAY_DIR, f), 'utf8'));
      const m = new Map();
      for (const it of snap.items || []) {
        if (it?.code && it.share > 0) {
          m.set(it.code, it.share);
          allCodes.add(it.code);
        }
      }
      if (m.size) shareByDate.set(d, m);
    } catch {
      /* 坏文件跳过 */
    }
  }
}

const dates = [...shareByDate.keys()].sort();
console.log(`份额：${dates.length} 天，${allCodes.size} 只（${dates[0]} ~ ${dates[dates.length - 1]}）`);

// ---------- 2. 净值历史（带磁盘缓存） ----------

/** 最近 3 个交易日，用来判断缓存是否过期 */
const recentDates = dates.slice(-3);

const codeList = [...allCodes].sort();
let fetched = 0;
let failed = 0;
let blocked = 0;

function cachePath(code) {
  return join(CACHE, `${code}.json`);
}

async function fetchNavHistory(code) {
  const p = cachePath(code);
  if (existsSync(p)) {
    try {
      const cached = JSON.parse(readFileSync(p, 'utf8'));
      /*
       * 缓存要「足够新」才复用：跨境 ETF 的净值 T+1 才出，
       * 昨天的缓存里没有今天的净值，直接复用会永远补不上。
       * 只要缺最近 3 个交易日里的任意一天，就重抓。
       */
      // 今天已经试过一次就别再试（QDII 净值没出时怎么抓都还是没有，别空转）
      const triedToday = cached?.__fetchedAt === todayStr;
      const missingRecent = recentDates.some((d) => !cached[d]);
      if (cached && typeof cached === 'object' && (triedToday || !missingRecent)) return cached;
    } catch {
      /* 坏缓存删掉重抓 */
    }
  }

  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: `https://fund.eastmoney.com/${code}.html` },
    signal: AbortSignal.timeout(25000),
  });

  if (res.status === 403 || res.status === 429) {
    blocked++;
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const text = await res.text();
  const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return {};

  const arr = JSON.parse(m[1]);
  const map = {};
  for (const pt of arr) {
    if (!pt || typeof pt.x !== 'number' || typeof pt.y !== 'number') continue;
    const d = new Date(pt.x + 8 * 3600e3).toISOString().slice(0, 10);
    map[d] = pt.y;
  }
  map.__fetchedAt = todayStr;
  writeFileSync(p, JSON.stringify(map));
  return map;
}

const navByCode = new Map();

for (let i = 0; i < codeList.length; i++) {
  const code = codeList[i];
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const nav = await fetchNavHistory(code);
      navByCode.set(code, nav);
      fetched++;
      break;
    } catch (err) {
      if (attempt === 3) {
        failed++;
        console.warn(`   ${code} 抓取失败：${err.message}`);
      } else {
        // 退避：1.5s / 4s，外加抖动
        await sleep(jitter(1500, 4000) * attempt);
      }
    }
  }

  // 连续被封就歇一会儿，别硬顶
  if (blocked >= 2) {
    console.warn('   连续被拒，暂停 60 秒');
    await sleep(60000);
    blocked = 0;
  }

  if ((i + 1) % 100 === 0) {
    console.log(`   净值 ${i + 1}/${codeList.length}（失败 ${failed}）`);
  }

  await sleep(jitter(220, 380));
}

console.log(`净值：成功 ${fetched}，失败 ${failed}`);

// ---------- 3. 重算资金流 ----------

/** 只认当天净值；没有就跳过这只（宁可少算，也不拿别的日子的净值凑） */
const navOn = (code, date) => {
  const m = navByCode.get(code);
  if (!m) return 0;
  const v = m[date];
  return typeof v === 'number' && v > 0 ? v : 0;
};

const flowByDate = new Map(); // date -> { total, byCode: Map }
let prevDate = null;

for (const d of dates) {
  const cur = shareByDate.get(d);
  if (prevDate) {
    const prev = shareByDate.get(prevDate);
    const byCode = new Map();
    let total = 0;
    for (const [code, share] of cur) {
      const p = prev.get(code);
      if (!p) continue;
      const nav = navOn(code, d);
      if (!nav) continue;
      const amt = ((share - p) / 1e8) * nav; // 亿元
      byCode.set(code, amt);
      total += amt;
    }
    flowByDate.set(d, { total, byCode });
  }
  prevDate = d;
}

// ---------- 4. 写回 history.json ----------

const history = JSON.parse(readFileSync(HIST, 'utf8'));
const flowDates = history.flowDates || [];
const idx = new Map(flowDates.map((d, i) => [d, i]));

/*
 * aggregate 的含义是「图上那几个宽基篮子的合计」，不是全市场。
 * 图里写的就是「六大宽基合计」，所以这里必须按篮子加，不能拿全市场总数顶上去。
 */
const BROAD_IDS = ['hs300', 'sz50', 'zz500', 'zz1000', 'a500', 'kc50', 'cyb'];

let updated = 0;
let missing = 0;
for (const d of flowDates) {
  const f = flowByDate.get(d);
  if (!f) {
    missing++;
    continue;
  }
  updated++;
}

const baskets = JSON.parse(readFileSync(BASKETS, 'utf8')).baskets;
let bUpdated = 0;
for (const b of baskets) {
  const target = (history.baskets || []).find((x) => x.id === b.id);
  if (!target || !Array.isArray(target.flow)) continue;
  for (let i = 0; i < flowDates.length; i++) {
    const d = flowDates[i];
    const f = flowByDate.get(d);
    if (!f) continue;
    let sum = 0;
    for (const code of b.codes) {
      const v = f.byCode.get(code);
      if (v != null) sum += v;
    }
    target.flow[i] = Math.round(sum * 100) / 100;
  }
  bUpdated++;
}
console.log(`篮子：重算 ${bUpdated} 个`);

let broadDays = 0;
for (let i = 0; i < flowDates.length; i++) {
  if (!flowByDate.has(flowDates[i])) continue;
  let sum = 0;
  for (const id of BROAD_IDS) {
    const b = (history.baskets || []).find((x) => x.id === id);
    if (b && typeof b.flow[i] === 'number') sum += b.flow[i];
  }
  history.aggregate[i] = Math.round(sum * 100) / 100;
  broadDays++;
}
history.aggregateBasis = 'broad-baskets';

function latestDate() {
  try {
    return JSON.parse(
      readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'latest.json'), 'utf8')
    ).date;
  } catch {
    return '';
  }
}
console.log(`aggregate：按 ${BROAD_IDS.length} 个宽基篮子重算 ${broadDays} 天`);

/*
 * 最新一天直接采用看板的数字：两边的品种范围不完全一样
 * （历史按全部有份额的品种，看板只算当日有净值、有变动的），
 * 差个零点几亿会让 K 线末端和页面上的净额对不上。
 */
try {
  const latest = JSON.parse(
    readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'latest.json'), 'utf8')
  );
  const i = history.flowDates.indexOf(latest.date);
  if (i >= 0) {
    for (const lb of latest.baskets || []) {
      const target = (history.baskets || []).find((x) => x.id === lb.id);
      if (target && typeof lb.amt === 'number') target.flow[i] = lb.amt;
    }
  }
} catch {
  /* 没有 latest 就跳过 */
}

// 末端覆盖过篮子值，aggregate 要跟着再合成一次，否则和柱子对不上
{
  const i = history.flowDates.indexOf(latestDate());
  if (i >= 0) {
    let sum = 0;
    for (const id of BROAD_IDS) {
      const b = (history.baskets || []).find((x) => x.id === id);
      if (b && typeof b.flow[i] === 'number') sum += b.flow[i];
    }
    history.aggregate[i] = Math.round(sum * 100) / 100;
  }
}

/*
 * 债券板块序列。
 * 这一块原来只在 latest.json 里有当天值，没法参与「单一数据源」，
 * 所以按固定成分（bonds.json）重算一遍历史，和宽基篮子同一套算法。
 */
try {
  const bondDefs = JSON.parse(readFileSync(BONDS, 'utf8')).bonds || [];
  const out = bondDefs.map((b) => ({ id: b.id, name: b.name, flow: [] }));
  for (let i = 0; i < flowDates.length; i++) {
    const f = flowByDate.get(flowDates[i]);
    for (let k = 0; k < bondDefs.length; k++) {
      if (!f) {
        out[k].flow.push(null);
        continue;
      }
      let sum = 0;
      let hit = 0;
      for (const code of bondDefs[k].codes) {
        const v = f.byCode.get(code);
        if (v != null) {
          sum += v;
          hit++;
        }
      }
      out[k].flow.push(hit ? Math.round(sum * 100) / 100 : null);
    }
  }
  history.bonds = out;
  console.log(`债券：${out.length} 个板块`);
} catch (err) {
  console.warn(`债券序列重算跳过：${err.message}`);
}

history.updated = new Date().toISOString();
history.navBasis = 'unit-nav'; // 标记：aggregate / 篮子已改为净值口径

/*
 * 两份都要写：页面读的是 public/ 那份（构建时原样拷进 dist），
 * src/ 那份是给脚本和构建期用的。只写 src 会出现
 * 「卡片是新数、K线是旧数」——2026-12-03 就是这么错的。
 */
writeFileSync(HIST, JSON.stringify(history));
const PUB_HIST = join(ROOT, 'public', 'data', 'etf-share', 'history.json');
mkdirSync(join(ROOT, 'public', 'data', 'etf-share'), { recursive: true });
writeFileSync(PUB_HIST, JSON.stringify(history));
console.log('✔ history.json 已写回（src + public）');
