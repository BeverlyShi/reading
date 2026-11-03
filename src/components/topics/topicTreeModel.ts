/**
 * topicTreeModel — 主题工作区左栏文件树的数据（主题即文件夹，原型见 .design/topic-folders）。
 *
 * 树就是磁盘：主题文件夹下的子文件夹、wiki 页面、原文文件按目录摆。一个文件归哪一类：
 * - 某本书的 rel_path 指着它 → 原文（网页快照 / 转写稿虽然是 .md，也算原文，不算页面）；
 *   照片集的 rel_path 指着一个文件夹，那个文件夹整个算一份原文、不展开
 * - 在 wiki 索引里 → 页面（总结 / 概念 / 实体）；摘录页不单列——它跟着原文走，打开原文后在地图抽屉的「我的摘录」里看
 * - 都不是 → 不出（.gitkeep、外来的零散文件）
 *
 * 排序：用户文件夹在前（按名字），「概念与实体」排在文件夹最后，再下面是文件（按标题）。
 * 主题本身那份文件（主题.md）不进树——它就是首页。
 */

import type { Book } from '@/types/book';
import type { WikiEntry } from '@/services/wiki/wikiService';
import type { WikiIndex, WikiPageType } from '@/services/wiki/wikiIndex';
import { KNOWLEDGE_SUBDIR, TOPIC_FILE } from '@/services/wiki/wikiLayout';

export type TopicTreeNode =
  | { kind: 'folder'; rel: string; name: string; knowledge: boolean; children: TopicTreeNode[] }
  | { kind: 'page'; rel: string; name: string; pageType: WikiPageType }
  | { kind: 'book'; rel: string; name: string; bookId: string; format: Book['format']; unseen: boolean };

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

function baseName(rel: string): string {
  return rel.split('/').pop() ?? rel;
}

function parentOf(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/**
 * 建树。`topicDir` 是主题文件夹（如 `AI 助手怎么记住用户`），entries 是 listTree 的全量结果。
 */
export function buildTopicTree(
  topicDir: string,
  entries: readonly WikiEntry[],
  index: Pick<WikiIndex, 'byRel'>,
  books: readonly Pick<Book, 'id' | 'title' | 'format' | 'relPath' | 'firstOpenedAt'>[],
): TopicTreeNode[] {
  const prefix = `${topicDir}/`;
  const bookByRel = new Map<string, (typeof books)[number]>();
  for (const book of books) if (book.relPath) bookByRel.set(book.relPath, book);

  const folders = new Map<string, Extract<TopicTreeNode, { kind: 'folder' }>>();
  const rootChildren: TopicTreeNode[] = [];
  const childrenOf = (dir: string): TopicTreeNode[] | null => (dir === topicDir ? rootChildren : folders.get(dir)?.children ?? null);
  /** 照片集文件夹：里面的东西不出 */
  const opaque = new Set<string>();
  const insideOpaque = (rel: string) => {
    for (let dir = parentOf(rel); dir && dir !== topicDir; dir = parentOf(dir)) if (opaque.has(dir)) return true;
    return false;
  };

  // 按深度排，父目录一定先建好
  const own = entries
    .filter(entry => entry.relPath.startsWith(prefix))
    .sort((a, b) => a.relPath.split('/').length - b.relPath.split('/').length);

  for (const entry of own) {
    const rel = entry.relPath;
    if (insideOpaque(rel)) continue;
    const siblings = childrenOf(parentOf(rel));
    if (!siblings) continue;
    const book = bookByRel.get(rel);
    if (book) {
      if (entry.isDir) opaque.add(rel);
      siblings.push({ kind: 'book', rel, name: book.title, bookId: book.id, format: book.format, unseen: book.firstOpenedAt == null });
      continue;
    }
    if (entry.isDir) {
      const node = {
        kind: 'folder' as const,
        rel,
        name: baseName(rel),
        knowledge: rel === `${topicDir}/${KNOWLEDGE_SUBDIR}`,
        children: [] as TopicTreeNode[],
      };
      folders.set(rel, node);
      siblings.push(node);
      continue;
    }
    if (rel === `${topicDir}/${TOPIC_FILE}`) continue;
    const page = index.byRel.get(rel);
    if (page && page.type !== 'question' && page.type !== 'excerpt') siblings.push({ kind: 'page', rel, name: page.title, pageType: page.type });
  }

  const sortLevel = (nodes: TopicTreeNode[]) => {
    nodes.sort((a, b) => {
      const rank = (n: TopicTreeNode) => (n.kind === 'folder' ? (n.knowledge ? 1 : 0) : 2);
      return rank(a) - rank(b) || collator.compare(a.name, b.name);
    });
    for (const node of nodes) if (node.kind === 'folder') sortLevel(node.children);
  };
  sortLevel(rootChildren);
  return rootChildren;
}

/** 搜索：留下名字含关键词的节点和它们的上级文件夹；返回新树（文件夹里没命中的孩子去掉） */
export function filterTopicTree(nodes: readonly TopicTreeNode[], query: string): TopicTreeNode[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [...nodes];
  const out: TopicTreeNode[] = [];
  for (const node of nodes) {
    const hit = node.name.toLocaleLowerCase().includes(q);
    if (node.kind === 'folder') {
      const children = filterTopicTree(node.children, query);
      if (hit || children.length) out.push({ ...node, children: hit && !children.length ? node.children : children });
    } else if (hit) {
      out.push(node);
    }
  }
  return out;
}

/** 平铺成可见行（搜索时文件夹全部展开） */
export interface TopicTreeRow {
  node: TopicTreeNode;
  depth: number;
  open: boolean;
}

export function flattenTopicTree(nodes: readonly TopicTreeNode[], expanded: ReadonlySet<string>, forceOpen = false, depth = 0): TopicTreeRow[] {
  const rows: TopicTreeRow[] = [];
  for (const node of nodes) {
    const open = node.kind === 'folder' && (forceOpen || expanded.has(node.rel));
    rows.push({ node, depth, open });
    if (node.kind === 'folder' && open) rows.push(...flattenTopicTree(node.children, expanded, forceOpen, depth + 1));
  }
  return rows;
}

/** 拖放规则：概念实体只进出「概念与实体」；别的东西不进它 */
export function canDropInto(node: TopicTreeNode, targetDir: string, topicDir: string): boolean {
  const knowledgeDir = `${topicDir}/${KNOWLEDGE_SUBDIR}`;
  if (node.kind === 'folder') {
    if (node.knowledge) return false;
    if (targetDir === node.rel || targetDir.startsWith(`${node.rel}/`)) return false;
    return targetDir !== knowledgeDir && !targetDir.startsWith(`${knowledgeDir}/`);
  }
  if (parentOf(node.rel) === targetDir) return false;
  const isKnowledge = node.kind === 'page' && (node.pageType === 'concept' || node.pageType === 'entity');
  const intoKnowledge = targetDir === knowledgeDir || targetDir.startsWith(`${knowledgeDir}/`);
  return isKnowledge === intoKnowledge;
}

export { parentOf as treeParentOf, baseName as treeBaseName };
