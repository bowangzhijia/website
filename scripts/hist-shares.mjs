/**
 * 行业成分历史份额补抓器（断点续传）。
 *
 * 用途：把行业明细的历史从 250 天扩展到 2021 年起的全量，
 *       供 FlowTable 的日/周/月/季/年回测使用。
 *
 * 原理：按「日全市场」抓份额（沪市 commonQuery 每日 1 请求、
 *       深市 fund_jjgm 每日约 55 页）——这个模式是日常抓取天天跑的，
 *       深交所耐受性远高于按代码查（txtDm，实测必被限流）。
 *
 * 产物：data/etf-share/hist-shares/YYYY-MM.json
 *       { month: "2024-05", data: { "2024-05-06": { "510300": 21867000000, ... } } }
 * 进度：data/etf-share/hist-shares/progress.json
 *       { done: { "2024-05": { sh: true, sz: true } } } —— 沪深分开记，可单独补
 *
 * 命令：
 *   node scripts/hist-shares.mjs                          # 跑全部缺口（沪+深）
 *   node scripts/hist-shares.mjs --limit=3                # 只跑 3 个月就停（挂机分批用）
 *   node scripts/hist-shares.mjs --sz-only                # 只补深市（沪市缺口补完后快）
 *
 * 注意：跑这个请在网络稳定时挂机（全程约 500MB 流量、合计 8-10 小时），
 *       可分多次跑，进度按月记录，断电重跑不会重复抓。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');

const args = {};
for (const a of process.argv.slice(2)) {
  if (a.startsWith('--from=')) args.from = a.slice(7);
  if (a.startsWith('--to=')) args.to = a.slice(5);
  if (a.startsWith('--limit=')) args.limit = Number(a.slice(8)) || 0;
  if (a === '--sz-only') args.szOnly = true;
  if (a.startsWith('--dates=')) args.dates = a.slice(8).split(',');
}

// 自包含：不 import etf-share.mjs（它底部直接跑 main，被 import 会触发主流程）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const H_SSE = { 'User-Agent': UA, Referer: 'https://www.sse.com.cn/', Origin: 'https://www.sse.com.cn' };
const H_SZSE_FUND = { 'User-Agent': UA, Referer: 'https://fund.szse.cn/' };

const toShares = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) : 0;
};

async function fetchJson(url, headers, label, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
      const text = await res.text();
      if (!text.trim()) throw new Error('空响应体');
      if (res.status === 403) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return JSON.parse(text);
    } catch (e) {
      if (i === tries) {
        console.warn(`   ${label}：${e.message}`);
        return null;
      }
      await sleep(800 * i);
    }
  }
  return null;
}

function sseUrl(date) {
  return (
    'https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L' +
    `&STAT_DATE=${date}&pageHelp.pageSize=10000&pageHelp.pageNo=1` +
    '&pageHelp.beginPage=1&pageHelp.cacheSize=1&pageHelp.endPage=1'
  );
}

async function fetchSse(date) {
  const j = await fetchJson(sseUrl(date), H_SSE, `上交所 ${date}`);
  const rows = j?.result || [];
  const map = new Map();
  for (const r of rows) {
    const code = String(r.SEC_CODE || '').trim();
    const share = toShares(r.TOT_VOL);
    if (!code || !share) continue;
    map.set(code, { code, name: String(r.SEC_NAME || '').trim(), market: 'sh', share, type: r.ETF_TYPE || '' });
  }
  return map;
}

async function fetchSzseShares(date) {
  const base =
    'https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fund_jjgm' +
    `&TABKEY=tab1&txtStart=${date}&txtEnd=${date}`;
  const first = await fetchJson(`${base}&PAGENO=1`, H_SZSE_FUND, `深交所份额 ${date} p1`);
  if (!first?.[0]) return new Map();

  const pageCount = Number(first[0]?.metadata?.pagecount || 1);
  const map = new Map();
  const take = (rows) => {
    for (const r of rows || []) {
      const code = String(r.fund_code || '').trim();
      const name = String(r.security_short_name || '').trim();
      const share = toShares(r.current_size);
      const isEtf = /^15\d{4}$/.test(code) && /ETF/i.test(name);
      if (!isEtf || !share) continue;
      map.set(code, { code, name, market: 'sz', share, type: '' });
    }
  };
  take(first[0].data);
  for (let p = 2; p <= pageCount; p++) {
    const j = await fetchJson(`${base}&PAGENO=${p}`, H_SZSE_FUND, `深交所份额 p${p}`);
    if (!j?.[0]) break;
    take(j[0].data);
    await sleep(300);
  }
  return map;
}

// 交易日历直接用宽基全历史的时间轴（2016 年起）
const ROOT2 = join(dirname(fileURLToPath(import.meta.url)), '..');
const hist = JSON.parse(readFileSync(join(ROOT2, 'src', 'data', 'etf-share', 'history.json'), 'utf8'));
const ALL_DATES = hist.dates;

// 回溯起点：2021-01-01（更早的行业 ETF 几乎不存在，抓了也是空的）
const START = args.from || '2021-01-01';
const END = args.to || ALL_DATES[ALL_DATES.length - 1];
const TARGET_DATES = args.dates ? args.dates.filter(Boolean) : ALL_DATES.filter((d) => d >= START && d <= END);

// 按月分组
const byMonth = new Map();
for (const d of TARGET_DATES) {
  const m = d.slice(0, 7);
  if (!byMonth.has(m)) byMonth.set(m, []);
  byMonth.get(m).push(d);
}
const MONTHS = [...byMonth.keys()].sort().reverse(); // 新→旧：最近的数据先抓，用户能先回测近期

mkdirSync(OUT_DIR, { recursive: true });
const progPath = join(OUT_DIR, 'progress.json');
const prog = existsSync(progPath) ? JSON.parse(readFileSync(progPath, 'utf8')) : { done: {} };
const saveProg = () => writeFileSync(progPath, JSON.stringify(prog, null, 2));

const doneSh = (m) => prog.done[m]?.sh === true;
const doneSz = (m) => prog.done[m]?.sz === true;

console.log(`补抓区间 ${START} ~ ${END}（${TARGET_DATES.length} 个交易日，${MONTHS.length} 个月）`);
console.log(`沪市缺口 ${MONTHS.filter((m) => !doneSh(m)).length} 个月 | 深市缺口 ${MONTHS.filter((m) => !doneSz(m)).length} 个月`);

let processed = 0;
const limit = args.limit || Infinity;

for (const month of MONTHS) {
  if (processed >= limit) break;
  const days = byMonth.get(month);
  const file = join(OUT_DIR, month + '.json');
  const slice = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { month, data: {} };

  // ---- 沪市 ----
  if (!args.szOnly && (args.dates || !doneSh(month))) {
    console.log(`[${month}] 沪市 ${days.length} 天…`);
    let shOk = true;
    for (const d of days) {
      if (slice.data[d]?.__sh) continue;
      try {
        const map = await fetchSse(d);
        const row = slice.data[d] || {};
        for (const [code, v] of map) {
          if (!v.share) continue;
          row[code] = v.share;
        }
        row.__sh = true;
        slice.data[d] = row;
        await sleep(150);
      } catch (e) {
        shOk = false;
        console.warn(`  沪市 ${d} 失败（重跑本命令会补）: ${e.message}`);
        await sleep(3000);
      }
    }
    if (shOk) prog.done[month] = { ...(prog.done[month] || {}), sh: true };
    else prog.done[month] = { ...(prog.done[month] || {}), shPartial: true };
    saveProg();
    processed++;
  }

  // ---- 深市 ----
  if (args.dates || !doneSz(month)) {
    console.log(`[${month}] 深市 ${days.length} 天（每天约 55 页，稍慢）…`);
    let szOk = true;
    for (const d of days) {
      const row = slice.data[d] || {};
      if (row.__sz) continue;
      try {
        const map = await fetchSzseShares(d);
        for (const [code, v] of map) {
          if (!v.share) continue;
          row[code] = v.share;
        }
        row.__sz = true;
        slice.data[d] = row;
        await sleep(200);
      } catch (e) {
        szOk = false;
        console.warn(`  深市 ${d} 失败（重跑本命令会补）: ${e.message}`);
        await sleep(3000);
      }
    }
    if (szOk) prog.done[month] = { ...(prog.done[month] || {}), sz: true };
    else prog.done[month] = { ...(prog.done[month] || {}), szPartial: true };
    saveProg();
    processed++;
  }

  writeFileSync(file, JSON.stringify(slice));
  const sizeKb = Math.round(JSON.stringify(slice).length / 1024);
  console.log(`[${month}] ✔ 已存 ${month}.json（${sizeKb}KB）`);
}

console.log(`\n本轮完成。剩余缺口：沪 ${MONTHS.filter((m) => !doneSh(m)).length} 个月 / 深 ${MONTHS.filter((m) => !doneSz(m)).length} 个月`);
console.log('全部补完后，跑 node scripts/etf-share.mjs 即可将行业历史合并进 history.json');
