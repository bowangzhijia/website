/**
 * 从 git 历史恢复某一天的份额快照（深市/沪市缺失时的兜底）。
 *
 * 用法：
 *   node scripts/restore-day.mjs 2026-11-27
 *
 * 原理：Actions 每天提交 latest.json，历史每一天的快照都在 git 里。
 * 找到 date=指定日期的提交，把快照里的份额补进对应月份的 hist-shares。
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HS_DIR = join(ROOT, 'src', 'data', 'etf-share', 'hist-shares');
const day = process.argv[2];
if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.log('用法: node scripts/restore-day.mjs 2026-11-27');
  process.exit(1);
}

// 找 date 匹配的提交（取最新的一个）
const commits = execSync('git log --format=%h --all -- src/data/etf-share/latest.json', {
  cwd: ROOT,
  encoding: 'utf8',
})
  .trim()
  .split('\n')
  .filter(Boolean);

let found = null;
for (const c of commits) {
  try {
    const raw = execSync(`git show ${c}:src/data/etf-share/latest.json`, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const obj = JSON.parse(raw);
    if (obj.date === day) {
      found = { commit: c, data: obj };
      break;
    }
  } catch {
    /* 该提交里没有此文件 */
  }
}

if (!found) {
  console.log(`未在 git 历史里找到 ${day} 的快照`);
  process.exit(1);
}
console.log(`找到提交 ${found.commit}（${day}，${found.data.rows.length} 行）`);

const month = day.slice(0, 7);
const file = join(HS_DIR, `${month}.json`);
const slice = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { data: {} };
const row = slice.data[day] || {};
let added = 0;
for (const r of found.data.rows) {
  if (!(r.s > 0)) continue;
  if (row[r.c] != null) continue;
  row[r.c] = Math.round(r.s * 1e8);
  added++;
}
slice.data[day] = row;
writeFileSync(file, JSON.stringify(slice));
console.log(`✔ 补入 ${added} 条（${day} 现共 ${Object.keys(row).filter((k) => !k.startsWith('__')).length} 条）`);
console.log('接着跑: node scripts/rebuild-baskets.mjs （宽基）/ node scripts/rebuild-industry.mjs （行业）');
