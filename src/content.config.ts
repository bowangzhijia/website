import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

/**
 * ============================================================
 *  内容集合：站上所有文章 / 日报
 * ============================================================
 *  文件放在 src/content/posts/ 下，用 Markdown 写。
 *  文件名（不含扩展名）会成为网址的一部分：
 *
 *    src/content/posts/2026-09-27.md
 *      →  /columns/redian/2026-09-27/
 *
 *  字段说明见下面的注释；不确定的一律可以不写，会用默认值。
 */
const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z.object({
    /** 标题 */
    title: z.string(),
    /** 一句话摘要，显示在列表里（不写就只显示标题和日期） */
    summary: z.string().default(''),
    /** 发布日期，格式 2026-09-27 */
    date: z.coerce.date(),
    /** 所属栏目 id，对应 site.config.ts 的 COLUMNS */
    column: z.string().default('redian'),
    /** 涉及的行业 id，对应 site.config.ts 的 SECTORS，可写多个 */
    sectors: z.array(z.string()).default([]),
    /**
     * 音频文件地址（可选）。
     * 填了就在文章页顶部显示播放器，例如 '/audio/2026-09-27.mp3'
     * 或 R2 的完整地址。不填则只显示文字稿。
     */
    audio: z.string().optional(),
  }),
});


/**
 * 概念库（科普栏目）
 *
 * 每个概念一个文件，文件名就是网址：src/content/concepts/zhe-jia-yi-jia.md
 *   → /kepu/zhe-jia-yi-jia/
 *
 * aliases 用来做文章内自动链接：正文里第一次出现这些词，自动链到概念页。
 */
const concepts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/concepts' }),
  schema: z.object({
    /** 概念名 */
    term: z.string(),
    /** 别名，正文里出现任意一个都会链过来 */
    aliases: z.array(z.string()).default([]),
    /** 分组：基本概念 / 资金面 / 交易机制 / 特殊事件 … */
    category: z.string().default('基本概念'),
    /** 一句话定义，列表页展示 */
    oneLiner: z.string(),
  }),
});

export const collections = { posts, concepts };
