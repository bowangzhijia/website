/**
 * 多源核对：同花顺官方净值 vs 我们抓的净值（东财）。
 *
 * 为什么只对净值：净流入 = 份额变动 × 净值，份额同花顺不开放
 * （/api/fund/etf-flow 明确返回「AI 客户端专用」），能对的只有净值这个乘数。
 *
 * 命令：node scripts/cross-check-nav.mjs
 *       node scripts/cross-check-nav.mjs 510300 159915 512480
 *
 * 密钥从 .env.local 读（不进仓库），不打印值。
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'src', 'data', 'etf-share');

const envFile = join(ROOT, '.env.local');
if (!existsSync(envFile)) {
  console.error('缺少 .env.local，先建一个并填 HITHINK_FINANCE_API_KEY');
  process.exit(1);
}
const KEY = (readFileSync(envFile, 'utf8').match(/HITHINK_FINANCE_API_KEY\s*=\s*(.+)/)?.[1] || '').trim();
if (!KEY) {
  console.error('.env.local 里的 HITHINK_FINANCE_API_KEY 是空的');
  process.exit(1);
}

const args = process.argv.slice(2).filter((a) => /^\d{6}$/.test(a));
const codes = args.length
  ? args
  : ['510300', '510310', '510050', '510500', '512100', '563360', '588000', '159915', '512480', '515880'];

const local = existsSync(join(D, 'nav-history.json'))
  ? JSON.parse(readFileSync(join(D, 'nav-history.json'), 'utf8'))
  : {};
console.log(`核对 ${codes.length} 只，本地净值表 ${Object.keys(local).length} 只\n`);

const thscode = (c) => (/^(5|6)/.test(c) ? `${c}.SH` : `${c}.SZ`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let total = 0;
let bad = 0;
const rows = [];

for (const code of codes) {
  let data = null;
  try {
    const r = await fetch(
      `https://fuyao.aicubes.cn/api/fund/performance/nav?thscode=${thscode(code)}&range=fyear&nav_type=unit`,
      { headers: { 'X-api-key': KEY } }
    );
    const j = await r.json();
    if (j.code === 0) data = j.data?.item || [];
  } catch {
    /* 网络问题跳过 */
  }
  await sleep(220);

  const mine0 = local[code] || {};
  if (!data || !data.length) {
    rows.push([code, '同花顺无数据', '-', '-']);
    continue;
  }

  let maxDiff = 0;
  let maxDate = '';
  let n = 0;
  let over = 0;
  for (const it of data) {
    const d = new Date(it.nav_date + 8 * 3600e3).toISOString().slice(0, 10);
    const mine = mine0[d];
    if (!mine || !it.unit_nav) continue;
    n++;
    const diff = Math.abs(mine - it.unit_nav) / it.unit_nav;
    if (diff > maxDiff) {
      maxDiff = diff;
      maxDate = d;
    }
    if (diff > 0.005) over++;
  }
  total += n;
  bad += over;
  rows.push([
    code,
    n ? `${n} 天` : '无重叠',
    n ? `${(maxDiff * 100).toFixed(2)}%` : '-',
    n ? `${over} 天超 0.5%${maxDate ? `（${maxDate}）` : ''}` : '-',
  ]);
}

console.log('代码      重叠天数    最大偏差    超阈值');
for (const r of rows) console.log(r[0].padEnd(9), String(r[1]).padStart(9), String(r[2]).padStart(10), ' ', r[3]);
console.log(`\n合计比对 ${total} 个「基金×日期」，偏差超 0.5% 的 ${bad} 个`);
