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
    // K 线同步：从新浪抓上证指数当日 K 线，保证 dates/kline 等长
    try {
      const url = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=10';
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' }, signal: AbortSignal.timeout(15000) });
      const arr = JSON.parse(await res.text());
      const k = arr.find((r) => r.day === day);
      if (k) h.kline.push([k.day, Number(k.open), Number(k.close), Number(k.high), Number(k.low), Number(k.volume)]);
      else h.kline.push(null);
    } catch {
      h.kline.push(null);
    }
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
