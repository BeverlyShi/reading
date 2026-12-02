/**
 * topicTreeModel — 主题工作区左栏文件树的数据（主题即文件夹，原型见 .design/topic-folders）。
 *
 * 树就是磁盘：主题文件夹下的子文件夹、wiki 页面、原文文件按目录摆。一个文件归哪一类：
 * - 某本书的 rel_path 指着它 → 原文（网页快照 / 转写稿虽然是 .md，也算原文，不算页面）；
 *   照片集的 rel_path 指着一个文件夹，那个文件夹整个算一份原文、不展开。
 *   listTree 只列文件夹和 .md，PDF、图片这些二进制原文不在 entries 里，要按书的 rel_path 补进来
 * - 替身文件（index.sourceRefs）→ 它引用的那本书，带 reference 标记，行上有小箭头
 * - 在 wiki 索引里 → 页面（总结 / 概念 / 实体）；摘录页不单列——它跟着原文走，打开原文后在地图抽屉的「我的摘录」里看
 * - 都不是 → 不出（.gitkeep、外来的零散文件）
 *
 * 排序（2026-12 改混排，照 Notion / 飞书知识库）：同一层里文件夹和文件不分先后。用户手排过的按顺序记录（TreeOrder，
 * 盘上是 `<主题>/.tree-order.json`，见 services/topics/topicTreeOrder）；记录外的项按名字自然排序（「02」在「10」前面）排在后面；
 * 导入中的占位行排在最后。
 * 主题本身那份文件（主题.md）不进树——它就是首页。
 */

import type { Book } from '@/types/book';
import type { WikiEntry } from '@/services/wiki/wikiService';
import type { WikiIndex, WikiPageType } from '@/services/wiki/wikiIndex';
import { TOPIC_FILE } from '@/services/wiki/wikiLayout';

export type TopicTreeNode =
  | { kind: 'folder'; rel: string; name: string; children: TopicTreeNode[] }
  | { kind: 'page'; rel: string; name: string; pageType: WikiPageType }
  | {
    kind: 'book';
    rel: string;
    name: string;
    bookId: string;
    format: Book['format'];
    unseen: boolean;
    /** 这一行是替身：rel 是替身文件，真文件在 fileRel（别的主题里） */
    reference?: boolean;
    /** 文件存放在本主题、别的主题也有它的替身：从本主题拿掉是交给别的主题，不是删 */
    shared?: boolean;
    /** 真文件的位置（图片缩略图读它）；普通原文就是 rel */
    fileRel: string;
    /** 拖进来还没导入完的占位行：先占住最终位置，导入完被真文件那一行替换 */
    pending?: TreeImportRow;
  };

export type TreeImportStatus = 'scanning' | 'queued' | 'importing' | 'failed' | 'done';

/** 导入队列里的一项（treeImportStore），合进树时只看这些 */
export interface TreeImportRow {
  id: string;
  /** 落进哪个文件夹（相对 wiki 根） */
  dir: string;
  name: string;
  format: Book['format'];
  /** 字节数，估进度用；文件夹里扫出来的文件是 0 */
  size: number;
  status: TreeImportStatus;
  startedAt?: number;
  error?: string;
  /** 拖进来的是文件夹、还在清点里面有什么 */
  folder?: boolean;
  /** 导入完的真实位置 */
  rel?: string;
}

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

/** 左栏手排顺序：文件夹 rel（主题根就是主题文件夹）→ 子项名字（磁盘上的文件名 / 文件夹名）的有序列表 */
export type TreeOrder = ReadonlyMap<string, readonly string[]>;

export const NO_TREE_ORDER: TreeOrder = new Map();

function baseName(rel: string): string {
  return rel.split('/').pop() ?? rel;
}

function parentOf(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

const isPendingNode = (node: TopicTreeNode) => node.kind === 'book' && !!node.pending;

/**
 * 一层排好：记录里有的按记录，记录外的按名字自然排序排在后面（文件夹和文件不分先后），导入中的占位行垫底。
 * 记录里有、这一层已经没有的名字自然被跳过。
 */
export function sortTreeLevel(nodes: TopicTreeNode[], dir: string, order: TreeOrder): TopicTreeNode[] {
  const recorded = order.get(dir);
  const at = new Map((recorded ?? []).map((name, i) => [name, i]));
  const rank = (node: TopicTreeNode) => (isPendingNode(node) ? Infinity : at.get(baseName(node.rel)) ?? -1);
  return nodes.sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra === rb) return ra === Infinity ? 0 : collator.compare(a.name, b.name);
    if (ra === Infinity || rb === Infinity) return ra === Infinity ? 1 : -1;
    // 记录外的（-1）排在记录里的后面
    if (ra === -1) return 1;
    if (rb === -1) return -1;
    return ra - rb;
  });
}

/** 整棵树按顺序记录重排（就地排，返回同一个数组） */
export function sortTopicTree(topicDir: string, nodes: TopicTreeNode[], order: TreeOrder): TopicTreeNode[] {
  const walk = (level: TopicTreeNode[], dir: string) => {
    sortTreeLevel(level, dir, order);
    for (const node of level) if (node.kind === 'folder') walk(node.children, node.rel);
  };
  walk(nodes, topicDir);
  return nodes;
}

/** 一层里能记进顺序的名字（占位行不算），按现在的显示顺序 */
export function treeLevelNames(level: readonly TopicTreeNode[]): string[] {
  return level.filter(node => !isPendingNode(node)).map(node => baseName(node.rel));
}

/**
 * 拖动松手后这一层的新顺序：picked 是落进这一层的几项（名字已按落盘后的算好、保持原来的相对顺序），
 * 插在 before 这一行前面（null = 放到最后）；这一层里原有的 picked 项先拿掉。
 */
export function reorderTreeLevel(
  level: readonly TopicTreeNode[],
  picked: ReadonlyArray<{ rel: string; name: string }>,
  before: string | null,
): string[] {
  const leaving = new Set(picked.map(item => item.rel));
  const rest = level.filter(node => !isPendingNode(node) && !leaving.has(node.rel));
  const at = before === null ? -1 : rest.findIndex(node => node.rel === before);
  const names = rest.map(node => baseName(node.rel));
  const i = at === -1 ? names.length : at;
  return [...names.slice(0, i), ...picked.map(item => item.name), ...names.slice(i)];
}

/**
 * 建树。`topicDir` 是主题文件夹（如 `AI 助手怎么记住用户`），entries 是 listTree 的全量结果。
 */
export function buildTopicTree(
  topicDir: string,
  entries: readonly WikiEntry[],
  index: Pick<WikiIndex, 'byRel' | 'sourceRefs'>,
  books: readonly Pick<Book, 'id' | 'title' | 'format' | 'relPath' | 'firstOpenedAt'>[],
  order: TreeOrder = NO_TREE_ORDER,
): TopicTreeNode[] {
  const prefix = `${topicDir}/`;
  const bookByRel = new Map<string, (typeof books)[number]>();
  const bookById = new Map<string, (typeof books)[number]>();
  for (const book of books) {
    if (book.relPath) bookByRel.set(book.relPath, book);
    bookById.set(book.id, book);
  }
  /** 在别的主题里有替身的书 */
  const sharedIds = new Set<string>();
  for (const [rel, bookId] of index.sourceRefs ?? []) if (!rel.startsWith(prefix)) sharedIds.add(bookId);
  const bookNode = (book: (typeof books)[number], rel: string, reference = false): TopicTreeNode => ({
    kind: 'book',
    rel,
    name: book.title,
    bookId: book.id,
    format: book.format,
    unseen: book.firstOpenedAt == null,
    fileRel: book.relPath ?? rel,
    ...(reference ? { reference } : {}),
    ...(!reference && sharedIds.has(book.id) ? { shared: true } : {}),
  });
  const placed = new Set<string>();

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
      placed.add(rel);
      siblings.push(bookNode(book, rel));
      continue;
    }
    const refBookId = index.sourceRefs?.get(rel);
    if (refBookId) {
      const target = bookById.get(refBookId);
      if (target) siblings.push(bookNode(target, rel, true));
      continue;
    }
    if (entry.isDir) {
      const node = {
        kind: 'folder' as const,
        rel,
        name: baseName(rel),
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

  // 二进制原文：文件夹已经建好了，按位置挂上去。所在文件夹不在树里（刚被外面删了）就先挂根下，别让它消失
  for (const book of books) {
    const rel = book.relPath;
    if (!rel?.startsWith(prefix) || placed.has(rel) || insideOpaque(rel)) continue;
    (childrenOf(parentOf(rel)) ?? rootChildren).push(bookNode(book, rel));
  }

  return sortTopicTree(topicDir, rootChildren, order);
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

/**
 * 把导入中的文件按最终位置插进树（落点文件夹的最后，导入完会按这个位置记进顺序）；还不存在的子文件夹先搭出来。
 * 导入完、真文件已经进树的不再出占位；真文件还没刷出来时占位继续转。
 */
export function mergeTreeImports(topicDir: string, nodes: readonly TopicTreeNode[], items: readonly TreeImportRow[]): TopicTreeNode[] {
  const own = items.filter(item => item.dir === topicDir || item.dir.startsWith(`${topicDir}/`));
  if (own.length === 0) return nodes as TopicTreeNode[];
  const known = new Set<string>();
  const clone = (level: readonly TopicTreeNode[]): TopicTreeNode[] => level.map(node => {
    known.add(node.rel);
    if (node.kind === 'book') known.add(node.fileRel);
    return node.kind === 'folder' ? { ...node, children: clone(node.children) } : node;
  });
  const root = clone(nodes);
  for (const item of own) {
    if (item.status === 'done' && (!item.rel || known.has(item.rel))) continue;
    let level = root;
    let dir = topicDir;
    for (const segment of item.dir.slice(topicDir.length + 1).split('/').filter(Boolean)) {
      dir = `${dir}/${segment}`;
      let folder = level.find((node): node is Extract<TopicTreeNode, { kind: 'folder' }> => node.kind === 'folder' && node.rel === dir);
      if (!folder) {
        folder = { kind: 'folder', rel: dir, name: segment, children: [] };
        level.push(folder);
      }
      level = folder.children;
    }
    level.push({
      kind: 'book',
      rel: `${item.dir}/.importing-${item.id}`,
      name: item.name,
      bookId: '',
      format: item.format,
      unseen: false,
      fileRel: '',
      pending: item,
    });
  }
  return root;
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

/** 拖放规则：不能拖回原位，文件夹不能拖进自己里面 */
export function canDropInto(node: TopicTreeNode, targetDir: string): boolean {
  if (parentOf(node.rel) === targetDir) return false;
  return !(node.kind === 'folder' && (targetDir === node.rel || targetDir.startsWith(`${node.rel}/`)));
}

/** 一组一起拖：任何一项进不去（文件夹拖进自己里面）整组都放不下；全都已经在这里也不算落点 */
export function canDropAllInto(nodes: readonly TopicTreeNode[], targetDir: string): boolean {
  if (nodes.some(node => node.kind === 'folder' && (targetDir === node.rel || targetDir.startsWith(`${node.rel}/`)))) return false;
  return nodes.some(node => parentOf(node.rel) !== targetDir);
}

export interface TreeMove {
  from: string;
  to: string;
}

/** 松手就先让树变成结果的样子，后台再真的挪 / 删；真结果到了这一步自动失效（找不到 from 了） */
export type TreeOptimisticOp =
  /** nodes 是松手那一刻的行（和 moves 一一对应）：后台刷新到一半、两头都找不到它时，靠它在新位置先顶着 */
  | { kind: 'move'; targetDir: string; moves: TreeMove[]; nodes: TopicTreeNode[] }
  | { kind: 'delete'; rels: string[] }
  /** 改名：同一层里 from 换成 to、显示新名字；node 同样是两头都找不到时顶上的那一行 */
  | { kind: 'rename'; from: string; to: string; name: string; node: TopicTreeNode }
  /** 新建：盘上还没有（或树还没重列）时先挂上这一行；真结果进树后自然不再补 */
  | { kind: 'add'; node: TopicTreeNode };

function levelOf(topicDir: string, nodes: TopicTreeNode[], dir: string): TopicTreeNode[] | null {
  if (dir === topicDir) return nodes;
  let level = nodes;
  let at = topicDir;
  for (const segment of dir.slice(topicDir.length + 1).split('/')) {
    at = `${at}/${segment}`;
    const folder = level.find(node => node.kind === 'folder' && node.rel === at);
    if (!folder || folder.kind !== 'folder') return null;
    level = folder.children;
  }
  return level;
}

/** 预估挪过去之后的位置：撞名按「名字 2」，和真正落盘的规则一样 */
export function planTreeMoves(topicDir: string, nodes: TopicTreeNode[], picked: readonly TopicTreeNode[], targetDir: string): TreeMove[] {
  const taken = new Set((levelOf(topicDir, nodes, targetDir) ?? []).map(node => node.rel));
  return picked.map(node => {
    const name = baseName(node.rel);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let to = `${targetDir}/${name}`;
    for (let n = 2; taken.has(to); n += 1) to = `${targetDir}/${stem} ${n}${ext}`;
    taken.add(to);
    return { from: node.rel, to };
  });
}

function rebaseNode(node: TopicTreeNode, to: string): TopicTreeNode {
  if (node.kind === 'folder') {
    return { ...node, rel: to, children: node.children.map(child => rebaseNode(child, `${to}/${baseName(child.rel)}`)) };
  }
  // 原文的 fileRel 不动：文件还没挪完，缩略图要读得到
  return { ...node, rel: to };
}

/**
 * 新到的行插进落点那一层后按 order 排（新建、挪进来的项由调用方先记进顺序；没记的按名字排在记录后面）；
 * 改名原地换掉，位置不动。
 */
export function applyTreeOp(topicDir: string, nodes: TopicTreeNode[], op: TreeOptimisticOp, order: TreeOrder = NO_TREE_ORDER): TopicTreeNode[] {
  if (op.kind === 'add') {
    if (findTreeNode(nodes, op.node.rel)) return nodes;
    const dir = parentOf(op.node.rel);
    const copy = (level: readonly TopicTreeNode[]): TopicTreeNode[] => level.map(node => (node.kind === 'folder' ? { ...node, children: copy(node.children) } : node));
    const root = copy(nodes);
    const level = levelOf(topicDir, root, dir);
    if (!level) return nodes;
    level.push(op.node);
    sortTreeLevel(level, dir, order);
    return root;
  }
  const moves = op.kind === 'move' ? op.moves : op.kind === 'rename' ? [{ from: op.from, to: op.to }] : [];
  const leaving = new Set(op.kind === 'delete' ? op.rels : moves.map(move => move.from));
  const pulled = new Map<string, TopicTreeNode>();
  const present = new Set<string>();
  /** 改名：原来那一行在它那一层的位置，新名字插回同一个位置 */
  let renameSlot: { level: TopicTreeNode[]; at: number } | null = null;
  const strip = (level: readonly TopicTreeNode[]): TopicTreeNode[] => {
    const out: TopicTreeNode[] = [];
    for (const node of level) {
      present.add(node.rel);
      if (leaving.has(node.rel)) {
        pulled.set(node.rel, node);
        if (op.kind === 'rename') renameSlot = { level: out, at: out.length };
        continue;
      }
      out.push(node.kind === 'folder' ? { ...node, children: strip(node.children) } : node);
    }
    return out;
  };
  const root = strip(nodes);
  if (op.kind === 'delete') return pulled.size > 0 ? root : nodes;
  // 新位置已经有了（真结果进树）就不再补；原处还在就挪过去；原处也没了（刷新到一半）就拿松手时那一行顶上
  const arriving = moves.flatMap((move, i) => {
    if (present.has(move.to)) return [];
    const node = pulled.get(move.from) ?? (op.kind === 'move' ? op.nodes[i] : op.node);
    if (!node) return [];
    const moved = rebaseNode(node, move.to);
    return [op.kind === 'rename' ? { ...moved, name: op.name } : moved];
  });
  if (pulled.size === 0 && arriving.length === 0) return nodes;
  const slot = renameSlot as { level: TopicTreeNode[]; at: number } | null;
  if (op.kind === 'rename' && slot) {
    slot.level.splice(slot.at, 0, ...arriving);
    return root;
  }
  const dir = op.kind === 'move' ? op.targetDir : parentOf(op.from);
  const level = levelOf(topicDir, root, dir);
  if (!level) return nodes;
  level.push(...arriving);
  sortTreeLevel(level, dir, order);
  return root;
}

/** 按 rel 在树里找一行（文件夹里一层层往下找） */
export function findTreeNode(nodes: readonly TopicTreeNode[], rel: string): TopicTreeNode | null {
  for (const node of nodes) {
    if (node.rel === rel) return node;
    if (node.kind === 'folder' && rel.startsWith(`${node.rel}/`)) return findTreeNode(node.children, rel);
  }
  return null;
}

export { parentOf as treeParentOf, baseName as treeBaseName };
