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
import { writeFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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
      if (v) out.push({ d, shares: v / 1e8 }); // 亿份
    }
  }
  // 同一天可能出现在多个月份文件里（跨月补录），按日期去重，后者覆盖
  const m = new Map();
  for (const x of out) m.set(x.d, x.shares);
  return [...m.entries()].map(([d, shares]) => ({ d, shares })).sort((a, b) => a.d.localeCompare(b.d));
}

const funds = {};
for (const code of codes) {
  process.stdout.write(`持有人结构 ${code} … `);
  const rows = await fetchHolder(code);
  const daily = loadDailyShares(code);
  const disc = new Map(rows.map((r) => [r.d, r]));
  const points = [];
  for (const { d, shares } of daily) {
    let ratio;
    let flag = 'interp'; // disc=披露日, interp=相邻披露线性插值, est=披露日之后按日份额变动推算
    let estAmt = null;
    if (disc.has(d)) {
      ratio = disc.get(d);
      flag = 'disc';
    } else if (d < rows[0].d) {
      ratio = rows[0];
      flag = 'extrap';
    } else if (d > rows[rows.length - 1].d) {
      // 披露日之后：ETF 份额只能通过一级市场申赎变化，申赎方是机构（及联接基金/做市商等），
      // 个人只能在二级市场买卖、不改变总份额。
      // 所以：个人 / 内部 份额保持在披露日的值不变，机构份额 = 当日总份额 − 个人 − 内部。
      const rep = rows[rows.length - 1];
      const repTotal = daily.find((x) => x.d === rep.d)?.shares ?? 0;
      void repTotal;
      if (!estAmt) {
        const t = (rep.total ?? (rep.inst + rep.indiv + rep.internal)) || 0;
        estAmt = {
          indivFixed: (t * rep.indiv) / 100,
          internalFixed: (t * rep.internal) / 100,
        };
      }
      const inst = Math.max(0, shares - estAmt.indivFixed - estAmt.internalFixed);
      ratio = {
        inst: (inst / shares) * 100,
        indiv: (estAmt.indivFixed / shares) * 100,
        internal: (estAmt.internalFixed / shares) * 100,
        estAmt,
      };
      flag = 'est';
    } else {
      const prev = [...rows].reverse().find((r) => r.d < d);
      const next = rows.find((r) => r.d > d);
      const t = (Date.parse(d) - Date.parse(prev.d)) / (Date.parse(next.d) - Date.parse(prev.d));
      const lerp = (a, b) => a + (b - a) * t;
      ratio = { inst: lerp(prev.inst, next.inst), indiv: lerp(prev.indiv, next.indiv), internal: lerp(prev.internal, next.internal) };
    }
    const inst = ratio.estAmt ? Math.max(0, shares - ratio.estAmt.indivFixed - ratio.estAmt.internalFixed) : (shares * ratio.inst) / 100;
    const indiv = ratio.estAmt ? ratio.estAmt.indivFixed : (shares * ratio.indiv) / 100;
    const internal = ratio.estAmt ? ratio.estAmt.internalFixed : (shares * ratio.internal) / 100;
    points.push({
      d,
      inst: +inst.toFixed(2),
      indiv: +indiv.toFixed(2),
      internal: +internal.toFixed(2),
      shares: +shares.toFixed(2),
      pi: +ratio.inst.toFixed(2),
      pv: +ratio.indiv.toFixed(2),
      pn: +ratio.internal.toFixed(2),
      f: flag,
    });
  }
  console.log(`披露 ${rows.length} 期 | 日份额 ${daily.length} 天${daily.length ? '（' + daily[0].d + ' ~ ' + daily[daily.length - 1].d + '）' : ''}`);
  if (rows.length) funds[code] = { name: names[code] || code, lastReport: rows[rows.length - 1].d, points };
  await sleep(250);
}

const out = { updated: new Date().toISOString(), funds };
for (const p of [OUT, PUB]) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(out));
}
console.log(`已写入 ${OUT}`);
