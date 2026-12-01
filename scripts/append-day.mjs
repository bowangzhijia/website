/**
 * 把 latest.json 里某一天的当日值追加进 history.json 的时间轴。
 *
 * 用途：Actions 抓到的当日数据（latest）比 history 序列新时，用它补齐。
 * 只追加新日期，不动历史值；宽基和行业两条时间轴分别处理。
 *
 * 命令：node scripts/append-day.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HIST = join(ROOT, 'src', 'data', 'etf-share', 'history.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'history.json');
const LATEST = join(ROOT, 'src', 'data', 'etf-share', 'latest.json');

const h = JSON.parse(readFileSync(HIST, 'utf8'));
const l = JSON.parse(readFileSync(LATEST, 'utf8'));
const day = l.date;

let added = [];

// 宽基时间轴
if (!h.flowDates.includes(day)) {
  h.flowDates.push(day);
  for (const b of h.baskets) {
    const item = (l.baskets || []).find((x) => x.id === b.id);
    b.flow.push(item ? item.d : 0);
  }
  if (!h.dates.includes(day)) {
    h.dates.push(day);
    h.dates.sort();
  }
  added.push(`宽基 ${day}`);
}

// 行业时间轴
if (!h.industries.dates.includes(day)) {
  h.industries.dates.push(day);
  for (const it of h.industries.items) {
    const item = (l.industries || []).find((x) => x.id === it.id);
    it.flow.push(item ? item.flow : 0);
  }
  added.push(`行业 ${day}`);
}

writeFileSync(HIST, JSON.stringify(h));
writeFileSync(PUB, JSON.stringify(h));

console.log(added.length ? `已追加: ${added.join(' / ')}` : `${day} 已在时间轴里`);
console.log(`宽基时间轴 ${h.flowDates.length} 天 | 行业时间轴 ${h.industries.dates.length} 天`);
