/**
 * 按路径找文件那几件测试共用的一个小知识库（主题即文件夹布局）：
 *
 *   大模型评测/        主题.md、评测方法综述.md（网页资料）、评测方法对比.md（页面）、旅行照片 引用.md（替身）、
 *                     报告.docx（库里没有）、相册/（照片集）、论文/（Attention.pdf、Attention 摘录.md、读后感.md）、图/（架构图.png）
 *   Transformer/      主题.md、旅行.jpg（替身指向它）、Attention.pdf（与大模型评测里那份同名）
 *   待整理/           待整理的那篇.md
 *
 * listWikiEntries 照这张表现算：文件夹的 size 是直接子项数，目录不存在就抛错（同 core 的 wikiListDir）。
 */

import type { McpAlias, McpToolDeps, McpWikiEntry } from '../types.js';
import { book, deps, wikiPage } from './stubs.js';

export const NOON = new Date(2026, 10, 7, 12, 0, 0).getTime();

export const pathBooks = [
  book({ id: 'bk0001aaaa', title: 'Attention Is All You Need', format: 'pdf', relPath: '大模型评测/论文/Attention.pdf', createdAt: NOON }),
  book({ id: 'bk0002bbbb', title: '评测方法综述', format: 'article', relPath: '大模型评测/评测方法综述.md', sourceUrl: 'https://x.test/eval', createdAt: NOON }),
  book({ id: 'bk0003cccc', title: '架构图', format: 'image', relPath: '大模型评测/图/架构图.png', createdAt: NOON }),
  book({ id: 'bk0004dddd', title: '旅行照片', format: 'image', relPath: 'Transformer/旅行.jpg', createdAt: NOON }),
  book({ id: 'bk0005eeee', title: '待整理的那篇', format: 'article', relPath: '待整理/待整理的那篇.md', createdAt: NOON }),
  book({ id: 'bk0006ffff', title: '相册', format: 'photos', relPath: '大模型评测/相册', createdAt: NOON }),
  book({ id: 'bk0007gggg', title: 'Attention Is All You Need', format: 'pdf', relPath: 'Transformer/Attention.pdf', createdAt: NOON }),
];

export const pathPages = [
  wikiPage({ rel: '大模型评测/主题.md', type: 'question', title: '大模型评测', status: '部分回答', materialBookIds: ['bk0001aaaa', 'bk0002bbbb', 'bk0003cccc', 'bk0006ffff'] }),
  wikiPage({ rel: 'Transformer/主题.md', type: 'question', title: 'Transformer', materialBookIds: ['bk0004dddd', 'bk0007gggg'] }),
  wikiPage({ rel: '大模型评测/评测方法对比.md', type: 'output', topicNames: ['大模型评测'], updatedAt: NOON }),
  wikiPage({ rel: '大模型评测/论文/读后感.md', type: 'output', topicNames: ['大模型评测'], updatedAt: NOON }),
  wikiPage({ rel: '大模型评测/论文/Attention 摘录.md', type: 'excerpt', bookId: 'bk0001aaaa', updatedAt: NOON }),
];

export const pathAliases: McpAlias[] = [{ rel: '大模型评测/旅行照片 引用.md', bookId: 'bk0004dddd' }];

const FILES: Array<[string, number]> = [
  ['大模型评测/主题.md', 120],
  ['大模型评测/评测方法综述.md', 900],
  ['大模型评测/评测方法对比.md', 400],
  ['大模型评测/旅行照片 引用.md', 60],
  ['大模型评测/报告.docx', 2_202_010],
  ['大模型评测/相册/1.jpg', 5000],
  ['大模型评测/论文/Attention.pdf', 1536],
  ['大模型评测/论文/Attention 摘录.md', 300],
  ['大模型评测/论文/读后感.md', 200],
  ['大模型评测/图/架构图.png', 4096],
  ['Transformer/主题.md', 100],
  ['Transformer/旅行.jpg', 3_000_000],
  ['Transformer/Attention.pdf', 2048],
  ['待整理/待整理的那篇.md', 700],
];

/** 一张文件表 → listWikiEntries（文件夹由文件路径推出） */
export function entriesOf(files: ReadonlyArray<[string, number]>): (dir: string, recursive: boolean) => Promise<McpWikiEntry[]> {
  const dirs = new Set<string>();
  for (const [rel] of files) {
    const segs = rel.split('/');
    for (let i = 1; i < segs.length; i += 1) dirs.add(segs.slice(0, i).join('/'));
  }
  const all: McpWikiEntry[] = [
    ...[...dirs].map(rel => ({ rel, isDir: true, size: 0, mtimeMs: NOON })),
    ...files.map(([rel, size]) => ({ rel, isDir: false, size, mtimeMs: NOON })),
  ];
  const parent = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  for (const entry of all) if (entry.isDir) entry.size = all.filter(item => parent(item.rel) === entry.rel).length;
  return async (dir, recursive) => {
    if (dir && !dirs.has(dir)) throw new Error(`目录不存在: ${dir}`);
    return all.filter(entry => (recursive ? !dir || entry.rel.startsWith(`${dir}/`) : parent(entry.rel) === dir));
  };
}

export const listPathEntries = entriesOf(FILES);

export const pathRawText: Record<string, string> = {
  bk0001aaaa: '注意力机制是 Transformer 的核心。',
  bk0002bbbb: '评测方法很多，注意力不在这里。',
  bk0007gggg: '另一份 PDF 也讲注意力。',
};

export const pathBodies: Record<string, string> = {
  '大模型评测/评测方法对比.md': '---\n---\n\n对比几种评测方法，顺带提到注意力。',
  '大模型评测/论文/读后感.md': '---\n---\n\n读后感正文。',
  '大模型评测/论文/Attention 摘录.md': '---\n---\n\n摘录的原话。',
};

/** app 在跑：页面、替身、目录都拿得到 */
export function pathAppDeps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return deps({
    listBooks: async () => pathBooks,
    getBookRawText: async id => pathRawText[id] ?? '',
    listWikiPages: async () => pathPages,
    readWikiPage: async rel => pathBodies[rel] ?? '---\n---\n\n空页。',
    listWikiEntries: listPathEntries,
    listAliases: async () => pathAliases,
    ...patch,
  });
}

/** app 没开：没有页面索引，只有书库、目录与替身 */
export function pathHeadlessDeps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return deps({
    listBooks: async () => pathBooks,
    getBookRawText: async id => pathRawText[id] ?? '',
    listResearchTopics: async () => ['大模型评测', 'Transformer'],
    listWikiEntries: listPathEntries,
    listAliases: async () => pathAliases,
    ...patch,
  });
}
