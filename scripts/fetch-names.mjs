/**
 * 拉一份 ETF 全称表，写到 src/data/etf-share/names.json。
 *
 * 为什么要这张表：交易所接口只给简称（「300ETF」），东财的名字时有时无，
 * 页面上就会出现「300ETF」和「沪深300ETF华泰柏瑞」混着的情况。
 * 天天基金这份全表是静态的，一次拿全，品种有增删时重跑一次就行。
 *
 * 命令：node scripts/fetch-names.mjs
 */

import { writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'names.json');

const URL = 'https://fund.eastmoney.com/js/fundcode_search.js';

const res = await fetch(URL, {
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://fund.eastmoney.com/',
  },
});
if (!res.ok) {
  console.error(`拉取失败：HTTP ${res.status}`);
  process.exit(1);
}

const raw = (await res.text()).replace(/^\uFEFF/, '');
const start = raw.indexOf('[');
const end = raw.lastIndexOf(']');
if (start < 0 || end < 0) {
  console.error('返回内容不是预期的数组');
  process.exit(1);
}

/** [代码, 拼音, 名称, 类型, 全拼] */
const rows = JSON.parse(raw.slice(start, end + 1));

const map = {};
for (const x of rows) {
  const code = x[0];
  const name = x[2];
  // 只要场内 ETF（沪 51/52/56/58、深 15/16），别把场外联接基金混进来
  if (!/^(15|16|51|52|56|58)\d{4}$/.test(code)) continue;
  if (!/ETF/.test(name)) continue;
  if (!map[code]) map[code] = name;
}

writeFileSync(OUT, JSON.stringify(map));
console.log(`✔ ${Object.keys(map).length} 只 ETF 名称 → ${(statSync(OUT).size / 1024).toFixed(0)}KB`);
