/**
 * 只补债券板块的历史序列（history.bonds）。
 *
 * 全量重算（rebuild-nav-history）会顺带算，但要跑十几分钟；
 * 债券只有 50 只成分，单独算几秒钟，用来补齐缺失的序列。
 *
 * 命令：node scripts/build-bond-series.mjs
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'src', 'data', 'etf-share');
const HIST = join(D, 'history.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'history.json');
const CACHE = join(ROOT, 'scripts', '.nav-cache');

const defs = JSON.parse(readFileSync(join(D, 'bonds.json'), 'utf8')).bonds || [];
const codes = new Set(defs.flatMap((b) => b.codes));

// 份额历史
const shares = new Map(); // date -> Map(code, share)
const addShares = (date, rows) => {
  const m = new Map();
  for (const [c, v] of Object.entries(rows)) {
    if (c.startsWith('__')) continue;
    if (codes.has(c) && v > 0) m.set(c, v);
  }
  if (m.size) shares.set(date, m);
};

for (const f of readdirSync(join(D, 'hist-shares'))) {
  if (!f.endsWith('.json') || f === 'progress.json') continue;
  const j = JSON.parse(readFileSync(join(D, 'hist-shares', f), 'utf8'));
  for (const [d, rows] of Object.entries(j.data || {})) addShares(d, rows);
}
for (const f of readdirSync(join(D, 'daily'))) {
  if (!f.endsWith('.json')) continue;
  const j = JSON.parse(readFileSync(join(D, 'daily', f), 'utf8'));
  const rows = {};
  for (const it of j.items || []) rows[it.code] = it.share;
  addShares(f.replace('.json', ''), rows);
}

// 净值缓存
const nav = new Map();
for (const c of codes) {
  const p = join(CACHE, `${c}.json`);
  if (!existsSync(p)) continue;
  try {
    nav.set(c, JSON.parse(readFileSync(p, 'utf8')));
  } catch {
    /* ignore */
  }
}

const hist = JSON.parse(readFileSync(HIST, 'utf8'));
const dates = [...shares.keys()].sort();

// 先按日期算出每只的金额
const amtByDate = new Map();
let prev = null;
for (const d of dates) {
  const cur = shares.get(d);
  if (prev) {
    const m = new Map();
    for (const [c, s] of cur) {
      const p = prev.get(c);
      if (!p) continue;
      const n = nav.get(c)?.[d];
      if (!n) continue;
      m.set(c, ((s - p) / 1e8) * n);
    }
    amtByDate.set(d, m);
  }
  prev = cur;
}

const out = defs.map((b) => ({ id: b.id, name: b.name, flow: [] }));
for (const d of hist.flowDates) {
  const m = amtByDate.get(d);
  for (let k = 0; k < defs.length; k++) {
    if (!m) {
      out[k].flow.push(null);
      continue;
    }
    let sum = 0;
    let hit = 0;
    for (const c of defs[k].codes) {
      const v = m.get(c);
      if (v != null) {
        sum += v;
        hit++;
      }
    }
    out[k].flow.push(hit ? Math.round(sum * 100) / 100 : null);
  }
}

hist.bonds = out;
hist.updated = new Date().toISOString();
const body = JSON.stringify(hist);
writeFileSync(HIST, body);
writeFileSync(PUB, body);

const last = hist.flowDates.length - 1;
console.log(
  `✔ 债券序列 ${out.length} 个板块，${hist.flowDates.length} 天，末日：` +
    out.map((x) => `${x.name} ${x.flow[last]}`).join(' / ')
);
