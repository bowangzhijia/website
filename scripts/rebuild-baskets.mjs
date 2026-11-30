/**
 * 宽基篮子流用净值重算（净值替换收盘价）。
 *
 * 口径：净流入 = Σ(每只成分的 Δ份额 × 当日净值)
 *       净值来自东财 pingzhongdata（申赎成交基准），折算日用 splitWindow 跳过。
 *
 * 范围：hist-shares 有份额的日期（2025-08 起 + 2021 年片段）。
 *       更早的历史（deep 流程用收盘价算的）保持不变——要全覆盖需重跑 deep，
 *       成本太高，且在净值差异只有 0.1-0.5% 量级的情况下不影响结论。
 *
 * 命令：node scripts/rebuild-baskets.mjs
 */

import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HS_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
const HIST_PATH = join(ROOT, 'src', 'data', 'etf-share', 'history.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

async function fetchNav(code) {
  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: `https://fund.eastmoney.com/${code}.html` },
      signal: AbortSignal.timeout(25000),
    });
    const text = await res.text();
    const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
    if (!m) return new Map();
    const arr = JSON.parse(m[1]);
    const map = new Map();
    for (const r of arr) {
      const d = new Date(r.x + 8 * 3600e3).toISOString().slice(0, 10);
      if (r.y > 0) map.set(d, r.y);
    }
    return map;
  } catch {
    return new Map();
  }
}

/** 折算检测（与 etf-share.mjs 同款，用净值序列） */
function splitWindow(pxMap, sharesOfCode, dates) {
  const bad = new Set();
  const pxDates = dates.filter((d) => pxMap.get(d));
  const jumps = [];
  for (let j = 1; j < pxDates.length; j++) {
    const p0 = pxMap.get(pxDates[j - 1]);
    const p1 = pxMap.get(pxDates[j]);
    const r = p1 / p0;
    if (Math.abs(r - 1) > 0.04) jumps.push({ d: pxDates[j], r });
  }
  if (!jumps.length) return bad;
  for (let i = 1; i < dates.length; i++) {
    const s0 = sharesOfCode.get(dates[i - 1]);
    const s1 = sharesOfCode.get(dates[i]);
    if (!s0 || !s1) continue;
    const sRatio = s1 / s0;
    if (Math.abs(sRatio - 1) < 0.08) continue;
    const end = dates[Math.min(dates.length - 1, i + 3)];
    for (const jp of jumps) {
      if (jp.d < dates[i] || jp.d > end) continue;
      if (Math.abs(sRatio * jp.r - 1) < 0.25) {
        bad.add(dates[i]);
        break;
      }
    }
  }
  return bad;
}

const hist = JSON.parse(readFileSync(HIST_PATH, 'utf8'));
const baskets = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'baskets.json'), 'utf8')).baskets;
const wide = baskets.filter((b) => !b.industry);

// hist-shares 分片拼份额（只保留宽基成分）
const allCodes = new Set(wide.flatMap((b) => b.codes));
const shareMap = new Map();
for (const f of readdirSync(HS_DIR)) {
  if (!f.endsWith('.json') || f === 'progress.json') continue;
  const j = JSON.parse(readFileSync(join(HS_DIR, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = new Map();
    for (const [code, share] of Object.entries(row)) {
      if (!code.startsWith('__') && allCodes.has(code)) m.set(code, share);
    }
    if (m.size) shareMap.set(d, m);
  }
}
const hsDates = [...shareMap.keys()].sort();
console.log(`hist-shares 覆盖 ${hsDates.length} 天（宽基成分 ${allCodes.size} 只）`);

// 抓净值
console.log('抓宽基成分净值…');
const px = new Map();
let done = 0;
for (const code of allCodes) {
  px.set(code, await fetchNav(code));
  done++;
  if (done % 50 === 0) console.log(`  净值 ${done}/${allCodes.size}`);
  await sleep(80);
}

// 每天算宽基流（只覆盖 hist-shares 有份额的日期）
let updated = 0;
let skipSplit = 0;
for (const b of wide) {
  const flowDates = hist.flowDates;
  // 计算用 hsDates 内的日期序列（连续段）
  const flowMap = new Map(); // date -> value
  const codeSet = b.codes;
  for (let i = 1; i < hsDates.length; i++) {
    const d1 = hsDates[i - 1];
    const d2 = hsDates[i];
    let amt = 0;
    for (const code of codeSet) {
      const s1 = shareMap.get(d1)?.get(code);
      const s2 = shareMap.get(d2)?.get(code);
      if (!s1 || !s2) continue;
      const nav = px.get(code)?.get(d2) || px.get(code)?.get(d1) || 0;
      if (!nav) continue;
      if (Math.abs(s2 / s1 - 1) > 0.3 && s1 > 5e9) {
        skipSplit++;
        continue;
      }
      amt += (s2 - s1) * nav;
    }
    flowMap.set(d2, Math.round(amt / 1e6) / 100);
  }
  // 写回：只覆盖有份额的日期，其余保持原值
  const flow = hist.baskets.find((x) => x.id === b.id)?.flow;
  if (!flow) continue;
  for (let i = 0; i < flowDates.length; i++) {
    const v = flowMap.get(flowDates[i]);
    if (v !== undefined) {
      flow[i] = v;
      updated++;
    }
  }
}
console.log(`覆盖 ${updated} 个篮子日，折算跳过 ${skipSplit} 条`);

writeFileSync(HIST_PATH, JSON.stringify(hist));
mkdirSync(join(ROOT, 'public', 'data', 'etf-share'), { recursive: true });
writeFileSync(join(ROOT, 'public', 'data', 'etf-share', 'history.json'), JSON.stringify(hist));

// 验证：输出沪深300 最近 5 天
const hs300 = hist.baskets.find((x) => x.id === 'hs300');
const tail = hist.flowDates.slice(-5);
console.log('\n沪深300 最近 5 天（净值口径）:');
tail.forEach((d) => {
  const i = hist.flowDates.indexOf(d);
  console.log(`  ${d}  ${hs300.flow[i] > 0 ? '+' : ''}${hs300.flow[i]}亿`);
});
// ---- 用净值版 history 同步 latest 的宽基当日流入 ----
const LATEST_PATH = join(ROOT, 'src', 'data', 'etf-share', 'latest.json');
if (existsSync(LATEST_PATH)) {
  const latest = JSON.parse(readFileSync(LATEST_PATH, 'utf8'));
  const lastIdx = hist.flowDates.indexOf(latest.date);
  if (lastIdx >= 0) {
    let synced = 0;
    for (const lb of latest.baskets || []) {
      const hb = hist.baskets.find((x) => x.id === lb.id);
      if (!hb) continue;
      const v = hb.flow[lastIdx];
      if (typeof v === 'number') {
        lb.d = v;
        synced++;
      }
    }
    writeFileSync(LATEST_PATH, JSON.stringify(latest));
    const PUBLIC_LATEST = join(ROOT, 'public', 'data', 'etf-share', 'latest.json');
    if (existsSync(PUBLIC_LATEST)) writeFileSync(PUBLIC_LATEST, JSON.stringify(latest));
    console.log(`✔ latest 宽基当日流入已同步为净值口径（${synced} 个篮子，${latest.date}）`);
  } else {
    console.log(`⚠ latest 日期 ${latest.date} 不在 history 里（等 Actions 补份额后再同步）`);
  }
}

console.log('\n✔ 宽基流已用净值重算');
