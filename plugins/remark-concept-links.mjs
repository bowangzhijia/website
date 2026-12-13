/**
 * 把文章正文里的专业术语自动链到概念页（只链第一次出现）。
 *
 * 术语表来自 src/content/concepts/*.md 的 frontmatter：
 *   term: 折价与溢价
 *   aliases: [折溢价, 溢价率, 折价]
 * 文件名即 slug：折价与溢价 → /kepu/zhe-jia-yi-jia/
 *
 * 不链的地方：代码块、已有链接、标题（标题里加链接会把目录搞乱）。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'src', 'content', 'concepts');

/** 极简 frontmatter 解析，只取 term / aliases 两行 */
function loadTerms() {
  if (!existsSync(DIR)) return [];
  const out = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.md'))) {
    const text = readFileSync(join(DIR, f), 'utf8');
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) continue;
    const fm = m[1];
    const term = (fm.match(/^term:\s*(.+)$/m) || [])[1]?.trim();
    const raw = (fm.match(/^aliases:\s*\[(.*)\]$/m) || [])[1] || '';
    const aliases = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!term) continue;
    const slug = f.replace(/\.md$/, '');
    for (const a of new Set([term, ...aliases])) out.push({ word: a, slug });
  }
  // 长词优先，避免「净值」抢走「单位净值」
  return out.sort((a, b) => b.word.length - a.word.length);
}

const TERMS = loadTerms();
if (process.env.DEBUG_CONCEPT) console.log('[concept] loadTerms', TERMS.length);

export default function conceptLinks() {
  return (tree) => {
    if (process.env.DEBUG_CONCEPT) console.log('[concept] run, terms', TERMS.length);
    if (!TERMS.length) return;
    const used = new Set(); // 每个术语全篇只链一次

    const walk = (node) => {
      if (!node || !node.children) return;
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i];
        // 跳过不该改写的节点
        if (
          child.type === 'link' ||
          child.type === 'inlineCode' ||
          child.type === 'code' ||
          child.type === 'html' ||
          child.type === 'image'
        )
          continue;

        if (child.type === 'text') {
          let text = child.value;
          let changed = false;
          const parts = [];

          let rest = text;
          while (rest.length) {
            let hit = null;
            let pos = -1;
            for (const t of TERMS) {
              if (used.has(t.word)) continue;
              const idx = rest.indexOf(t.word);
              if (idx === -1) continue;
              if (pos === -1 || idx < pos) {
                pos = idx;
                hit = t;
              }
            }
            if (!hit) {
              parts.push({ type: 'text', value: rest });
              break;
            }
            if (pos > 0) parts.push({ type: 'text', value: rest.slice(0, pos) });
            parts.push({
              type: 'link',
              url: `/kepu/${hit.slug}/`,
              title: null,
              children: [{ type: 'text', value: hit.word }],
            });
            used.add(hit.word);
            changed = true;
            rest = rest.slice(pos + hit.word.length);
          }

          if (changed) {
            // 替换当前 text 节点为多个节点
            node.children.splice(i, 1, ...parts);
            i += parts.length - 1;
          }
          continue;
        }

        walk(child);
      }
    };

    if (tree.children) walk(tree);
  };
}
