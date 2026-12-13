/**
 * 从文章里找出该入库的概念。
 *
 * 两类输出：
 *   ① 已命中：概念库里已有的词，文章里出现了（会变成链接）
 *   ② 该补：候选词表里出现、但概念库还没有的词，按出现次数排序
 *
 * 命令：
 *   node scripts/extract-concepts.mjs                       # 扫全部文章
 *   node scripts/extract-concepts.mjs src/content/posts/2026-12-13.md
 *
 * 候选词表在下面的 CANDIDATES 里，可以随时加词。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONCEPT_DIR = join(ROOT, 'src', 'content', 'concepts');
const POST_DIR = join(ROOT, 'src', 'content', 'posts');

/* ---------- 候选词表：出现但没入库时提醒你补 ---------- */
const CANDIDATES = [
  // 货币政策 / 海外
  '加息', '降息', '降准', '通胀', '通缩', '美联储', '点阵图', '缩表', '缩水',
  '美债收益率', '美元指数', '人民币汇率', '关税',
  // 宏观与政策
  '中央经济工作会议', '政治局会议', '两会', '社融', 'M2', 'CPI', 'PPI', 'PMI',
  '财政政策', '货币政策', '专项债', '特别国债',
  // 市场与交易
  '换手率', '量比', '委比', '主力资金', '北向资金', '融资余额', '成交额',
  '涨跌停', '题材', '情绪周期', '分歧', '缩量', '放量', '补涨', '杀跌',
  // 监管
  '异常交易', '自律监管', '退市风险警示', '立案调查', '问询函', '停牌',
  'ST', '退市', '问询',
  // 产品与资本运作
  '固收+', '理财子', '货币基金', '债券基金', 'QDII', 'LOF', 'FOF',
  '分拆上市', '定增', '回购', '可转债', '股权激励',
  // ETF 相关
  'ETF', '联接基金', '场内', '场外', '申赎', '跟踪误差', '套利',
  '宽基', '行业ETF', '跨境ETF', 'LOF',
  // 产业
  '算力', '昇腾', '大模型', '半导体', '存储', '光伏', '储能',
];

/** 读概念库：term + aliases */
function loadLibrary() {
  const out = [];
  if (!existsSync(CONCEPT_DIR)) return out;
  for (const f of readdirSync(CONCEPT_DIR).filter((x) => x.endsWith('.md'))) {
    const lines = readFileSync(join(CONCEPT_DIR, f), 'utf8').split(/\r?\n/);
    let term = '';
    let aliases = [];
    for (const ln of lines) {
      if (ln.startsWith('term:')) term = ln.slice(5).trim();
      if (ln.startsWith('aliases:')) {
        const m = ln.match(/\[(.*)\]/);
        aliases = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
      }
    }
    if (term) out.push({ term, words: [term, ...aliases], slug: f.replace('.md', '') });
  }
  return out;
}

const lib = loadLibrary();
const libWords = new Set(lib.flatMap((x) => x.words));

function scanFile(path) {
  const text = readFileSync(path, 'utf8').replace(/^---[\s\S]*?---/, '');
  const hits = [];
  for (const c of lib) {
    const n = c.words.reduce((s, w) => s + (w ? text.split(w).length - 1 : 0), 0);
    if (n) hits.push({ term: c.term, n });
  }
  const gaps = [];
  for (const w of CANDIDATES) {
    if (libWords.has(w)) continue;
    const n = text.split(w).length - 1;
    if (n) gaps.push({ word: w, n });
  }
  gaps.sort((a, b) => b.n - a.n);
  return { hits, gaps, len: text.length };
}

const arg = process.argv[2];
const files = arg
  ? (existsSync(arg) && !arg.endsWith('.md')
      ? readdirSync(arg).filter((f) => f.endsWith('.md')).map((f) => join(arg, f))
      : [arg])
  : readdirSync(POST_DIR)
      .filter((f) => f.endsWith('.md') && !f.startsWith('_'))
      .map((f) => join(POST_DIR, f));

const gapTotal = new Map();
let scanned = 0;

for (const f of files) {
  if (!existsSync(f)) {
    console.error('找不到文件', f);
    continue;
  }
  const { hits, gaps, len } = scanFile(f);
  scanned++;
  const single = arg && arg.endsWith('.md');
  if (single) {
    console.log(`\n📄 ${basename(f)}（${len} 字）`);
    console.log(
      hits.length
        ? `已命中：${hits.map((h) => `${h.term}×${h.n}`).join('、')}`
        : '已命中：无'
    );
    console.log(
      gaps.length
        ? `该补：${gaps.map((g) => `${g.word}×${g.n}`).join('、')}`
        : '该补：无'
    );
  }
  for (const g of gaps) gapTotal.set(g.word, (gapTotal.get(g.word) || 0) + g.n);
}

if (!arg || !arg.endsWith('.md')) {
  const top = [...gapTotal.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  console.log(`\n扫描 ${scanned} 篇文章，概念库 ${lib.length} 个`);
  console.log('\n全站最该补的概念（出现次数）：');
  for (const [w, n] of top) console.log(`  ${w.padEnd(14)} ${n}`);
  console.log('\n建议：出现 ≥3 次的优先入库。');
}
