/**
 * 用基金公告验证「份额折算/合并」的判定是否正确。
 *
 * 逻辑：程序判定某只 ETF 某天份额变动 >25% 就跳过该日申赎，
 * 这里去翻它的公告，看前后 10 天有没有「份额折算 / 份额合并 / 份额拆分」的公告。
 *   有  → 判定正确，跳过是应该的
 *   没有 → 要么公告没收录，要么当天是数据错误（同样不该算申赎，但要留意）
 *
 * 命令：node scripts/verify-splits.mjs            （抽查前 20 只）
 *       node scripts/verify-splits.mjs --all      （全部）
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'src', 'data', 'etf-share');
const ALL = process.argv.includes('--all');
const LIMIT = ALL ? 999 : 20;

const UA = { 'User-Agent': 'Mozilla/5.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const baskets = JSON.parse(readFileSync(join(D, 'baskets.json'), 'utf8')).baskets || [];
const codes = [...new Set(baskets.flatMap((b) => b.codes || []))];

/* 份额 */
const shardDir = join(D, 'hist-shares');
const byDate = new Map();
for (const f of readdirSync(shardDir).filter((x) => x.endsWith('.json'))) {
  const j = JSON.parse(readFileSync(join(shardDir, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = byDate.get(d) || {};
    for (const [c, v] of Object.entries(row)) if (!c.startsWith('__') && v) m[c] = v;
    byDate.set(d, m);
  }
}
const dates = [...byDate.keys()].sort();

/* 检出可疑日（份额单日变动 >25%） */
const suspects = [];
for (let i = 1; i < dates.length; i++) {
  const d1 = dates[i - 1];
  const d2 = dates[i];
  const a = byDate.get(d1) || {};
  const b = byDate.get(d2) || {};
  for (const c of codes) {
    if (!a[c] || !b[c]) continue;
    const r = b[c] / a[c];
    if (Math.abs(r - 1) > 0.25) suspects.push({ code: c, date: d2, from: a[c], to: b[c] });
  }
}
const uniq = [...new Set(suspects.map((s) => s.code))];
console.log(`可疑日 ${suspects.length} 个，涉及 ${uniq.length} 只 ETF`);

const KEY = /份额(折算|合并|拆分)|基金份额合并|基金份额折算|份额拆分/;

async function annsOf(code) {
  const out = [];
  const referer = `https://fundf10.eastmoney.com/jjgg_${code}_1.html`;
  for (let p = 1; p <= 25; p++) {
    try {
      const r = await fetch(
        `https://api.fund.eastmoney.com/f10/JJGG?fundCode=${code}&pageIndex=${p}&pageSize=100&type=0`,
        { headers: { ...UA, Referer: referer } }
      );
      const j = await r.json();
      const arr = j.Data || [];
      if (!arr.length) break;
      for (const it of arr) out.push({ d: it.PUBLISHDATEDesc, t: it.TITLE || '' });
      const last = arr[arr.length - 1].PUBLISHDATEDesc;
      if (last < '2015-01-01') break;
    } catch {
      break;
    }
    await sleep(120);
  }
  return out;
}

const near = (a, b) => {
  const t1 = Date.parse(a + 'T00:00:00Z');
  const t2 = Date.parse(b + 'T00:00:00Z');
  return Math.abs(t1 - t2) <= 12 * 86400e3;
};

let ok = 0;
let no = 0;
const unknowns = [];
for (const code of uniq.slice(0, LIMIT)) {
  const days = [...new Set(suspects.filter((s) => s.code === code).map((s) => s.date))].sort();
  const anns = await annsOf(code);
  const hits = anns.filter((x) => KEY.test(x.t));
  const matched = days.filter((d) => hits.some((h) => near(h.d, d)));
  const label = code;
  if (matched.length) {
    ok++;
    console.log(`✔ ${label}  ${days.length} 个可疑日，公告确认 ${matched.length} 个（${matched[0]}）`);
    for (const h of hits.slice(0, 2)) console.log(`     ${h.d}  ${h.t.slice(0, 46)}`);
  } else {
    no++;
    unknowns.push(code);
    console.log(`✗ ${label}  ${days.length} 个可疑日，没找到折算公告（${days[0]}）`);
  }
  await sleep(150);
}

console.log(`\n公告确认 ${ok} 只 / 未找到 ${no} 只`);
if (unknowns.length) console.log('未找到公告的：', unknowns.join(', '));
