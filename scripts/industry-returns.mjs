/**
 * 行业历年涨跌幅（自然年：年末收盘 ÷ 上年末收盘 − 1，最新年为今年以来）
 *
 * 行业口径与站内行业篮子一致：26 个方向，各取东财行业板块或中证/国证指数日线（价格指数，不含分红）。
 * 输出：src/data/etf-share/industry-returns.json + public/data/etf-share/industry-returns.json
 *
 * 用法：node scripts/industry-returns.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'industry-returns.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'industry-returns.json');

const LIST = [
  ['半导体', '90.BK1036'],
  ['医药', '1.000933'],
  ['机器人', '90.BK1408'],
  ['军工', '90.BK0490'],
  ['光伏', '2.931151'],
  ['新能源', '90.BK0493'],
  ['电力', '90.BK0428'],
  ['港股科技', '2.931574'],
  ['通信', '90.BK1215'],
  ['传媒', '90.BK0486'],
  ['银行', '90.BK0475'],
  ['证券', '90.BK0473'],
  ['酒', '0.399997'],
  ['旅游', '90.BK0485'],
  ['农林牧渔', '90.BK0433'],
  ['消费', '1.000932'],
  ['钢铁', '90.BK0479'],
  ['石油', '90.BK0464'],
  ['煤炭', '90.BK0437'],
  ['能源化工', '90.BK1206'],
  ['黄金', '90.BK1617'],
  ['白银', '90.BK1616'],
  ['有色', '90.BK0478'],
  ['化工', '90.BK0538'],
  ['地产', '90.BK0451'],
  ['红利', '1.000922'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchKline(secid) {
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
    `&fields1=f1,f2&fields2=f51,f53&klt=101&fqt=0&beg=20130101&end=20500101&lmt=6000`;
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(15000),
      });
      const j = await r.json();
      const lines = j.data?.klines || [];
      if (lines.length) {
        return lines
          .map((s) => {
            const a = s.split(',');
            return [a[0], Number(a[1])];
          })
          .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x[0]) && x[1] > 0);
      }
    } catch {}
    await sleep(500 * (k + 1));
  }
  return [];
}

/** 每年最后一个交易日收盘价 */
function yearEnds(points) {
  const m = new Map();
  for (const [d, v] of points) m.set(d.slice(0, 4), v);
  return m;
}

const allYearSet = new Set();
const items = [];
let latestDate = '';
for (const [name, secid] of LIST) {
  const pts = await fetchKline(secid);
  if (!pts.length) {
    console.error(`${name} 抓取失败，跳过`);
    items.push({ name, code: secid, ok: false, returns: {} });
    continue;
  }
  const ends = yearEnds(pts);
  const lastD = pts[pts.length - 1][0];
  if (lastD > latestDate) latestDate = lastD;
  const years = [...ends.keys()].sort();
  const returns = {};
  for (let i = 1; i < years.length; i++) {
    const y = years[i];
    const prevEnd = ends.get(years[i - 1]);
    const cur = ends.get(y);
    // 只在“完整跨自然年”的收盘价都齐时才计算；2026 用最新价
    if (!prevEnd || !cur) continue;
    returns[y] = +((cur / prevEnd - 1) * 100).toFixed(2);
    allYearSet.add(y);
  }
  // 最新年（未结束）用最新收盘价
  if (lastD) {
    const ly = lastD.slice(0, 4);
    const prev = ends.get(String(+ly - 1));
    if (prev && !returns[ly]) {
      returns[ly] = +((pts[pts.length - 1][1] / prev - 1) * 100).toFixed(2);
      allYearSet.add(ly);
    }
  }
  items.push({ name, code: secid, ok: true, lastDate: lastD, last: pts[pts.length - 1][1], returns });
  await sleep(150);
}

const years = [...allYearSet].sort();
const out = {
  updated: new Date().toISOString(),
  latestDate,
  years,
  items,
  note: '自然年涨跌幅 = 年末收盘 ÷ 上年末收盘 − 1（最新一年为今年以来，按最新交易日收盘）；价格指数，不含分红。',
};

const json = JSON.stringify(out);
for (const p of [OUT, PUB]) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, json);
}
const latest = years[years.length - 1];
console.log(`已写入 ${OUT}：${items.filter((x) => x.ok).length}/${LIST.length} 个行业，年份 ${years[0]}~${latest}，最新交易日 ${latestDate}`);
