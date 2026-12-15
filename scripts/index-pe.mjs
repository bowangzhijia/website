/**
 * 指数市盈率（TTM，中证指数公司官方口径）→ pe.json
 *
 * 为什么用 TTM：指数估值官方就按 TTM 发布，历史序列完整、可算分位。
 * 静态 PE 滞后最多 15 个月，动态 PE 没有统一算法，都无法做分位。
 *
 * 数据源：中证指数官网 /csindex-home/perf/indexCsiDsPe（返回列名 peg，实为市盈率）
 * 创业板指（399006）属于深证指数公司，中证这边没有，单独标 N/A。
 *
 * 命令：node scripts/index-pe.mjs
 */

import { writeFileSync, mkdirSync, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'pe.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'pe.json');

/** 篮子 id → 中证指数代码（官方全称可在返回值里核对） */
const MAP = [
  { id: 'hs300', name: '沪深300', code: '000300' },
  { id: 'sz50', name: '上证50', code: '000016' },
  { id: 'zz500', name: '中证500', code: '000905' },
  { id: 'zz1000', name: '中证1000', code: '000852' },
  { id: 'a500', name: '中证A500', code: '000510' },
  { id: 'kc50', name: '科创50', code: '000688' },
  { id: 'cyb', name: '创业板指', code: '399006' },
];

const UA = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.csindex.com.cn/' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPe(code) {
  const r = await fetch(`https://www.csindex.com.cn/csindex-home/perf/indexCsiDsPe?indexCode=${code}`, {
    headers: UA,
  });
  const j = await r.json().catch(() => ({}));
  return (j.data || [])
    .map((x) => ({ d: x.tradeDate, pe: Number(x.peg) }))
    .filter((x) => /^\d{8}$/.test(x.d || '') && x.pe > 0)
    .sort((a, b) => a.d.localeCompare(b.d));
}

const pct = (sorted, v) => (sorted.length ? (sorted.filter((x) => x <= v).length / sorted.length) * 100 : null);
const round = (v, n = 1) => (v == null ? null : Math.round(v * 10 ** n) / 10 ** n);

const out = { updated: new Date().toISOString(), items: [] };
/** 每条指数完整日线序列：{ id: [[日期, PE], ...] }，供页面做 日/周/月/季/年 汇总 */
const histSeries = {};

/** 创业板指不在中证官网，自己算：Σ成分股总市值 ÷ Σ成分股净利润(TTM) */
async function computeCyb() {
  const key =
    process.env.HITHINK_FINANCE_API_KEY ||
    (existsSync(join(ROOT, '.env.local'))
      ? (readFileSync(join(ROOT, '.env.local'), 'utf8').match(/HITHINK_FINANCE_API_KEY\s*=\s*(.+)/)?.[1] || '').trim()
      : '');
  if (!key) return null;
  try {
    const r = await fetch('https://fuyao.aicubes.cn/api/a-share-index/constituents/ths-stock-list?thscode=399006.SZ', {
      headers: { 'X-api-key': key },
    });
    const j = await r.json();
    const codes = (j.data?.item || []).map((x) => x.thscode);
    if (!codes.length) return null;
    let cap = 0;
    let np = 0;
    for (let i = 0; i < codes.length; i += 50) {
      const secids = codes
        .slice(i, i + 50)
        .map((c) => {
          const [t, ex] = c.split('.');
          return (ex === 'SH' ? '1.' : '0.') + t;
        })
        .join(',');
      const q = await fetch(
        `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f20,f115&secids=${secids}`,
        { headers: { 'User-Agent': 'Mozilla/5.0' } }
      );
      const qj = await q.json();
      for (const row of qj.data?.diff || []) {
        const c = Number(row.f20);
        const pe = Number(row.f115);
        if (!c || !pe || !isFinite(pe)) continue;
        cap += c;
        np += c / pe;
      }
      await sleep(150);
    }
    if (!cap || !np) return null;
    let pct5y = null;
    try {
      const now = Date.now();
      const ir = await fetch(
        `https://fuyao.aicubes.cn/api/fund/performance/indicators-historical?thscode=159915.SZ&start=${now - 10 * 864e5}&end=${now}`,
        { headers: { 'X-api-key': key } }
      );
      const ij = await ir.json();
      const arr = (ij.data?.item || []).filter((x) => x.track_index_pe_ttm_five_year_percentile != null);
      if (arr.length) pct5y = round(arr[arr.length - 1].track_index_pe_ttm_five_year_percentile, 1);
    } catch {}
    return { pe: round(cap / np, 2), n: codes.length, pct5y };
  } catch {
    return null;
  }
}

for (const m of MAP) {
  if (m.id === 'cyb') {
    const c = await computeCyb();
    if (c) {
      const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      out.items.push({
        id: m.id,
        name: m.name,
        code: m.code,
        pe: c.pe,
        date: today,
        pct5y: c.pct5y,
        pctAll: null,
        note: 'PE 为成分股加总自算（Σ总市值 ÷ Σ净利润TTM）；分位取同花顺 5 年口径',
      });
      console.log(`${m.name.padEnd(6)} PE ${c.pe}  自算（${c.n} 只成分）`);
    } else {
      out.items.push({ id: m.id, name: m.name, code: m.code, pe: null, date: null, pct5y: null, pctAll: null, note: '自算失败，需同花顺 API Key' });
    }
    continue;
  }
  const list = await fetchPe(m.code);
  await sleep(200);
  if (!list.length) {
    out.items.push({ id: m.id, name: m.name, code: m.code, pe: null, date: null, pct5y: null, pctAll: null, note: '无数据' });
    console.log(`${m.name}  无数据`);
    continue;
  }
  const last = list[list.length - 1];
  const allVals = list.map((x) => x.pe);
  // 近 5 年 = 最后一条日期往前推 5 年
  const cutoff = new Date(Date.parse(last.d.slice(0, 4) + '-' + last.d.slice(4, 6) + '-' + last.d.slice(6, 8)) - 5 * 365.25 * 86400e3)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, '');
  const v5 = list.filter((x) => x.d >= cutoff).map((x) => x.pe);
  const item = {
    id: m.id,
    name: m.name,
    code: m.code,
    pe: round(last.pe, 2),
    date: last.d.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'),
    pct5y: round(pct(v5, last.pe)),
    pctAll: round(pct(allVals, last.pe)),
    note: '',
  };
  histSeries[m.id] = list.map((x) => [x.d.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'), x.pe]);
  if (m.id === 'kc50' || m.id === 'cyb') item.highVol = true;
  out.items.push(item);
  console.log(`${m.name.padEnd(6)} PE ${item.pe}  ${item.date}  近5年分位 ${item.pct5y}%  全历史分位 ${item.pctAll}%`);
}

writeFileSync(OUT, JSON.stringify(out, null, 1));

// 把完整日线 PE 序列写进 pe-history.json（页面按 日/周/月/季/年 聚合）
try {
  const hp = join(ROOT, 'src', 'data', 'etf-share', 'pe-history.json');
  const payload = { updated: new Date().toISOString(), series: histSeries };
  writeFileSync(hp, JSON.stringify(payload));
  mkdirSync(dirname(join(ROOT, 'public', 'data', 'etf-share', 'pe-history.json')), { recursive: true });
  copyFileSync(hp, join(ROOT, 'public', 'data', 'etf-share', 'pe-history.json'));
} catch {}
mkdirSync(dirname(PUB), { recursive: true });
copyFileSync(OUT, PUB);

// 更新 history.json？不需要：历史 PE 现算，图里只显示当日值
void OUT;
