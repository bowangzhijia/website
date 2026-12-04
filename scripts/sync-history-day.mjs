/**
 * 把 latest.json 里当天的净值口径结果同步进 history.json。
 *
 * 为什么要单独一步：这两个文件是分开存的（看板 / 历史曲线），
 * 只要有一个环节漏了，页面上同一个篮子就会显示两个数
 * （2026-12-04：卡片 +4.83、明细表 +4.81，就是 history 没跟上来）。
 *
 * 接在 npm run build 之前（prebuild），任何一次构建都会先对齐。
 *
 * 命令：node scripts/sync-history-day.mjs
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LATEST = join(ROOT, 'src', 'data', 'etf-share', 'latest.json');
const HIST_SRC = join(ROOT, 'src', 'data', 'etf-share', 'history.json');
const HIST_PUB = join(ROOT, 'public', 'data', 'etf-share', 'history.json');

/** 图上那几个宽基篮子，aggregate 就是它们之和 */
const BROAD = ['hs300', 'sz50', 'zz500', 'zz1000', 'a500', 'kc50', 'cyb'];

if (!existsSync(LATEST) || !existsSync(HIST_SRC)) {
  console.log('缺 latest 或 history，跳过同步');
  process.exit(0);
}

const latest = JSON.parse(readFileSync(LATEST, 'utf8'));
const hist = JSON.parse(readFileSync(HIST_SRC, 'utf8'));
const i = (hist.flowDates || []).indexOf(latest.date);

if (i < 0) {
  // 不静默跳过：history 里缺当天，说明 buildHistory 没跑或跑挂了，
  // 页面会显示「历史没有今天」，这种状态不能发出去。
  console.error(`✖ history 里没有 ${latest.date}，先跑 node scripts/etf-share.mjs --refresh`);
  process.exit(1);
}

let n = 0;
let changed = 0;
for (const lb of latest.baskets || []) {
  const hb = (hist.baskets || []).find((x) => x.id === lb.id);
  if (!hb || !Array.isArray(hb.flow)) continue;
  if (typeof lb.amt !== 'number') continue;
  if (hb.flow[i] !== lb.amt) changed++;
  hb.flow[i] = lb.amt;
  n++;
}

// 债券板块：history 里有序列就同步，没有就跳过（老数据没有这一块）
for (const lb of latest.bonds || []) {
  const hb = (hist.bonds || []).find((x) => x.id === lb.id);
  if (!hb || !Array.isArray(hb.flow)) continue;
  if (typeof lb.flow !== 'number') continue;
  if (hb.flow[i] !== lb.flow) changed++;
  hb.flow[i] = lb.flow;
}

// 行业：history.industries 有自己的一套日期，按日期定位
const indHist = hist.industries;
if (indHist?.dates && Array.isArray(indHist.items)) {
  const j = indHist.dates.indexOf(latest.date);
  if (j >= 0) {
    for (const li of latest.industries || []) {
      const hi = indHist.items.find((x) => x.id === li.id);
      if (!hi || !Array.isArray(hi.flow)) continue;
      if (typeof li.flow !== 'number') continue;
      if (hi.flow[j] !== li.flow) changed++;
      hi.flow[j] = li.flow;
    }
  }
}

let sum = 0;
for (const id of BROAD) {
  const hb = (hist.baskets || []).find((x) => x.id === id);
  if (hb && typeof hb.flow[i] === 'number') sum += hb.flow[i];
}
const agg = Math.round(sum * 100) / 100;
if (hist.aggregate[i] !== agg) changed++;
hist.aggregate[i] = agg;

if (changed) hist.updated = new Date().toISOString();

const body = JSON.stringify(hist);
writeFileSync(HIST_SRC, body);
writeFileSync(HIST_PUB, body);

/*
 * 写完再回读校验一遍。这步是「保证」的关键：
 * 对不上就让构建失败，宁可不发布，也不发一份两个数打架的页面。
 */
const check = JSON.parse(readFileSync(HIST_PUB, 'utf8'));
const bad = [];
for (const lb of latest.baskets || []) {
  if (typeof lb.amt !== 'number') continue;
  const hb = (check.baskets || []).find((x) => x.id === lb.id);
  if (!hb) continue;
  if (Math.abs((hb.flow[i] ?? 0) - lb.amt) > 0.001) {
    bad.push(`${lb.id}: 看板 ${lb.amt} / 历史 ${hb.flow[i]}`);
  }
}

if (bad.length) {
  console.error(`✖ 校验失败，${bad.length} 个篮子仍不一致：`);
  for (const b of bad) console.error(`   ${b}`);
  process.exit(1);
}

console.log(
  changed
    ? `✔ 同步 ${latest.date}：${n} 个篮子（改了 ${changed} 处），宽基合计 ${agg}`
    : `✔ ${latest.date} 已一致（${n} 个篮子），无需改动`
);
