/**
 * ETF 持有人结构（机构 / 个人 / 内部 持有比例 + 总份额）
 *
 * 来源：天天基金 F10 持有人结构接口（基金半年报 / 年报披露，每半年一次）
 * 季度缺口：相邻两个披露日之间按线性插值补齐（插值点用虚线/浅色区分）
 * 最新报告期之后：没有披露，不编造，图上自然留空
 *
 * 用法：node scripts/etf-holders.mjs            # 默认基金
 *       node scripts/etf-holders.mjs 510300 159919
 */
import { writeFileSync, mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitWindow } from './lib/split-window.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'holders.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'holders.json');
const UA = 'Mozilla/5.0';

const DEFAULT_CODES = ['510300'];
const codes = process.argv.slice(2).filter(Boolean).length ? process.argv.slice(2).filter(Boolean) : DEFAULT_CODES;
const names = {
  '510300': '沪深300ETF华泰柏瑞',
  '159919': '沪深300ETF嘉实',
  '510310': '沪深300ETF易方达',
  '510330': '沪深300ETF华夏',
  '510500': '中证500ETF南方',
  '512100': '中证1000ETF南方',
  '159915': '创业板ETF易方达',
  '588000': '科创50ETF华夏',
  '510050': '上证50ETF华夏',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stripHtml(s) {
  return s.replace(/<[^>]+>/g, '').trim();
}

async function fetchHolder(code) {
  const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=cyrjg&code=${code}&rt=${Math.random()}`;
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: `https://fundf10.eastmoney.com/cyrjg_${code}.html` },
    signal: AbortSignal.timeout(20000),
  });
  const t = await r.text();
  const m = t.match(/content:"([\s\S]*?)"\s*[,}]/);
  if (!m) return [];
  const html = m[1].replace(/\\"/g, '"').replace(/\\'/g, "'");
  const rows = [];
  const trRe = /<tr>([\s\S]*?)<\/tr>/g;
  let mm;
  while ((mm = trRe.exec(html))) {
    const tds = [...mm[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => stripHtml(x[1]));
    if (tds.length < 5) continue;
    const d = tds[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const num = (v) => parseFloat(v.replace(/[%,]/g, '')) || 0;
    rows.push({ d, inst: num(tds[1]), indiv: num(tds[2]), internal: num(tds[3]), shares: num(tds[4]), total: num(tds[4]) });
  }
  rows.sort((a, b) => a.d.localeCompare(b.d));
  return rows;
}

/** 生成 [from, to] 之间所有季末日期 */
function quarterEnds(from, to) {
  const out = [];
  let y = +from.slice(0, 4);
  const qs = ['03-31', '06-30', '09-30', '12-31'];
  for (; y <= +to.slice(0, 4); y++) {
    for (const q of qs) {
      const d = `${y}-${q}`;
      if (d >= from && d <= to) out.push(d);
    }
  }
  return out;
}

/** 半年报点 → 补齐季度点（线性插值），f=1 表示披露值，f=0 表示插值 */
function buildPoints(rows) {
  if (!rows.length) return [];
  const map = new Map(rows.map((r) => [r.d, r]));
  const last = rows[rows.length - 1].d;
  const all = quarterEnds(rows[0].d, last);
  const out = [];
  for (const d of all) {
    const hit = map.get(d);
    if (hit) {
      out.push({ d, inst: +hit.inst.toFixed(2), indiv: +hit.indiv.toFixed(2), internal: +hit.internal.toFixed(2), shares: +hit.shares.toFixed(2), f: 1 });
      continue;
    }
    const prev = [...rows].reverse().find((r) => r.d < d);
    const next = rows.find((r) => r.d > d);
    if (!prev || !next) continue;
    const t = (Date.parse(d) - Date.parse(prev.d)) / (Date.parse(next.d) - Date.parse(prev.d));
    const lerp = (a, b) => +(a + (b - a) * t).toFixed(2);
    out.push({
      d,
      inst: lerp(prev.inst, next.inst),
      indiv: lerp(prev.indiv, next.indiv),
      internal: lerp(prev.internal, next.internal),
      shares: lerp(prev.shares, next.shares),
      f: 0,
    });
  }
  return out;
}

function loadDailyShares(code) {
  const dir = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json') || f === 'progress.json') continue;
    let j;
    try {
      j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      continue;
    }
    for (const [d, row] of Object.entries(j.data || {})) {
      const v = row[code];
      if (v) out.push([d, v / 1e8]);
    }
  }
  const m = new Map(out);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, shares]) => ({ d, shares: +shares.toFixed(2) }));
}

/** 检测份额折算（拆分/合并）事件：折算是真事件还是被误判？ */
function detectSplits(code, daily) {
  if (typeof readFileSync !== 'function') return [];
  const navFile = join(ROOT, 'scripts', '.nav-cache', `${code}.json`);
  if (!existsSync(navFile)) return [];
  const navRaw = JSON.parse(readFileSync(navFile, 'utf8'));
  const navMap = new Map(Object.entries(navRaw).filter(([k]) => k !== '__fetchedAt'));
  const sMap = new Map(daily.map((x) => [x.d, x.shares]));
  const dates = daily.map((x) => x.d);
  const flagged = splitWindow(navMap, sMap, dates);
  const ann = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'ann-splits.json'), 'utf8')).codes || {};
  const annList = ann[code] || [];
  const NICE = [0.25, 0.5, 0.667, 0.75, 0.8, 1.2, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const out = [];
  for (const d of flagged) {
    const i = dates.indexOf(d);
    if (i <= 0) continue;
    const pd = dates[i - 1];
    const n1 = navMap.get(d);
    const n0 = navMap.get(pd);
    const s1 = sMap.get(d);
    const s0 = sMap.get(pd);
    if (!n1 || !n0 || !s1 || !s0) continue;
    const rs = s1 / s0;
    const rn = n0 / n1;
    const annNear = annList.some((a) => Math.abs(Date.parse(a.d) - Date.parse(d)) <= 20 * 864e5);
    // 没有公告时要求非常强的特征（份额和净值都大比例反向变动），过滤 2015-01-20 那类净值波动误报
    const strong = Math.abs(rs - 1) > 0.25 && Math.abs(rn - 1) > 0.25 && Math.abs(rs / rn - 1) < 0.15;
    if (!annNear && !strong) continue;
    let ratio = rn;
    let best = 0;
    let bd = 1e9;
    for (const x of NICE) {
      const dist = Math.abs(rn - x) / x;
      if (dist < bd) {
        bd = dist;
        best = x;
      }
    }
    if (bd <= 0.08) ratio = best;
    else ratio = Math.round(rn * 100) / 100;
    out.push({ d, ratio, sharesBefore: +s0.toFixed(2), sharesAfter: +s1.toFixed(2), navBefore: n0, navAfter: n1 });
  }
  return out;
}

/** 前复权（以最新口径为基准）：折算日之前的历史份额 × 折算比例（多次折算累乘） */
function applyForwardAdj(daily, splits) {
  const sorted = [...splits].sort((a, b) => a.d.localeCompare(b.d));
  return daily.map((p) => {
    let factor = 1;
    for (const sp of sorted) if (sp.d > p.d) factor *= sp.ratio; // 该日之后发生的折算
    factor = Math.round(factor * 1e6) / 1e6;
    return { ...p, factor, adj: +(p.shares * factor).toFixed(2) };
  });
}

const funds = {};
for (const code of codes) {
  process.stdout.write(`持有人结构 ${code} … `);
  const dailyRaw = loadDailyShares(code);
  const splits = detectSplits(code, dailyRaw);
  const daily = applyForwardAdj(dailyRaw, splits);
  const rows = await fetchHolder(code).catch(() => []);
  const disclosures = rows.map((r) => ({
    d: r.d,
    inst: r.inst,
    indiv: r.indiv,
    internal: r.internal,
    shares: r.shares,
  }));
  console.log(`日份额 ${daily.length} 天 | 披露 ${disclosures.length} 期 | 折算 ${splits.length} 次${splits.length ? '（' + splits.map((x) => x.d + ' 1:' + x.ratio).join('，') + '）' : ''}`);
  if (daily.length) funds[code] = { name: names[code] || code, points: daily, disclosures, splits };
  await sleep(200);
}

const out = { updated: new Date().toISOString(), funds };
for (const p of [OUT, PUB]) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(out));
}
console.log(`已写入 ${OUT}`);
