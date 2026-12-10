/**
 * 篮子成交额看板的数据。
 *
 * 用途：监控当天有没有异常放量，快速判断主力是不是在出货。
 * 口径：把一个篮子里所有成分 ETF 的当天成交额相加。
 *
 * 数据来源：东财日 K（收盘价 + 成交额），一次请求拿一只 ETF 的全部历史，
 * 不用逐日抓。快照里只有份额和收盘价，没有成交额，所以单独建一条线。
 *
 * 命令：node scripts/etf-turnover.mjs
 *       node scripts/etf-turnover.mjs --all   （把全部行业也算上）
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'src', 'data', 'etf-share');
const PUB = join(ROOT, 'public', 'data', 'etf-share');
const ALL = process.argv.includes('--all');

// 先做这几个，跑通了再加 --all
const START_GROUPS = ['hs300', 'sz50', 'zz500', 'zz1000', 'a500', 'kc50', 'cyb'];
const START_INDS = ['semiconductor', 'telecom'];

const basketsJson = JSON.parse(readFileSync(join(D, 'baskets.json'), 'utf8')).baskets || [];
const latest = JSON.parse(readFileSync(join(D, 'latest.json'), 'utf8'));

/** 组：{ id, name, codes[], lead }，lead 是规模最大的那只 */
const groups = [];

for (const b of basketsJson) {
  if (!START_GROUPS.includes(b.id)) continue;
  groups.push({ id: b.id, name: b.name, codes: b.codes || [] });
}

for (const ind of latest.industries || []) {
  if (!ALL && !START_INDS.includes(ind.id)) continue;
  groups.push({ id: ind.id, name: ind.name, codes: (ind.members || []).map((m) => m.c) });
}

// 规模最大的那只当「代表 ETF」：用 latest 里的规模（亿元）
const scaleOf = new Map();
for (const b of latest.baskets || []) for (const m of b.members || []) scaleOf.set(m.c, m.sc ?? 0);
for (const ind of latest.industries || [])
  for (const m of ind.members || []) if (!scaleOf.has(m.c)) scaleOf.set(m.c, m.sc ?? 0);

const codes = [...new Set(groups.flatMap((g) => g.codes))];
console.log(`分组 ${groups.length} 个，成分 ${codes.length} 只，开始抓日 K…`);

const UA = { 'User-Agent': 'Mozilla/5.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 每只 ETF：日期 → { c 收盘, a 成交额(元) } */
const series = new Map();

async function fetchOne(code) {
  const market = /^(5|6|9)/.test(code) ? '1' : '0';
  const url =
    'https://push2his.eastmoney.com/api/qt/stock/kline/get' +
    `?secid=${market}.${code}&klt=101&fqt=0&beg=20250101&end=20500101` +
    '&fields1=f1,f2,f3&fields2=f51,f53,f56,f57';
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { headers: UA });
      const j = await res.json();
      const ks = j?.data?.klines;
      if (!Array.isArray(ks) || !ks.length) return null;
      const m = new Map();
      for (const line of ks) {
        const p = line.split(',');
        // 日期, 收盘, 成交量, 成交额
        m.set(p[0], { c: Number(p[1]), a: Number(p[3]) });
      }
      return m;
    } catch {
      await sleep(1500 * (attempt + 1)); // 东财会限流，退避要够长
    }
  }
  return null;
}

let done = 0;
let fail = 0;
for (const code of codes) {
  const m = await fetchOne(code);
  if (m) series.set(code, m);
  else fail++;
  done++;
  if (done % 20 === 0) console.log(`   ${done}/${codes.length}（失败 ${fail}）`);
  await sleep(500); // 太快会被东财限流，200 只大约 2 分钟
}

// 时间轴 = 所有成分出现过的日期并集（升序）
const dateSet = new Set();
for (const m of series.values()) for (const d of m.keys()) dateSet.add(d);
const dates = [...dateSet].sort();

const round = (v) => Math.round(v * 100) / 100;

const out = groups.map((g) => {
  // 代表 ETF：规模最大的那只
  const lead = [...g.codes].sort((a, b) => (scaleOf.get(b) || 0) - (scaleOf.get(a) || 0))[0];
  const leadSeries = series.get(lead);

  const hitArr = [];
  const turnover = dates.map((d) => {
    let sum = 0;
    let hit = 0;
    for (const code of g.codes) {
      const v = series.get(code)?.get(d);
      if (v && v.a > 0) {
        sum += v.a;
        hit++;
      }
    }
    hitArr.push(hit);
    return hit ? round(sum / 1e8) : null; // 亿元
  });

  const price = dates.map((d) => {
    const v = leadSeries?.get(d);
    return v ? v.c : null;
  });

  const chg = price.map((p, i) => {
    if (p == null) return null;
    for (let k = i - 1; k >= 0; k--) {
      const prev = price[k];
      if (prev) return round(((p - prev) / prev) * 100);
    }
    return null;
  });

  return {
    id: g.id,
    name: g.name,
    lead: { code: lead, name: (latest.rows || []).find((r) => r.c === lead)?.n || lead },
    turnover,
    hit: hitArr,
    total: g.codes.length,
    price,
    chg,
  };
});

const payload = { updated: new Date().toISOString(), dates, groups: out };
const body = JSON.stringify(payload);
mkdirSync(PUB, { recursive: true });
writeFileSync(join(D, 'turnover.json'), body);
writeFileSync(join(PUB, 'turnover.json'), body);

console.log(
  `✔ 写入 turnover.json：${groups.length} 组 × ${dates.length} 天（${dates[0]} ~ ${
    dates[dates.length - 1]
  }），失败 ${fail} 只`
);
