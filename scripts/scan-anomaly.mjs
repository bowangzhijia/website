/**
 * 全量扫描行业流的统计异常（拆分伪影的残留检测）。
 *
 * 扫描三类异常：
 *   A. 单日巨值：|flow| > 200 亿（行业篮子合计正常不该有，沪深300 级别的单日
 *      400 亿只发生在宽基救市，行业篮子不会）
 *   B. 相邻对冲对：前后两天一正一负、绝对值接近（拆分在份额/价格口径错位下
 *      产生"假流入+假流出"配对的特征）
 *   C. 单月合计异常：某月合计占全年合计比例 > 60%（该月可能有未检出的拆分）
 *
 * 命令：node scripts/scan-anomaly.mjs
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const h = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'etf-share', 'history.json'), 'utf8'));
const ind = h.industries;

const dates = ind.dates;
const A_CAP = 200;

console.log(`扫描 ${ind.items.length} 个行业 × ${dates.length} 天\n`);

const findings = [];

for (const item of ind.items) {
  const flow = item.flow;
  const name = item.name;

  // A. 单日巨值
  for (let i = 0; i < flow.length; i++) {
    if (Math.abs(flow[i]) > A_CAP) {
      findings.push({ type: 'A单日巨值', name, d: dates[i + 1], v: flow[i] });
    }
  }

  // B. 相邻对冲对（一正一负、绝对值都 >80 亿、和小于较大者的 30%）
  for (let i = 1; i < flow.length; i++) {
    const a = flow[i - 1];
    const b = flow[i];
    if (Math.abs(a) > 80 && Math.abs(b) > 80 && a * b < 0 && Math.abs(a + b) < Math.abs(a) * 0.3) {
      findings.push({ type: 'B对冲对', name, d: dates[i] + '/前' + dates[i], v: `${a}→${b}` });
    }
  }

  // C. 单月合计占比
  const byMonth = new Map();
  for (let i = 0; i < flow.length; i++) {
    const m = (dates[i + 1] || dates[0]).slice(0, 7);
    byMonth.set(m, (byMonth.get(m) || 0) + flow[i]);
  }
  const annual = flow.reduce((a, b) => a + b, 0);
  for (const [m, v] of byMonth) {
    if (Math.abs(annual) > 100 && Math.abs(v) > Math.abs(annual) * 0.6) {
      findings.push({ type: 'C单月占比', name, d: m, v: `${v.toFixed(0)}/全年${annual.toFixed(0)}` });
    }
  }
}

if (!findings.length) {
  console.log('✓ 未发现异常：无单日巨值、无对冲对、无异常单月占比');
} else {
  console.log(`发现 ${findings.length} 处可疑：\n`);
  for (const f of findings) {
    console.log(`  [${f.type}] ${f.name.padEnd(6)} ${f.d}  ${typeof f.v === 'number' ? (f.v > 0 ? '+' : '') + f.v + '亿' : f.v}`);
  }
}

// 宽基也扫一遍（阈值更高：单日 >500 亿，沪深300 救市期 320 亿是真实的）
console.log('\n--- 宽基扫描（阈值 500 亿）---');
let wideFind = 0;
for (const b of h.baskets) {
  const flow = b.flow;
  if (!flow) continue;
  for (let i = 1; i < flow.length; i++) {
    if (Math.abs(flow[i]) > 500) {
      wideFind++;
      console.log(`  [宽基巨值] ${b.name} ${h.flowDates[i]}  ${flow[i] > 0 ? '+' : ''}${flow[i]}亿`);
    }
  }
}
if (!wideFind) console.log('✓ 宽基无异常巨值');
