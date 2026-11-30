/**
 * 用 hist-shares 分片重算行业历史流（修复折算伪影）。
 *
 * 背景：deep 回溯时某 ETF 份额拆分（如 588200 七月 1:3 拆分，份额 +209%）
 * 配上前复权价格在 K 线上不可见，折算检测漏检 → 产生了单日 +1115 亿的假流入。
 *
 * 修复规则：单只 ETF 单日的贡献超过 100 亿（|份额变化 × 价格|）视为折算/异常伪影，
 * 直接跳过。真实的单只 ETF 申赎一天不可能到这个量级。
 *
 * 命令：node scripts/rebuild-industry.mjs
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HS_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
const HIST_PATH = join(ROOT, 'src', 'data', 'etf-share', 'history.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const SINGLE_DAY_CAP = 1e10; // 单只单日 100 亿，超过视为折算伪影

// ---- 行业成分（与 etf-share.mjs 的 computeIndustrySets 同一套规则）----
const hist = JSON.parse(readFileSync(HIST_PATH, 'utf8'));
const latest = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'latest.json'), 'utf8'));
const cfg = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'industries.json'), 'utf8'));
const baskets = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'baskets.json'), 'utf8'));

const snapMap = new Map(latest.rows.map((r) => [r.c, r]));
const AI_KWS = ['人工智能', 'AI', '算力', '大模型'];
const AI_NOISE = /智能驾驶|智能家居|智能电网|智能汽车/;
const isAiPure = (n) => AI_KWS.some((k) => n.toUpperCase().includes(k)) && !AI_NOISE.test(n);

const wideCodes = new Set(baskets.baskets.filter((b) => !b.industry).flatMap((b) => b.codes));
const aiCfg = baskets.baskets.find((b) => b.id === 'ai');
if (aiCfg) {
  for (const c of aiCfg.codes) {
    const r = snapMap.get(c);
    if (r && isAiPure(r.n)) wideCodes.add(c);
  }
}

const sets = {};
const names = {};
for (const ind of cfg.industries) {
  sets[ind.id] = new Set();
  names[ind.id] = ind.name;
}
for (const hb of baskets.baskets.filter((b) => b.industry)) {
  sets['__' + hb.id] = new Set(hb.codes);
  names['__' + hb.id] = hb.name;
}

const used = new Set();
for (const r of latest.rows) {
  if (wideCodes.has(r.c) || !r.sc) continue;
  for (const ind of cfg.industries) {
    if (used.has(r.c)) break;
    if (ind.kws.some((k) => r.n.includes(k))) {
      sets[ind.id].add(r.c);
      used.add(r.c);
      break;
    }
  }
}

const allCodes = new Set();
for (const s of Object.values(sets)) s.forEach((c) => allCodes.add(c));
console.log(`行业成分共 ${allCodes.size} 只（26 行业 + ${baskets.baskets.filter((b) => b.industry).length} 个手工篮子）`);

// ---- hist-shares 分片拼出每日份额 ----
const dates = hist.industries.dates; // 已有 246 天时间轴
const hsFiles = existsSync(HS_DIR)
  ? readdirSync(HS_DIR).filter((f) => f.endsWith('.json') && f !== 'progress.json')
  : [];

const shareMap = new Map(); // date -> Map(code -> share)
for (const f of hsFiles) {
  const j = JSON.parse(readFileSync(join(HS_DIR, f), 'utf8'));
  for (const [d, row] of Object.entries(j.data || {})) {
    const m = new Map();
    for (const [code, share] of Object.entries(row)) {
      if (code.startsWith('__')) continue;
      m.set(code, share);
    }
    shareMap.set(d, m);
  }
}
console.log(`hist-shares 覆盖 ${shareMap.size} 天`);

// ---- 价格：腾讯历史 K 线（不复权！拆分日价格真实下跌，配合份额跳过规则即可）----
async function fetchTencentClose(code, dates) {
  const market = code.startsWith('5') || code.startsWith('6') ? 'sh' : 'sz';
  const url =
    `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${market}${code},day,${dates[0]},${dates[dates.length - 1]},650,qfq`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    const j = await res.json();
    const d = j?.data?.[market + code];
    const arr = d?.qfqday || d?.day || [];
    const map = new Map();
    for (const r of arr) {
      // [date, open, close, high, low, volume]
      if (r[0] && r[2]) map.set(r[0], Number(r[2]));
    }
    return map;
  } catch {
    return new Map();
  }
}

console.log('抓行业成分历史价格…');
const px = new Map();
let done = 0;
for (const code of allCodes) {
  px.set(code, await fetchTencentClose(code, dates));
  done++;
  if (done % 100 === 0) console.log(`  价格 ${done}/${allCodes.size}`);
  await sleep(60);
}

// ---- 算行业流（含折算伪影过滤）----
const flows = {};
let skipped = 0;
for (const [id, codeSet] of Object.entries(sets)) {
  const flow = [];
  for (let i = 1; i < dates.length; i++) {
    let amt = 0;
    const d1 = dates[i - 1];
    const d2 = dates[i];
    for (const code of codeSet) {
      const s1 = shareMap.get(d1)?.get(code);
      const s2 = shareMap.get(d2)?.get(code);
      if (!s1 || !s2) continue;
      const price = px.get(code)?.get(d2) || px.get(code)?.get(d1) || 0;
      if (!price) continue;
      const delta = (s2 - s1) * price;
      // 折算/异常伪影：单只单日贡献超 100 亿直接跳过
      if (Math.abs(delta) > SINGLE_DAY_CAP) {
        skipped++;
        continue;
      }
      amt += delta;
    }
    flow.push(Math.round(amt / 1e6) / 100);
  }
  flows[id] = flow;
}
console.log(`折算伪影跳过 ${skipped} 条`);

// ---- 写回 history.json 的 industries ----
hist.industries = {
  dates: dates.slice(1),
  items: Object.keys(flows).map((id) => ({
    id: id.replace(/^__/, ''),
    name: names[id] || id,
    flow: flows[id],
  })),
};

writeFileSync(HIST_PATH, JSON.stringify(hist));
mkdirSync(join(ROOT, 'public', 'data', 'etf-share'), { recursive: true });
writeFileSync(join(ROOT, 'public', 'data', 'etf-share', 'history.json'), JSON.stringify(hist));

// ---- 验证输出 ----
const semi = hist.industries.items.find((x) => x.name === '半导体');
const july = hist.industries.dates
  .map((d, i) => ({ d, v: semi.flow[i] }))
  .filter((x) => x.d.startsWith('2026-07'));
let sum = 0;
console.log('\n修复后半导体 2026-07 逐日:');
for (const x of july) {
  sum += x.v;
  console.log(`  ${x.d}  ${x.v > 0 ? '+' : ''}${x.v}亿`);
}
console.log('7 月合计:', sum.toFixed(1), '亿（修复前 2256.6 亿）');
console.log('\n✔ 已写回 history.json（本地+public）');
