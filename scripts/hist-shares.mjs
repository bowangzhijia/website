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
  if (a === '--sh-only') args.shOnly = true;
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

// 覆盖阈值：低于这个条数说明接口没真给数据（403/空响应/限流），不能当成"当天无 ETF"。
// 沪市门槛只能取 20：2013 年全市场才 41 只 ETF，定高了老数据全被判成抓取失败。
const SH_MIN = 20;
const SZ_MIN = 50;
const SZ_CONC = 2; // 分页并发路数
const SZ_GAP = 120; // 每批之间歇多久（毫秒）——压太狠会被判爬虫整段封 IP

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
  // 沪市 2021 年起每交易日都有 200+ 只 ETF，少于阈值就是抓失败
  return { map, ok: map.size >= SH_MIN };
}

/** 按日抓深市：单日查询 2024 年以前偶发返回 0 条（接口把窗口掐了），失败就放宽成区间再筛当天 */
async function fetchSzseShares(date, widen = 0) {
  const start = widen ? addDays(date, -widen) : date;
  const end = widen ? addDays(date, widen) : date;
  const base =
    'https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fund_jjgm' +
    `&TABKEY=tab1&txtStart=${start}&txtEnd=${end}`;
  const first = await fetchJson(`${base}&PAGENO=1`, H_SZSE_FUND, `深交所份额 ${date} p1`);
  if (!first?.[0]) return { map: new Map(), ok: false, resp: false };

  const pageCount = Number(first[0]?.metadata?.pagecount || 1);
  const map = new Map();
  const take = (rows) => {
    for (const r of rows || []) {
      // 区间查询会混进前后几天的数据，必须只留当天
      if (String(r.size_date || '') !== date) continue;
      const code = String(r.fund_code || '').trim();
      const name = String(r.security_short_name || '').trim();
      const share = toShares(r.current_size);
      const isEtf = /^15\d{4}$/.test(code) && /ETF/i.test(name);
      if (!isEtf || !share) continue;
      map.set(code, { code, name, market: 'sz', share, type: '' });
    }
  };
  take(first[0].data);
  // 分页并发抓。深交所按行为判爬虫：并发高、间隔短会被整段掐线
  // （2026-12-01 用 4 路并发跑 20 分钟就被封了 IP 段），所以间隔留足
  const pages = [];
  for (let p = 2; p <= pageCount; p++) pages.push(p);
  for (let i = 0; i < pages.length; i += SZ_CONC) {
    const batch = pages.slice(i, i + SZ_CONC);
    const rs = await Promise.all(
      batch.map((p) => fetchJson(`${base}&PAGENO=${p}`, H_SZSE_FUND, `深交所份额 ${date} p${p}`))
    );
    for (const j of rs) if (j?.[0]) take(j[0].data);
    if (i + SZ_CONC < pages.length) await sleep(SZ_GAP);
  }
  return { map, ok: map.size >= SZ_MIN, resp: true };
}

function addDays(date, n) {
  const t = new Date(date + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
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
const fileOf = (m) => join(OUT_DIR, m + '.json');
/** 扫分片，返回已带 __sh / __sz 标记的日期集合 */
const monthScan = (m) => {
  const sh = new Set();
  const sz = new Set();
  if (!existsSync(fileOf(m))) return { sh, sz };
  try {
    const j = JSON.parse(readFileSync(fileOf(m), 'utf8'));
    for (const [d, row] of Object.entries(j.data || {})) {
      if (row?.__sh) sh.add(d);
      if (row?.__sz) sz.add(d);
    }
  } catch {
    /* 坏文件当成空 */
  }
  return { sh, sz };
};
const progPath = join(OUT_DIR, 'progress.json');
const prog = existsSync(progPath) ? JSON.parse(readFileSync(progPath, 'utf8')) : { done: {} };
const saveProg = () => writeFileSync(progPath, JSON.stringify(prog, null, 2));

// ---- 进度自检：progress.json 曾经领先于真实数据（2021-11 记着 sh:true 却没文件）。
//      以分片实际内容为准，对不上就把该月的标记清掉重抓。
let progFixed = 0;
for (const [m, flags] of Object.entries(prog.done || {})) {
  const scan = monthScan(m);
  const need = (byMonth.get(m) || []).length;
  const quorum = Math.ceil(need * 0.8);
  if (flags.sh && (scan.sh.size < quorum || !scan.sh.size)) {
    delete flags.sh;
    progFixed++;
  }
  if (flags.sz && (scan.sz.size < quorum || !scan.sz.size)) {
    delete flags.sz;
    progFixed++;
  }
}
if (progFixed) {
  saveProg();
  console.log(`进度自检：${progFixed} 个月份标记与实际分片不符，已重置重抓`);
}

// 完成判定要看分片实际覆盖，不能只信 progress.json（否则只跑了 2 天的月份会被当成跑完）
const needOf = (m) => Math.ceil(((byMonth.get(m) || []).length || 1) * 0.8);
const doneSh = (m) => prog.done[m]?.sh === true && monthScan(m).sh.size >= needOf(m);
const doneSz = (m) => prog.done[m]?.sz === true && monthScan(m).sz.size >= needOf(m);

console.log(`补抓区间 ${START} ~ ${END}（${TARGET_DATES.length} 个交易日，${MONTHS.length} 个月）`);
console.log(`沪市缺口 ${MONTHS.filter((m) => !doneSh(m)).length} 个月 | 深市缺口 ${MONTHS.filter((m) => !doneSz(m)).length} 个月`);

let processed = 0;
const limit = args.limit || Infinity;

for (const month of MONTHS) {
  if (processed >= limit) break;
  const days = byMonth.get(month);
  const file = fileOf(month);
  const slice = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { month, data: {} };

  // ---- 沪市 ----
  if (!args.szOnly && (args.dates || !doneSh(month))) {
    console.log(`[${month}] 沪市 ${days.length} 天…`);
    let shFail = 0;
    for (const d of days) {
      if (slice.data[d]?.__sh) continue;
      const { map, ok } = await fetchSse(d);
      if (!ok) {
        shFail++;
        console.warn(`  沪市 ${d} 只拿到 ${map.size} 条，判定失败（重跑会补）`);
        await sleep(2000);
        continue;
      }
      const row = slice.data[d] || {};
      for (const [code, v] of map) {
        if (!v.share) continue;
        row[code] = v.share;
      }
      /*
       * 打标记前必须确认真的写进东西了。
       * 踩过的坑：接口 ok 但份额列还是空的（当天还没更新），
       * 结果只写了 __sh 标记、一条数据没有，而且这标记会让以后永远跳过这一天
       * ——2026-12-01 就是这么变成空壳的。
       */
      const got = Object.keys(row).filter((k) => !k.startsWith('__')).length;
      if (got < 400) {
        shFail++;
        console.warn(`  沪市 ${d} 只有 ${got} 条有效份额，判定失败（重跑会补）`);
        delete slice.data[d];
        continue;
      }
      row.__sh = true;
      slice.data[d] = row;
      await sleep(120);
    }
    // 先落盘再记进度：中途被杀时进度不会跑到数据前面
    writeFileSync(file, JSON.stringify(slice));
    if (shFail === 0) prog.done[month] = { ...(prog.done[month] || {}), sh: true };
    else {
      prog.done[month] = { ...(prog.done[month] || {}), shPartial: true };
      console.warn(`  沪市 ${month} 有 ${shFail} 天失败`);
    }
    saveProg();
    processed++;
  }

  // ---- 深市 ----
  if (!args.shOnly && (args.dates || !doneSz(month))) {
    console.log(`[${month}] 深市 ${days.length} 天…`);
    let szFail = 0;
    let consec = 0; // 连续失败：深交所一限流就是整段抓空，硬顶只会白等
    for (const d of days) {
      const row = slice.data[d] || {};
      if (row.__sz) continue;
      // 单日查询没数据就放宽到 ±5 天区间再筛当天（接口偶尔把一日窗口掐空）。
      // 只有接口确实回了东西才值得放宽——整段连不上时再打一遍纯属浪费
      let r = await fetchSzseShares(d);
      if (!r.ok && r.resp) {
        const wide = await fetchSzseShares(d, 5);
        if (wide.ok) r = wide;
      }
      if (!r.ok) {
        szFail++;
        consec++;
        console.warn(`  深市 ${d} 只拿到 ${r.map.size} 条，判定失败（重跑会补）`);
        if (consec >= 3) {
          console.warn(`  深市 ${month} 连续 ${consec} 天抓空，判定被限流，本月先跳过`);
          break;
        }
        await sleep(3000);
        continue;
      }
      consec = 0;
      for (const [code, v] of r.map) {
        if (!v.share) continue;
        row[code] = v.share;
      }
      // 同沪市：没写出东西就不许打完成标记，否则这天会被永久跳过
      const gotSz = Object.keys(row).filter((k) => !k.startsWith('__')).length;
      if (gotSz < 400) {
        szFail++;
        console.warn(`  深市 ${d} 只有 ${gotSz} 条有效份额，判定失败（重跑会补）`);
        continue;
      }
      row.__sz = true;
      slice.data[d] = row;
      await sleep(150);
    }
    writeFileSync(file, JSON.stringify(slice));
    if (szFail === 0) prog.done[month] = { ...(prog.done[month] || {}), sz: true };
    else {
      prog.done[month] = { ...(prog.done[month] || {}), szPartial: true };
      console.warn(`  深市 ${month} 有 ${szFail} 天失败`);
      // 被限流时下一月多半也抓不到，先歇一分钟再试
      if (szFail >= 3) await sleep(60000);
    }
    saveProg();
    processed++;
  }

  writeFileSync(file, JSON.stringify(slice));
  const sizeKb = Math.round(JSON.stringify(slice).length / 1024);
  console.log(`[${month}] ✔ 已存 ${month}.json（${sizeKb}KB）`);
}

console.log(`\n本轮完成。剩余缺口：沪 ${MONTHS.filter((m) => !doneSh(m)).length} 个月 / 深 ${MONTHS.filter((m) => !doneSz(m)).length} 个月`);
console.log('全部补完后，跑 node scripts/etf-share.mjs 即可将行业历史合并进 history.json');
