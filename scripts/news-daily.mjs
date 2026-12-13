/**
 * 每日资讯 → 文章（主线 + 分行业点评 + 列表）。
 *
 * 数据：同花顺官方 API（快讯列表 + 正文）
 * 分析：DeepSeek（有 key 才跑，没有就留占位，先把排版跑出来）
 *
 * 命令：
 *   node scripts/news-daily.mjs             # 生成草稿到 _draft/
 *   node scripts/news-daily.mjs --publish   # 直接写进 src/content/posts/
 *
 * 版权：正文只作为模型的输入，输出是自己的话，列表只保留标题 + 来源链接。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DRAFT = join(ROOT, '_draft');
const OUT_POSTS = join(ROOT, 'src', 'content', 'posts');
const PUBLISH = process.argv.includes('--publish');

const env = existsSync(join(ROOT, '.env.local')) ? readFileSync(join(ROOT, '.env.local'), 'utf8') : '';
const THS_KEY = (env.match(/HITHINK_FINANCE_API_KEY\s*=\s*(.+)/)?.[1] || '').trim();
const LLM_KEY = (env.match(/DEEPSEEK_API_KEY\s*=\s*(.+)/)?.[1] || '').trim();

if (!THS_KEY) {
  console.error('缺少 HITHINK_FINANCE_API_KEY');
  process.exit(1);
}

/* ---------- 行业标签与关键词 ---------- */
const SECTORS = [
  ['ai', 'AI', /AI|人工智能|算力|英伟达|GPU|数据中心/],
  ['llm', '大模型', /大模型|ChatGPT|OpenAI|DeepSeek|Anthropic|智能体/],
  ['semiconductor', '半导体', /半导体|芯片|晶圆|光刻|存储|封测/],
  ['robot', '机器人', /机器人|人形|减速器|伺服|具身智能/],
  ['media', '游戏传媒', /游戏|影视|传媒|短剧|版号/],
  ['travel', '旅游', /旅游|文旅|酒店|景区|出行/],
  ['medical', '医疗', /医药|医疗|创新药|疫苗|器械|生物/],
  ['solar', '光伏', /光伏|硅料|组件|逆变器/],
  ['ev', '新能源车', /新能源车|锂电|电池|整车|充电桩|储能/],
  ['agriculture', '农业', /农业|粮食|生猪|种业|饲料/],
  ['oil', '石油', /石油|原油|油价|天然气|OPEC/],
  ['consumer', '消费', /消费|白酒|零售|食品|家电/],
  ['metal', '有色金属', /有色|铜|铝|锂|稀土|黄金|锌/],
  ['defense', '军工', /军工|国防|导弹|航空|船舶/],
  ['finance', '金融', /券商|证券|银行|保险|央行|逆回购|利率|汇率/],
];
const MARKET = /A股|沪指|深成指|创业板|科创板|ETF|指数|板块|概念|涨停|跌停|净流入|北向|两市|成交额|央行|证监会|政策|利好|利空|业绩|估值|分红|回购|增持|减持/;

const DAY = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const dayOf = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ths(path) {
  const r = await fetch(`https://fuyao.aicubes.cn${path}`, { headers: { 'X-api-key': THS_KEY } });
  const j = await r.json().catch(() => ({}));
  if (j.code !== 0) throw new Error(`${path} → ${j.code} ${j.message}`);
  return j.data;
}

/* ---------- 抓新闻 ---------- */
async function pull(tagId, name) {
  const out = [];
  let seq = '0';
  for (let p = 0; p < 5; p++) {
    const d = await ths(`/api/news/flash/list?tag_id=${tagId}&seq=${seq}`);
    const items = d.items || [];
    if (!items.length) break;
    for (const it of items) if (dayOf(it.create_time_ms) === DAY) out.push({ ...it, tagName: name });
    const last = items[items.length - 1];
    if (dayOf(last.create_time_ms) < DAY) break;
    seq = last.seq;
    await sleep(180);
  }
  return out;
}

const raw = [...(await pull(21103, 'A股')), ...(await pull(34843, '公告'))];
const seen = new Set();
const items = raw.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
console.log(`抓到 ${items.length} 条（A股 + 公告）`);

/* ---------- 归类 ---------- */
const groups = new Map();
const rest = [];
for (const it of items) {
  const text = `${it.title} ${it.summary || ''}`;
  const hit = SECTORS.find(([, , re]) => re.test(text));
  if (hit) {
    if (!groups.has(hit[0])) groups.set(hit[0], { name: hit[1], list: [] });
    groups.get(hit[0]).list.push(it);
  } else if (MARKET.test(text)) {
    rest.push(it);
  }
}
const marketCount = [...groups.values()].reduce((s, g) => s + g.list.length, 0);
console.log(`行业相关 ${marketCount} 条，泛市场 ${rest.length} 条，其余丢弃`);

/* ---------- 取正文（只给模型看，不落盘） ---------- */
const feed = [];
for (const [id, g] of groups) {
  for (const it of g.list.slice(0, 8)) {
    let body = '';
    try {
      const seg = String(it.encoded_url).split('/').pop().replace('.shtml', '');
      const d = await ths(`/api/news/article/detail?encoded_seq=${seg}&client_type=WEB`);
      body = String(d.content || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
      await sleep(200);
    } catch {}
    feed.push({ sector: g.name, title: it.title, body: body || it.summary || '' });
  }
}

/* ---------- 模型 ---------- */
async function analyze() {
  if (!LLM_KEY) return null;
  const prompt = `你是财经编辑。下面是今天的市场快讯，按行业分组。
请输出严格的 JSON（不要 markdown 代码块）：
{
  "mainline": "一句话说清今天市场最值得注意的事，30 字以内",
  "sectors": [{"name": "行业名", "comment": "1~2 句：发生了什么、影响谁，不要给买卖建议"}]
}
只写事实和影响，不要写操作建议，不要编造数据。

数据：
${JSON.stringify(feed, null, 0).slice(0, 20000)}`;
  const r = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_KEY}` },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
      max_tokens: 1600,
    }),
  });
  const j = await r.json();
  const txt = j.choices?.[0]?.message?.content || '';
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

const ai = await analyze();
console.log(ai ? '模型分析完成' : '没有 DEEPSEEK_API_KEY，分析部分留占位');

/* ---------- 生成 markdown ---------- */
const d = new Date(DAY + 'T00:00:00Z');
const md = `---
title: "${d.getUTCMonth() + 1}月${d.getUTCDate()}日 · 今日速览"
summary: "${ai?.mainline || `今日 ${items.length} 条财经快讯，按行业整理`}"
date: ${DAY}
column: redian
sectors: [${[...groups.keys()].join(', ')}]
---

> **今日主线**：${ai?.mainline || '（待模型生成）'}

## 主线解读

${ai ? (ai.sectors || []).slice(0, 2).map((s) => `${s.comment}`).join('\n\n') : '（待模型生成）'}

## 分行业

${[...groups.entries()]
  .map(([id, g]) => {
    const cm = ai?.sectors?.find((s) => s.name === g.name)?.comment;
    return `### ${g.name}\n\n${cm ? `> ${cm}\n\n` : ''}${g.list
      .slice(0, 6)
      .map((it) => `- ${it.title}　—— [同花顺](${it.encoded_url})`)
      .join('\n')}\n`;
  })
  .join('\n')}
## 波段王观点

（这里留空，你自己写）
`;

mkdirSync(OUT_DRAFT, { recursive: true });
const draftPath = join(OUT_DRAFT, `daily-${DAY}.md`);
writeFileSync(draftPath, md);
console.log(`\n✔ 草稿：${draftPath}`);

if (PUBLISH) {
  writeFileSync(join(OUT_POSTS, `${DAY}.md`), md);
  console.log(`✔ 已写入 src/content/posts/${DAY}.md`);
}
