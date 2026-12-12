/**
 * 抓「份额折算 / 合并 / 拆分」公告，产出 ann-splits.json。
 *
 * 为什么要单独一条线：净申赎 = 份额变化 × 净值，但折算会让份额突变，
 * 那不是申购赎回。只看数据猜（份额单日变动 >25%）会误判，
 * 所以直接以基金公告为准——公告说折算，才跳过。
 *
 * 输出：src/data/etf-share/ann-splits.json
 *   { updated, codes: { "510310": [{ d: "2024-09-13", t: "标题" }, ...] } }
 *
 * 命令：node scripts/ann-splits.mjs           （增量：每个只翻前 3 页）
 *       node scripts/ann-splits.mjs --full    （全量：翻到 2015 年）
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'src', 'data', 'etf-share');
const OUT = join(D, 'ann-splits.json');
const FULL = process.argv.includes('--full');
const UA = { 'User-Agent': 'Mozilla/5.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 折算类公告的标题特征 */
const KEY = /份额(折算|合并|拆分)|基金份额(合并|折算|拆分)|份额折算|份额合并|份额拆分/;

const baskets = JSON.parse(readFileSync(join(D, 'baskets.json'), 'utf8')).baskets || [];
const codes = [...new Set(baskets.flatMap((b) => b.codes || []))];

const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { codes: {} };
const store = { updated: '', codes: {} };

const maxPages = FULL ? 14 : 3;
let added = 0;
let done = 0;

async function fetchPages(code) {
  const referer = `https://fundf10.eastmoney.com/jjgg_${code}_1.html`;
  const hits = new Map(); // date|title
  for (let p = 1; p <= maxPages; p++) {
    try {
      const r = await fetch(
        `https://api.fund.eastmoney.com/f10/JJGG?fundCode=${code}&pageIndex=${p}&pageSize=100&type=0`,
        { headers: { ...UA, Referer: referer } }
      );
      const j = await r.json();
      const arr = j.Data || [];
      if (!arr.length) break;
      for (const it of arr) {
        if (KEY.test(it.TITLE || '')) hits.set(`${it.PUBLISHDATEDesc}|${it.TITLE}`, { d: it.PUBLISHDATEDesc, t: it.TITLE });
      }
      // 增量模式下翻到三个月前就够（老公告上次已经存过）
      const last = arr[arr.length - 1].PUBLISHDATEDesc;
      if (!FULL) {
        const cutoff = new Date(Date.now() - 100 * 86400e3).toISOString().slice(0, 10);
        if (last < cutoff) break;
      }
    } catch {
      break;
    }
    await sleep(90);
  }
  return [...hits.values()].sort((a, b) => a.d.localeCompare(b.d));
}

for (const code of codes) {
  const prev = old.codes?.[code] || [];
  const fresh = await fetchPages(code);
  // 合并去重（增量模式下保留历史结果）
  const seen = new Set();
  const merged = [...prev, ...fresh].filter((x) => {
    const k = `${x.d}|${x.t}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  merged.sort((a, b) => a.d.localeCompare(b.d));
  if (merged.length !== prev.length) added += merged.length - prev.length;
  if (merged.length) store.codes[code] = merged;
  done++;
  if (done % 20 === 0) console.log(`   ${done}/${codes.length}（累计折算公告 ${added} 条新增）`);
  await sleep(60);
}

store.updated = new Date().toISOString();
writeFileSync(OUT, JSON.stringify(store));
const total = Object.values(store.codes).reduce((s, v) => s + v.length, 0);
console.log(`\n✔ ann-splits.json：${Object.keys(store.codes).length} 只基金、${total} 条折算类公告（本次新增 ${added}）`);
