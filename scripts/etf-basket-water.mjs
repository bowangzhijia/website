/**
 * 宽基篮子「合计份额水位」
 *
 * 按 src/data/etf-share/baskets.json 的宽基篮子，把同指数所有 ETF 的每日份额
 * （经份额折算前复权，按最新口径）加总，得到「该宽基合计份额」及水位。
 * 份额只随申购/赎回变化，不受净值涨跌影响。
 *
 * 输出：src/data/etf-share/basket-water.json + public/data/etf-share/basket-water.json
 * 用法：node scripts/etf-basket-water.mjs
 */
import { writeFileSync, mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'basket-water.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'basket-water.json');
const BASKET_IDS = ['hs300', 'sz50', 'zz500', 'zz1000', 'a500', 'kc50', 'cyb'];

const basketsCfg = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'baskets.json'), 'utf8')).baskets || [];
const baskets = BASKET_IDS.map((id) => basketsCfg.find((b) => b.id === id)).filter(Boolean);
const needed = new Set(baskets.flatMap((b) => b.codes));

// 历史净值：优先用仓库外缓存恢复的 nav-history.json，其次 scripts/.nav-cache
let navHistory = {};
const nhPath = join(ROOT, 'src', 'data', 'etf-share', 'nav-history.json');
if (existsSync(nhPath)) {
  try {
    navHistory = JSON.parse(readFileSync(nhPath, 'utf8'));
  } catch {}
}
function navMapOf(code) {
  const m = new Map();
  const raw = navHistory[code];
  if (raw && typeof raw === 'object') for (const [d, v] of Object.entries(raw)) if (v) m.set(d, v);
  if (!m.size) {
    const f = join(ROOT, 'scripts', '.nav-cache', `${code}.json`);
    if (existsSync(f)) {
      try {
        const j = JSON.parse(readFileSync(f, 'utf8'));
        for (const [d, v] of Object.entries(j)) if (d !== '__fetchedAt' && v) m.set(d, v);
      } catch {}
    }
  }
  return m;
}

// 一次性读取 hist-shares，只收集篮子成员
const series = new Map(); // code -> Map(date -> shares 亿份)
const dir = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
for (const f of readdirSync(dir)) {
  if (!f.endsWith('.json') || f === 'progress.json') continue;
  let j;
  try {
    j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  } catch {
    continue;
  }
  for (const [d, row] of Object.entries(j.data || {})) {
    for (const code of needed) {
      const v = row[code];
      if (!v) continue;
      let m = series.get(code);
      if (!m) series.set(code, (m = new Map()));
      m.set(d, v / 1e8);
    }
  }
}

const sharedDay = new Map();
const annAll = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'ann-splits.json'), 'utf8')).codes || {};
  } catch {
    return {};
  }
})();

/** 检测份额折算（拆分/合并）
 *  主依据：公告（折算/拆分/合并），在公告日附近找份额实际跳变日与比例；
 *  兜底：无公告但份额、净值同日大幅反向变动且市值守恒（误差 <3%）。
 *  返回 [{d, ratio, ...}]，ratio 为份额折算比例（份额新/旧 ≈ 1/ratio，如 1:0.5 合并记 0.5）
 */
function detectSplits(code, daily) {
  const navMap = navMapOf(code);
  if (!navMap.size || daily.length < 2) return [];
  const navDates = [...navMap.keys()].sort();
  const navOn = (d) => {
    let lo = 0, hi = navDates.length - 1, best = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (navDates[mid] <= d) { best = navDates[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return best ? navMap.get(best) : null;
  };
  const NICE = [0.2, 0.25, 0.3, 0.4, 0.5, 0.667, 0.75, 0.8, 1.2, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const snapRatio = (rn) => {
    let best = rn, bd = 1e9;
    for (const x of NICE) {
      const dist = Math.abs(rn - x) / x;
      if (dist < bd) { bd = dist; best = x; }
    }
    return bd <= 0.05 ? best : Math.round(rn * 100) / 100;
  };
  const events = [];
  const usedDays = new Set();
  const ratioOn = (i) => {
    const s0 = daily[i - 1].shares, s1 = daily[i].shares;
    if (!s0 || !s1) return null;
    const rs = s1 / s0;
    const n0 = navOn(daily[i - 1].d), n1 = navOn(daily[i].d);
    if (!n0 || !n1) return { rs, rn: null, s0, s1, n0, n1 };
    return { rs, rn: n0 / n1, s0, s1, n0, n1 };
  };

  // 1) 公告驱动
  const annList = (annAll[code] || []).filter((a) => /(份额折算|份额拆分|份额合并)/.test(a.t) && !/军工|分级/.test(a.t));
  const annDates = [...new Set(annList.map((a) => a.d))].sort();
  const clusters = [];
  for (const d of annDates) {
    const last = clusters[clusters.length - 1];
    if (last && Date.parse(d) - Date.parse(last.to) <= 30 * 864e5) last.to = d;
    else clusters.push({ from: d, to: d });
  }
  for (const c of clusters) {
    const lo = new Date(Date.parse(c.from) - 12 * 864e5).toISOString().slice(0, 10);
    const hi = new Date(Date.parse(c.to) + 7 * 864e5).toISOString().slice(0, 10);
    let bestI = -1, bestScore = 0;
    for (let i = 1; i < daily.length; i++) {
      const d = daily[i].d;
      if (d < lo || d > hi) continue;
      const r = ratioOn(i);
      if (!r || Math.abs(r.rs - 1) < 0.05) continue;
      // 有净值时校验反向（允许跳变当日市场波动带来的偏差）
      if (r.rn && (Math.abs(r.rn - 1) < 0.05 || Math.abs(r.rs / r.rn - 1) > 0.3)) continue;
      const score = Math.abs(r.rs - 1);
      if (score > bestScore) { bestScore = score; bestI = i; }
    }
    if (bestI < 0) continue;
    const r = ratioOn(bestI);
    const rn = r.rn ?? r.rs;
    const d = daily[bestI].d;
    if (usedDays.has(d)) continue;
    usedDays.add(d);
    events.push({ d, ratio: +snapRatio(rn).toFixed(4), sharesBefore: +r.s0.toFixed(2), sharesAfter: +r.s1.toFixed(2), navBefore: r.n0 ?? 0, navAfter: r.n1 ?? 0, ann: true });
  }
  // 2) 数据兜底（未入库公告的拆分）
  for (let i = 1; i < daily.length; i++) {
    const d = daily[i].d;
    if (usedDays.has(d)) continue;
    const r = ratioOn(i);
    if (!r || !r.rn) continue;
    if (Math.abs(r.rs - 1) < 0.15 || Math.abs(r.rn - 1) < 0.15) continue;
    if (Math.abs(r.rs / r.rn - 1) > 0.03) continue; // 市值守恒要很严，避免暴跌日误判
    const sp = { d, ratio: +snapRatio(r.rn).toFixed(4), sharesBefore: +r.s0.toFixed(2), sharesAfter: +r.s1.toFixed(2), navBefore: r.n0, navAfter: r.n1, ann: false };
    // 同一天多只基金一起“守恒”基本是市场极端行情，不是折算
    sharedDay.set(d, (sharedDay.get(d) || 0) + 1);
    if (sharedDay.get(d) > 1) { events.splice(events.findIndex((x) => x.d === d && x.ann === false), 1); }
    else events.push(sp);
  }
  return events.sort((a, b) => a.d.localeCompare(b.d));
}

/** 前复权：折算日之前的历史份额 × 折算比例（多次累乘） */
function applyForwardAdj(points, splits) {
  const sorted = [...splits].sort((a, b) => a.d.localeCompare(b.d));
  return points.map((p) => {
    let factor = 1;
    for (const sp of sorted) if (sp.d > p.d) factor *= sp.ratio;
    factor = Math.round(factor * 1e6) / 1e6;
    return { d: p.d, shares: +(p.shares * factor).toFixed(4), factor };
  });
}

const out = { updated: new Date().toISOString(), baskets: {} };
for (const b of baskets) {
  const perCode = [];
  const splitLog = [];
  for (const code of b.codes) {
    const m = series.get(code);
    if (!m || !m.size) continue;
    const raw = [...m.entries()].sort((a, c) => a[0].localeCompare(c[0])).map(([d, v]) => ({ d, shares: +v.toFixed(4) }));
    const sp = detectSplits(code, raw);
    for (const x of sp) splitLog.push({ code, ...x });
    perCode.push(applyForwardAdj(raw, sp));
  }
  // 统一日期轴：任一成员有数据的交易日；缺失日按前值填充
  const dateSet = new Set();
  for (const pts of perCode) for (const p of pts) dateSet.add(p.d);
  const dates = [...dateSet].sort();
  const maps = perCode.map((pts) => new Map(pts.map((p) => [p.d, p.shares])));
  const lastVal = new Array(maps.length).fill(null);
  const points = [];
  for (const d of dates) {
    let sum = 0;
    let any = false;
    for (let i = 0; i < maps.length; i++) {
      const v = maps[i].get(d);
      if (v != null) lastVal[i] = v;
      if (lastVal[i] != null) {
        sum += lastVal[i];
        any = true;
      }
    }
    if (!any) continue;
    points.push({ d, s: +sum.toFixed(2) });
  }
  out.baskets[b.id] = {
    name: b.name,
    desc: b.desc || '',
    n: b.codes.length,
    used: perCode.length,
    splits: splitLog.sort((x, y) => x.d.localeCompare(y.d)),
    points,
  };
  console.log(`宽基合计 ${b.id} ${b.name}：成员 ${perCode.length}/${b.codes.length} | ${points.length} 天 | 折算 ${splitLog.length} 次${splitLog.length ? '（' + splitLog.map((x) => x.code + ' ' + x.d + ' 1:' + x.ratio).join('，') + '）' : ''}`);
}

const json = JSON.stringify(out);
for (const p of [OUT, PUB]) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, json);
}
console.log(`已写入 ${OUT}`);
