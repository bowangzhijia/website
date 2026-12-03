/**
 * 生成沪深300 全部 ETF 的每日份额追踪数据。
 *
 * 输出：src/data/etf-share/shares-hs300.json
 *   { dates: [...最近 N 个交易日], items: [{ c, n, scale, s, series: [每日 Δ份额(亿份)] }] }
 *
 * 只读 hist-shares 与 latest，不动任何现有数据。
 * 命令：node scripts/shares-hs300.mjs
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HS_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'shares-hs300.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'shares-hs300.json');
const DAYS = 0; // 0 = 全部

const baskets = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'baskets.json'), 'utf8')).baskets;
const latest = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'latest.json'), 'utf8'));
const snapMap = new Map(latest.rows.map((r) => [r.c, r]));
const hs300 = baskets.find((b) => b.id === 'hs300');
const codes = new Set(hs300.codes);

/*
 * 深市当天没发布时，latest.rows 里没有那几只，直接跳过会导致整列消失——
 * 表格上看起来像"这只 ETF 不存在"，比显示「未出」更误导。
 * 从最近几天的每日快照里捞名字，保证列一直在。
 */
const NAME_SRC = join(ROOT, 'src', 'data', 'etf-share', 'daily');
const nameMap = new Map();
if (existsSync(NAME_SRC)) {
  const files = readdirSync(NAME_SRC)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .slice(-15);
  for (const f of files) {
    try {
      const snap = JSON.parse(readFileSync(join(NAME_SRC, f), 'utf8'));
      for (const it of snap.items || []) {
        if (it?.code && it?.name && !nameMap.has(it.code)) nameMap.set(it.code, it.name);
      }
    } catch {
      /* 坏文件跳过 */
    }
  }
}

// 拼份额
const shareMap = new Map();
for (const f of readdirSync(HS_DIR)) {
  if (!f.endsWith('.json') || f === 'progress.json') continue;
  const j = JSON.parse(readFileSync(join(HS_DIR, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = new Map();
    for (const [code, share] of Object.entries(row)) {
      if (!code.startsWith('__') && codes.has(code)) m.set(code, share);
    }
    if (m.size) shareMap.set(d, m);
  }
}

/*
 * 用每日快照覆盖最近这些天：hist-shares 是补历史用的，当天数据只会进 daily/，
 * 不覆盖的话表就永远停在上一交易日（用户看到的「沪市更新了、表没动」）。
 * partial 的日子（深市还没发布）只取沪市，深市留空显示「—」，不拿昨天的值凑数。
 */
const DAY_DIR = join(ROOT, 'src', 'data', 'etf-share', 'daily');
if (existsSync(DAY_DIR)) {
  for (const f of readdirSync(DAY_DIR)) {
    if (!f.endsWith('.json')) continue;
    const d = f.replace('.json', '');
    let snap;
    try {
      snap = JSON.parse(readFileSync(join(DAY_DIR, f), 'utf8'));
    } catch {
      continue;
    }
    const m = new Map();
    for (const it of snap.items || []) {
      if (!it?.code || !(it.share > 0) || !codes.has(it.code)) continue;
      if (snap.partial && it.market === 'sz') continue; // 深市未更新的旧值，别混进来
      m.set(it.code, it.share);
    }
    if (m.size) shareMap.set(d, m);
  }
}

const allDates = [...shareMap.keys()].sort();
// 只取最后一段连续的日期（hist-shares 中间有断档，跨断档的 Δ份额 会是假值）
let start = allDates.length - 1;
while (start > 0) {
  const gap = (Date.parse(allDates[start]) - Date.parse(allDates[start - 1])) / 86400000;
  if (gap > 15) break; // 国庆/春节最长假期约 9-10 天，超过 15 天才是真断档
  start--;
}
let dates = allDates.slice(start);
if (DAYS > 0) dates = dates.slice(-(DAYS + 1));
console.log(`日期 ${dates[0]} ~ ${dates[dates.length - 1]}（${dates.length} 天）`);

const items = [];
for (const c of hs300.codes) {
  const r = snapMap.get(c);
  // series = 每日 Δ份额（用于看申赎规模）；shares = 当日绝对份额（用于判断这笔申赎相对盘子有多大）
  const series = [];
  const shares = [];
  for (let i = 1; i < dates.length; i++) {
    const s1 = shareMap.get(dates[i - 1])?.get(c);
    const s2 = shareMap.get(dates[i])?.get(c);
    series.push(s1 && s2 ? Math.round(((s2 - s1) / 1e8) * 100) / 100 : null);
    shares.push(s2 ? Math.round((s2 / 1e8) * 100) / 100 : null);
  }
  const lastShare = shareMap.get(dates[dates.length - 1])?.get(c);
  // 历史一条都没有、latest 里也没有，才真的不要这只
  if (!series.some((v) => v !== null) && !r) continue;
  items.push({
    c,
    n: r?.n || nameMap.get(c) || c,
    scale: r?.sc ?? null,
    s: lastShare ? Math.round((lastShare / 1e8) * 100) / 100 : null,
    px: r?.px ?? null,
    series,
    shares,
  });
}
/*
 * 列顺序：按 2026-12-02 收盘的规模从大到小排一次，之后固定。
 * 不每天重排——规模天天变，重排会让列左右跳，同一只 ETF 每次都得重新找。
 * 以后新增的品种（不在表里）按规模排到最后。
 */
const ORDER = [
  '510300', '510310', '510330', '159919', '159925', '515330', '510360',
  '159673', '510350', '515380', '515390', '515660', '159300', '510380',
  '510320', '510390', '563520', '515310', '561930', '515360', '515130',
  '510370', '515350', '159393', '159330',
];

items.sort((a, b) => {
  const ia = ORDER.indexOf(a.c);
  const ib = ORDER.indexOf(b.c);
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return (b.scale || 0) - (a.scale || 0);
});

const out = { updated: new Date().toISOString(), dates: dates.slice(1), items };
writeFileSync(OUT, JSON.stringify(out));
writeFileSync(PUB, JSON.stringify(out));
console.log(`✔ ${items.length} 只沪深300 ETF × ${out.dates.length} 天已生成`);
console.log('\n前 5 大（最近一天份额变化）:');
items.slice(0, 5).forEach((x) => {
  const v = x.series[x.series.length - 1];
  // 深市当天没数据时 scale 是 null，打印时会炸（数据已经写盘了，但脚本非零退出）
  const sc = x.scale == null ? '—' : `${x.scale.toFixed(0)}亿`;
  const dv = v == null ? '未出' : `${v > 0 ? '+' : ''}${v}亿份`;
  console.log(`  ${x.n.padEnd(22)} ${sc}  ${dv}`);
});
