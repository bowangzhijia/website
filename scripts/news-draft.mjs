/**
 * 每日新闻抓取（同花顺官方接口）→ 生成草稿 markdown。
 *
 * 数据源：同花顺金融数据 API
 *   /api/news/flash/list     快讯列表，6 个栏目，按 seq 翻页
 *   /api/news/article/detail 正文（HTML），用 encoded_url 末段作为 encoded_seq
 *
 * 现阶段只生成草稿到 _draft/，不写进 content/posts，也不提交。
 * 密钥从 .env.local 读，不打印。
 *
 * 命令：node scripts/news-draft.mjs            # 今天
 *       node scripts/news-draft.mjs 2026-12-12
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, '_draft');

const envFile = join(ROOT, '.env.local');
const KEY = existsSync(envFile)
  ? (readFileSync(envFile, 'utf8').match(/HITHINK_FINANCE_API_KEY\s*=\s*(.+)/)?.[1] || '').trim()
  : '';
if (!KEY) {
  console.error('缺少 HITHINK_FINANCE_API_KEY（.env.local）');
  process.exit(1);
}

/** 栏目：A股、公告 */
const TAGS = [
  { id: 21103, name: 'A股' },
  { id: 34843, name: '公告' },
];

const PAGES = Number(process.env.PAGES || 4); // 每栏目翻几页，每页 20 条
const BODY_LIMIT = Number(process.env.BODY_LIMIT || 8); // 取几条正文做样本

const UA = { 'X-api-key': KEY };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const today = process.argv[2] || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const dayOf = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

async function api(path) {
  const r = await fetch(`https://fuyao.aicubes.cn${path}`, { headers: UA });
  const j = await r.json().catch(() => ({}));
  if (j.code !== 0) throw new Error(`${path} → code ${j.code} ${j.message}`);
  return j.data;
}

/** 抓某个栏目当天的快讯 */
async function pullTag(tag) {
  const out = [];
  let seq = '0';
  for (let p = 0; p < PAGES; p++) {
    const d = await api(`/api/news/flash/list?tag_id=${tag.id}&seq=${seq}`);
    const items = d.items || [];
    if (!items.length) break;
    for (const it of items) {
      if (dayOf(it.create_time_ms) === today) out.push({ ...it, tagName: tag.name });
    }
    // 已经翻到昨天，后面不用再取
    const oldest = items[items.length - 1];
    if (dayOf(oldest.create_time_ms) < today) break;
    seq = oldest.seq;
    await sleep(200);
  }
  return out;
}

/** 取正文（返回纯文本） */
async function body(encodedUrl) {
  const seg = String(encodedUrl).split('/').pop().replace('.shtml', '');
  const d = await api(`/api/news/article/detail?encoded_seq=${seg}&client_type=WEB`);
  const html = String(d.content || '');
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const all = [];
for (const t of TAGS) {
  const list = await pullTag(t);
  console.log(`${t.name}：${list.length} 条`);
  all.push(...list);
}

// 去重（同一条可能挂在多个栏目）
const seen = new Set();
const uniq = all.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
console.log(`合计 ${uniq.length} 条（去重后），开始取正文样本…`);

let bodyOk = 0;
for (let i = 0; i < Math.min(BODY_LIMIT, uniq.length); i++) {
  try {
    uniq[i].body = await body(uniq[i].encoded_url);
    if (uniq[i].body.length > 50) bodyOk++;
  } catch (e) {
    uniq[i].body = '';
  }
  await sleep(250);
}
console.log(`正文样本：${bodyOk}/${Math.min(BODY_LIMIT, uniq.length)} 条成功`);

// 生成草稿
const lines = [`# ${today} 新闻草稿`, '', `共 ${uniq.length} 条，栏目：${TAGS.map((t) => t.name).join('、')}`, ''];
for (const it of uniq) {
  const t = new Date(it.create_time_ms + 8 * 3600e3).toISOString().slice(11, 16);
  lines.push(`## ${it.title}`);
  lines.push('');
  lines.push(`- 时间：${t}｜栏目：${it.tagName}`);
  lines.push(`- 原文：${it.encoded_url}`);
  const text = it.body || it.summary || '';
  if (text) {
    lines.push('');
    lines.push(text.slice(0, 300) + (text.length > 300 ? '…' : ''));
  }
  lines.push('');
}

mkdirSync(OUT_DIR, { recursive: true });
const file = join(OUT_DIR, `news-${today}.md`);
writeFileSync(file, lines.join('\n'));
console.log(`\n✔ 草稿：${file}`);
if (uniq[0]) {
  console.log('\n—— 第一条样例 ——');
  console.log(uniq[0].title);
  console.log((uniq[0].body || uniq[0].summary || '').slice(0, 200));
}
