import { describe, expect, it } from 'vitest';
import { buildTopicTree, canDropInto, filterTopicTree, flattenTopicTree, type TopicTreeNode } from '../topicTreeModel';

const T = 'AI 记忆';
const entries = [
  { relPath: T, name: T, isDir: true },
  { relPath: `${T}/主题.md`, name: '主题.md', isDir: false },
  { relPath: `${T}/论文`, name: '论文', isDir: true },
  { relPath: `${T}/论文/MemGPT.pdf`, name: 'MemGPT.pdf', isDir: false },
  { relPath: `${T}/论文/MemGPT 摘录.md`, name: 'MemGPT 摘录.md', isDir: false },
  { relPath: `${T}/概念与实体`, name: '概念与实体', isDir: true },
  { relPath: `${T}/概念与实体/情景记忆.md`, name: '情景记忆.md', isDir: false },
  { relPath: `${T}/概念与实体/.gitkeep`, name: '.gitkeep', isDir: false },
  { relPath: `${T}/文章`, name: '文章', isDir: true },
  { relPath: `${T}/文章/一篇网页.md`, name: '一篇网页.md', isDir: false },
  { relPath: `${T}/京都相册`, name: '京都相册', isDir: true },
  { relPath: `${T}/京都相册/IMG_1.jpg`, name: 'IMG_1.jpg', isDir: false },
  { relPath: `${T}/研究笔记.md`, name: '研究笔记.md', isDir: false },
  { relPath: '别的主题/主题.md', name: '主题.md', isDir: false },
];
const page = (rel: string, title: string, type: string) => [rel, { rel, title, type }] as const;
const index = {
  byRel: new Map<string, any>([
    page(`${T}/主题.md`, T, 'question'),
    page(`${T}/论文/MemGPT 摘录.md`, 'MemGPT 摘录', 'excerpt'),
    page(`${T}/概念与实体/情景记忆.md`, '情景记忆', 'concept'),
    page(`${T}/研究笔记.md`, '研究笔记', 'output'),
  ]),
};
const books = [
  { id: 'b1', title: 'MemGPT', format: 'pdf' as const, relPath: `${T}/论文/MemGPT.pdf`, firstOpenedAt: 1 },
  { id: 'b2', title: '一篇网页', format: 'article' as const, relPath: `${T}/文章/一篇网页.md`, firstOpenedAt: null },
  { id: 'b3', title: '京都相册', format: 'photos' as const, relPath: `${T}/京都相册`, firstOpenedAt: 1 },
];

const names = (nodes: TopicTreeNode[]) => nodes.map(n => n.name);

describe('buildTopicTree', () => {
  const tree = buildTopicTree(T, entries, index, books);

  it('文件夹在前、概念与实体排在文件夹最后、文件在后；主题文件不进树', () => {
    expect(names(tree)).toEqual(['论文', '文章', '概念与实体', '京都相册', '研究笔记']);
  });

  it('原文按书出，网页快照算原文不算页面，照片集文件夹整个算一份原文', () => {
    const papers = tree.find(n => n.name === '论文') as Extract<TopicTreeNode, { kind: 'folder' }>;
    expect(papers.children.map(n => [n.kind, n.name])).toEqual([['book', 'MemGPT'], ['page', 'MemGPT 摘录']]);
    const article = (tree.find(n => n.name === '文章') as any).children[0];
    expect(article).toMatchObject({ kind: 'book', bookId: 'b2', unseen: true });
    expect(tree.find(n => n.name === '京都相册')).toMatchObject({ kind: 'book', format: 'photos' });
  });

  it('概念与实体标记出来，.gitkeep 这类非页面文件不出', () => {
    const knowledge = tree.find(n => n.name === '概念与实体') as any;
    expect(knowledge.knowledge).toBe(true);
    expect(names(knowledge.children)).toEqual(['情景记忆']);
  });

  it('搜索留命中项和它的上级文件夹，展开后能看到', () => {
    const hit = filterTopicTree(tree, 'memgpt');
    expect(names(hit)).toEqual(['论文']);
    const rows = flattenTopicTree(hit, new Set(), true);
    expect(rows.map(r => r.node.name)).toEqual(['论文', 'MemGPT', 'MemGPT 摘录']);
  });

  it('平铺只展开 expanded 里的文件夹', () => {
    const rows = flattenTopicTree(tree, new Set([`${T}/论文`]));
    expect(rows.map(r => [r.node.name, r.depth])).toContainEqual(['MemGPT', 1]);
    expect(rows.map(r => r.node.name)).not.toContain('情景记忆');
  });
});

describe('canDropInto', () => {
  const tree = buildTopicTree(T, entries, index, books);
  const find = (name: string): TopicTreeNode => flattenTopicTree(tree, new Set([`${T}/论文`, `${T}/概念与实体`, `${T}/文章`])).find(r => r.node.name === name)!.node;

  it('概念只能在概念与实体里，别的东西不进去', () => {
    expect(canDropInto(find('情景记忆'), `${T}/论文`, T)).toBe(false);
    expect(canDropInto(find('研究笔记'), `${T}/概念与实体`, T)).toBe(false);
    expect(canDropInto(find('研究笔记'), `${T}/论文`, T)).toBe(true);
  });

  it('原位置、自己的子文件夹、概念与实体文件夹本身都不能拖', () => {
    expect(canDropInto(find('MemGPT'), `${T}/论文`, T)).toBe(false);
    expect(canDropInto(find('论文'), `${T}/论文`, T)).toBe(false);
    expect(canDropInto(find('概念与实体'), T, T)).toBe(false);
  });
});
