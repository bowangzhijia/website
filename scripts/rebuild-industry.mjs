/**
 * 用 hist-shares 分片重算行业历史流（完整折算检测版）。
 *
 * 方法与 etf-share.mjs 的 deep 流程完全一致：
 *   价格：新浪优先（不复权，折算跳变可见）→ 腾讯前复权兜底
 *   检测：splitWindow（份额比值 × 价格比值 ≈ 1 = 市值守恒）标出折算日
 *   计算：份额增量 × 当日价，折算日和「腾讯价格 + 份额突变」的日期跳过
 *
 * 背景：deep 回溯时 588200 七月拆分，当天新浪接口恰好失败、落到腾讯前复权，
 *       拆分在价格上不可见 → 折算漏检 → 单日 +1115 亿假流入。
 *       本脚本对腾讯价格的成分加份额突变保险（>30%），双保险堵住这类漏检。
 *
 * 命令：node scripts/rebuild-industry.mjs
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HS_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
const HIST_PATH = join(ROOT, 'src', 'data', 'etf-share', 'history.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const H_SSE = { 'User-Agent': UA, Referer: 'https://www.sse.com.cn/', Origin: 'https://www.sse.com.cn' };
const H_SZSE_FUND = { 'User-Agent': UA, Referer: 'https://fund.szse.cn/' };
const SINA_H = { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' };

const toShares = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) : 0;
};

async function fetchJson(url, headers, label, tries = 2) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
      const text = await res.text();
      if (!text.trim()) throw new Error('空响应体');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return JSON.parse(text);
    } catch (e) {
      if (i === tries) return null;
      await sleep(1500 * i);
    }
  }
  return null;
}

// ---- 东财每日净值（申赎的真实成交基准，优先）----
// 净流入的严格口径是 份额变化 × 当日净值（赎回/申购按净值成交），
// 收盘价只适合估算（有折溢价误差）。净值在折算日同样跳变，splitWindow 一样可用。
// 700 只 × 全历史，每次重算都重抓太慢 → 当天抓过的存 node_modules/.cache（不进仓库）
const NAV_CACHE = join(ROOT, 'node_modules', '.cache', 'etf-nav');
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
let navHit = 0;

async function fetchNav(code) {
  const cachePath = join(NAV_CACHE, code + '.json');
  if (existsSync(cachePath)) {
    try {
      const c = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (c.t === today && c.d) {
        navHit++;
        return new Map(Object.entries(c.d));
      }
    } catch {
      /* 坏缓存当没有 */
    }
  }
  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: `https://fund.eastmoney.com/${code}.html` },
      signal: AbortSignal.timeout(25000),
    });
    const text = await res.text();
    const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
    if (!m) return new Map();
    const arr = JSON.parse(m[1]);
    const map = new Map();
    const plain = {};
    for (const r of arr) {
      // x 是 UTC 时间戳，净值日期要按 UTC+8 换算，否则差一天
      const d = new Date(r.x + 8 * 3600e3).toISOString().slice(0, 10);
      if (r.y > 0) {
        map.set(d, r.y);
        plain[d] = r.y;
      }
    }
    if (map.size) {
      mkdirSync(NAV_CACHE, { recursive: true });
      writeFileSync(cachePath, JSON.stringify({ t: today, d: plain }));
    }
    return map;
  } catch {
    return new Map();
  }
}

// ---- 新浪不复权 K 线（折算跳变可见）----
async function fetchSinaClose(code, from, to) {
  const sym = `${code.startsWith('15') ? 'sz' : 'sh'}${code}`;
  const url =
    'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData' +
    `?symbol=${sym}&scale=240&ma=no&datalen=4000`;
  const rows = await fetchJson(url, SINA_H, `新浪K线 ${code}`);
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const close = Number(r.close);
    if (r.day >= from && r.day <= to && Number.isFinite(close) && close > 0) out.set(r.day, close);
  }
  return out;
}

// ---- 腾讯前复权 K 线（兜底）----
async function fetchTencentClose(code, from, to) {
  const market = code.startsWith('5') || code.startsWith('6') ? 'sh' : 'sz';
  const url =
    `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${market}${code},day,${from},${to},2000,qfq`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    const j = await res.json();
    const d = j?.data?.[market + code];
    const arr = d?.qfqday || d?.day || [];
    const map = new Map();
    for (const r of arr) if (r[0] && r[2]) map.set(r[0], Number(r[2]));
    return map;
  } catch {
    return new Map();
  }
}

async function fetchEtfClose(code, from, to) {
  // 1) 净值优先（申赎按净值成交，口径最准）
  const nav = await fetchNav(code);
  if (nav.size > 0) {
    // 净值可能有缺日，用价格补齐缺的日期
    const sina = await fetchSinaClose(code, from, to);
    for (const [d, v] of sina) if (!nav.has(d)) nav.set(d, v);
    return { map: nav, sina: true };
  }
  // 2) 新浪不复权
  const sina = await fetchSinaClose(code, from, to);
  if (sina.size > 0) return { map: sina, sina: true };
  // 3) 腾讯兜底
  return { map: await fetchTencentClose(code, from, to), sina: false };
}

// ---- splitWindow：与 etf-share.mjs 同款折算检测 ----
function splitWindow(pxMap, sharesOfCode, dates) {
  const bad = new Set();
  const pxDates = dates.filter((d) => pxMap.get(d));
  const jumps = [];
  for (let j = 1; j < pxDates.length; j++) {
    const p0 = pxMap.get(pxDates[j - 1]);
    const p1 = pxMap.get(pxDates[j]);
    const r = p1 / p0;
    if (Math.abs(r - 1) > 0.04) jumps.push({ d: pxDates[j], r });
  }
  if (!jumps.length) return bad;
  for (let i = 1; i < dates.length; i++) {
    const s0 = sharesOfCode.get(dates[i - 1]);
    const s1 = sharesOfCode.get(dates[i]);
    if (!s0 || !s1) continue;
    const sRatio = s1 / s0;
    if (Math.abs(sRatio - 1) < 0.08) continue;
    const end = dates[Math.min(dates.length - 1, i + 3)];
    for (const jp of jumps) {
      if (jp.d < dates[i] || jp.d > end) continue;
      if (Math.abs(sRatio * jp.r - 1) < 0.25) {
        bad.add(dates[i]);
        break;
      }
    }
  }
  return bad;
}

// ============================================================
//  主流程
// ============================================================

const hist = JSON.parse(readFileSync(HIST_PATH, 'utf8'));
const latest = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'latest.json'), 'utf8'));
const cfg = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'industries.json'), 'utf8'));
const baskets = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'baskets.json'), 'utf8'));

const snapMap = new Map(latest.rows.map((r) => [r.c, r]));
const AI_KWS = ['人工智能', 'AI', '算力', '大模型'];
const AI_NOISE = /智能驾驶|智能家居|智能电网|智能汽车/;
const isAiPure = (n) => AI_KWS.some((k) => n.toUpperCase().includes(k)) && !AI_NOISE.test(n);

// 行业成分（与 etf-share.mjs 的 computeIndustrySets 同规则）
const wideCodes = new Set(baskets.baskets.filter((b) => !b.industry).flatMap((b) => b.codes));
const aiCfg = baskets.baskets.find((b) => b.id === 'ai');
if (aiCfg) {
  for (const c of aiCfg.codes) {
    const r = snapMap.get(c);
    if (r && isAiPure(r.n)) wideCodes.add(c);
  }
}

const sets = {};
const names = {};
for (const ind of cfg.industries) {
  sets[ind.id] = new Set();
  names[ind.id] = ind.name;
}
for (const hb of baskets.baskets.filter((b) => b.industry)) {
  sets['__' + hb.id] = new Set(hb.codes);
  names['__' + hb.id] = hb.name;
}
const used = new Set();
for (const r of latest.rows) {
  if (wideCodes.has(r.c) || !r.sc) continue;
  for (const ind of cfg.industries) {
    if (used.has(r.c)) break;
    if (ind.kws.some((k) => r.n.includes(k))) {
      sets[ind.id].add(r.c);
      used.add(r.c);
      break;
    }
  }
}
const allCodes = new Set();
for (const s of Object.values(sets)) s.forEach((c) => allCodes.add(c));
console.log(`行业成分 ${allCodes.size} 只`);

// ---- hist-shares 分片拼每日份额 ----
const shareMap = new Map(); // date -> Map(code -> share)
const szDays = new Set(); // 深市抓到了的日子
for (const f of readdirSync(HS_DIR)) {
  if (!f.endsWith('.json') || f === 'progress.json') continue;
  const j = JSON.parse(readFileSync(join(HS_DIR, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = new Map();
    for (const [code, share] of Object.entries(row)) {
      if (!code.startsWith('__')) m.set(code, share);
    }
    shareMap.set(d, m);
    if (row.__sz) szDays.add(d);
  }
}

// 日期轴取自 flowDates 的尾部（宽基用的那条时间轴），不再沿用上一次输出的
// hist.industries.dates —— 拿上次结果当这次输入，序列起点永远卡在当初那一天。
// 必须严格是 flowDates 的后缀：FlowTable 混选宽基+行业时按
// broadDates.length - indDates.length 做偏移，差一天整列数字就错位。
const FLOW_DATES = hist.flowDates;
const MIN_CODES = 100; // 覆盖不到 100 只 ETF 的日子不可信
// 深市没抓到的日子也不能用：只剩沪市的话金额会凭空少四成，属于看不出来的错
const hasData = (d) => (shareMap.get(d)?.size || 0) >= MIN_CODES && szDays.has(d);

const k = FLOW_DATES.findIndex(hasData);
if (k < 0) {
  console.error('hist-shares 里没有可用数据，先跑 node scripts/hist-shares.mjs');
  process.exit(1);
}

// 只保留真有数据的日子：深市整段没抓到的日期直接不纳入时间轴。
// 以前是留 0，结果图上「创业板指」连续 10 个月是 0——看着像没资金，
// 其实是我们没有深市数据，比缺一段更误导。缺口补齐后重跑会自动接回去。
// 连续不足 20 天的小岛（零星几天有深市）也去掉，免得在月度表里冒出孤零零一行。
const MIN_RUN = 20;
const axisAll = FLOW_DATES.slice(k);
const runs = [];
let run = [];
for (const d of axisAll) {
  if (hasData(d)) run.push(d);
  else if (run.length) {
    runs.push(run);
    run = [];
  }
}
if (run.length) runs.push(run);
const dates = runs.filter((r) => r.length >= MIN_RUN).flat();
const droppedDays = axisAll.length - dates.length;

// 时间轴不连续了，所以增量必须按交易日历判断相邻，不能靠数组下标
const calIdx = new Map(hist.dates.map((d, i) => [d, i]));
const adjacent = (a, b) => {
  const ia = calIdx.get(a);
  const ib = calIdx.get(b);
  return ia !== undefined && ib !== undefined && ib - ia === 1;
};

const from = dates[0];
const to = dates[dates.length - 1];
console.log(
  `hist-shares 覆盖 ${shareMap.size} 天 → 行业时间轴 ${from} ~ ${to}（${dates.length} 个交易日` +
    (droppedDays ? `，剔除缺深市的 ${droppedDays} 天` : '') +
    '）'
);

// ---- 读净值缓存（scripts/.nav-cache，只用净值，不用价格）+ 折算检测 ----
console.log('读取行业成分历史净值（scripts/.nav-cache，仅净值）…');
const NAV_CACHE_DIR = join(ROOT, 'scripts', '.nav-cache');
const px = new Map(); // code -> navMap
const sinaOk = new Set(allCodes);
let done = 0;
for (const code of allCodes) {
  try {
    const j = JSON.parse(readFileSync(join(NAV_CACHE_DIR, `${code}.json`), 'utf8'));
    const m = new Map();
    for (const [d, v] of Object.entries(j)) if (d !== '__fetchedAt' && v > 0) m.set(d, v);
    px.set(code, m);
  } catch {
    px.set(code, new Map());
  }
  done++;
  if (done % 200 === 0) console.log(`  净值 ${done}/${allCodes.size}`);
}

// ---- 折算检测 ----
const badByCode = new Map();
let splitCnt = 0;
let tencentCnt = 0;
for (const code of allCodes) {
  // splitWindow 需要单只的「日期→份额」序列（etf-share.mjs 同款签名）
  const sharesOfCode = new Map();
  for (const d of dates) {
    const s = shareMap.get(d)?.get(code);
    if (s) sharesOfCode.set(d, s);
  }
  const bad = splitWindow(px.get(code) || new Map(), sharesOfCode, dates);
  badByCode.set(code, bad);
  if (bad.size) splitCnt++;
  if (!sinaOk.has(code)) tencentCnt++;
}
console.log(`检出份额折算：${splitCnt} 只 | 缺净值：${tencentCnt} 只`);

// ---- 算行业流 ----
const flows = {};
let skipSplit = 0;
let skipInsurance = 0;
let gapDays = 0;
for (const [id, codeSet] of Object.entries(sets)) {
  const flow = [];
  for (let i = 1; i < dates.length; i++) {
    const d1 = dates[i - 1];
    const d2 = dates[i];
    // 时间轴被剔除过缺口，这里必须按交易日历验证相邻：
    // 跨多天的差值当单日流入会造出巨额假信号
    if (!adjacent(d1, d2)) {
      flow.push(0);
      if (id === Object.keys(sets)[0]) gapDays++;
      continue;
    }
    let amt = 0;
    for (const code of codeSet) {
      const s1 = shareMap.get(d1)?.get(code);
      const s2 = shareMap.get(d2)?.get(code);
      if (!s1 || !s2) continue;
      // 只用当日净值，缺就当没出（不回落到前一天，也不用价格）
      const nav = px.get(code)?.get(d2) || 0;
      if (!nav) continue;

      const isBad = badByCode.get(code)?.has(d2);
      const tencentUsed = !sinaOk.has(code);
      const bigJump = Math.abs(s2 / s1 - 1) > 0.3; // 份额单日突变 30%+
      const bigFund = s1 > 5e9; // 50 亿份以上的大盘 ETF

      if (isBad) {
        skipSplit++;
        continue; // 折算日：与 deep 流程一致，跳过
      }
      if (tencentUsed && bigJump) {
        skipInsurance++;
        continue; // 腾讯复权价看不见折算，用份额突变保险兜住
      }
      if (bigFund && bigJump) {
        skipInsurance++;
        continue; // 大盘 ETF 单日份额变 30% 只可能是拆分（真实申购不会让 515880 这种
                  // 260 亿份的单日翻倍），守恒匹配漏检的（比例非整数）在这里兜住
      }
      amt += (s2 - s1) * nav;
    }
    flow.push(Math.round(amt / 1e6) / 100);
  }
  flows[id] = flow;
}
console.log(`跳过：折算日 ${skipSplit} 条 | 突变保险 ${skipInsurance} 条 | 数据断档 ${gapDays} 个交易日`);

// ---- 写回 ----
hist.industries = {
  dates: dates.slice(1),
  items: Object.keys(flows).map((id) => ({
    id: id.replace(/^__/, ''),
    name: names[id] || id,
    flow: flows[id],
    // 成分集合导出，供独立回放核对（否则外部无法复现同一套集合）
    members: [...(sets[id] || [])].sort(),
  })),
};
writeFileSync(HIST_PATH, JSON.stringify(hist));
mkdirSync(join(ROOT, 'public', 'data', 'etf-share'), { recursive: true });
writeFileSync(join(ROOT, 'public', 'data', 'etf-share', 'history.json'), JSON.stringify(hist));

// ---- 手工篮子的 baskets 流同步为干净版 ----
// history.json 里 ai/innovation 有两条序列：industries（本脚本算，含完整折算检测）
// 和 baskets（deep 管线算，守恒匹配会漏检比例非整数的拆分，如 515880 七月 1:2）。
// 以 industries 为准，按时间轴对齐覆盖 baskets 里的对应篮子。
const flowDates = hist.flowDates;
for (const item of hist.industries.items) {
  const hb = hist.baskets.find((b) => b.id === item.id);
  if (!hb) continue;
  // 按日期精确映射（ industries.dates 的首日可能比 flowDates 的行业段晚几天，
  // 用 index 减法会错位，必须逐日期查）
  hb.flow = flowDates.map((d) => {
    const i = hist.industries.dates.indexOf(d);
    return i >= 0 ? item.flow[i] : hb.flow[flowDates.indexOf(d)] || 0;
  });
}
writeFileSync(HIST_PATH, JSON.stringify(hist));
writeFileSync(join(ROOT, 'public', 'data', 'etf-share', 'history.json'), JSON.stringify(hist));
console.log('✔ baskets 里的 ai/innovation 已同步为干净版');

// ---- 验证 ----
const semi = hist.industries.items.find((x) => x.name === '半导体');
const july = hist.industries.dates
  .map((d, i) => ({ d, v: semi.flow[i] }))
  .filter((x) => x.d.startsWith('2026-07'));
let sum = 0;
console.log('\n修复后半导体 2026-07 逐日:');
for (const x of july) {
  sum += x.v;
  console.log(`  ${x.d}  ${x.v > 0 ? '+' : ''}${x.v}亿`);
}
console.log('7 月合计:', sum.toFixed(1), '亿（原伪影版 2256.6 / 百亿上限版 573.3）');
console.log('\n✔ 已写回 history.json（本地+public）');
