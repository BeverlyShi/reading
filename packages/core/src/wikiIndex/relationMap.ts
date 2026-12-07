/**
 * 关系地图的建图引擎（任务 14 从界面 src/services/wiki/relationMap.ts 搬来）：地图界面与 browse_topics 的关系查询同一份，
 * 知识库服务的 pages.relationMap 也用它。界面那边只留边的说明文字（跟界面语言）。
 */
import type { WikiIndex, WikiPage } from './build.js';
import { buildNameIndex, resolveName } from './names.js';
import { bookIdFromTarget } from './refs.js';
import { topicDirOf, topicRelOf } from './layout.js';

/** 正文里 `[[book:…]]` 引用到的书 id */
export function referencedBookIds(linkNames: string[]): string[] {
  return [...new Set(linkNames.map(bookIdFromTarget).filter((id): id is string => id !== null))];
}

export type RelationMapNodeType = WikiPage['type'] | 'book';

export interface RelationMapNode<F extends string = string> {
  id: string;
  type: RelationMapNodeType;
  title: string;
  summary: string;
  page?: WikiPage;
  bookId?: string;
  /** 原文的格式（书库里没有这本书时为空）；照片集在地图上画成小相片 */
  bookFormat?: F;
  available: boolean;
  outputCitations: number;
  /** 地图上画进哪个主题框（主题节点 id）；不在任何主题文件夹里为空；摘录跟它的原文 */
  home?: string;
}

export interface RelationMapRelation {
  source: string;
  target: string;
  kind: 'link' | 'includes' | 'book';
  /** 主题 → 书的 includes 来自替身：书算这个主题的资料，但文件存放在别的主题 */
  reference?: boolean;
}

export interface RelationMapEdge {
  id: string;
  source: string;
  target: string;
  relations: RelationMapRelation[];
}

export interface RelationMap<F extends string = string> {
  nodes: RelationMapNode<F>[];
  edges: RelationMapEdge[];
}

/**
 * 页头声明的归属书：摘录取 book_id，主题取 book_ids。总结页头的 book_ids 已退役（与书只有正文引用，
 * 走下面的 link 边），残留的旧字段这里不认。
 */
export function ownedBookIds(page: WikiPage): string[] {
  if (page.type === 'excerpt') return page.bookId ? [page.bookId] : [];
  if (page.type === 'question') return page.bookIds ?? [];
  return [];
}

/** 地图会画出的全部书 ID（归属 + 正文 [[book:…]]），取书名必须用同一口径，否则节点会被误判为原书不可用。 */
export function relationMapBookIds(index: WikiIndex): string[] {
  return [...new Set([...index.byRel.values()].flatMap(page => [...ownedBookIds(page), ...referencedBookIds(page.linkNames)]))].sort();
}

/**
 * 全库只读图。三种线：正文链接（link，含正文书引用）、主题收录（includes：主题 → 页头 book_ids 的书，
 * 以及主题 → 页头 topic 写它的总结）、摘录挂原文（book：摘录 → 页头 book_id 的书）。
 * `dropMissingBooks`：书库里已经没有的书不画节点（连带它的边）。只有书名确实读完了才能开——
 * 还在读、读失败时 books 是空的，开了会把所有原文都当成删掉。
 */
export function buildRelationMap<F extends string = string>(
  index: WikiIndex,
  books: Array<{ id: string; title: string; format?: F }>,
  opts?: { dropMissingBooks?: boolean },
): RelationMap<F> {
  const nodes = new Map<string, RelationMapNode<F>>();
  const edges = new Map<string, RelationMapEdge>();
  const names = buildNameIndex(index);
  const booksById = new Map(books.map(book => [book.id, book]));
  // 图片不单独上地图，几百张会把地图撑满：只有被页面引用过、摘录过的才画
  const usedBooks = new Set([...index.byRel.values()].flatMap(page => [
    ...referencedBookIds(page.linkNames),
    ...(page.type === 'excerpt' && page.bookId ? [page.bookId] : []),
  ]));
  const ownedForMap = (page: WikiPage) => ownedBookIds(page).filter(id => booksById.get(id)?.format !== 'image' || usedBooks.has(id));

  for (const page of index.byRel.values()) {
    const id = `page:${page.rel}`;
    nodes.set(id, {
      id, type: page.type, title: page.title, summary: page.summary,
      page, available: true, outputCitations: 0,
    });
    for (const rawBookId of [...ownedForMap(page), ...referencedBookIds(page.linkNames)]) {
      const book = booksById.get(rawBookId);
      if (!book && opts?.dropMissingBooks) continue;
      const bookId = `book:${rawBookId}`;
      nodes.set(bookId, {
        id: bookId, type: 'book',
        // i18n-exception: 节点标题与说明同时经 mcpBridgeService 返回给 Claude，保持与 packages/core 同一中文口径
        title: book?.title || `原书已不可用（${rawBookId}）`,
        summary: book ? '' : '这本书已不在书库中，仍保留来源关系。', // i18n-exception: 同上，MCP 共用
        bookId: rawBookId, bookFormat: book?.format, available: !!book, outputCitations: 0,
      });
    }
  }

  // 每个非主题节点画进哪个主题框：只看文件实际存放的主题文件夹，主题节点得在图里；摘录先跟原文
  const homeOf = (rel: string | undefined) => {
    const dir = rel ? topicDirOf(rel, index.topicDirs) : null;
    const topic = dir ? `page:${topicRelOf(dir)}` : undefined;
    return topic && nodes.has(topic) ? topic : undefined;
  };
  for (const node of nodes.values()) {
    if (node.type !== 'book') continue;
    const home = homeOf(index.bookLocations?.get(node.bookId!));
    if (home) node.home = home;
  }
  for (const node of nodes.values()) {
    if (!node.page || node.type === 'question') continue;
    const bookHome = node.type === 'excerpt' && node.page.bookId ? nodes.get(`book:${node.page.bookId}`)?.home : undefined;
    const home = bookHome ?? homeOf(node.page.rel);
    if (home) node.home = home;
  }

  /** `主题文件夹\0书 id`：这个主题只是用替身引用这本书，文件存放在别的主题 */
  const firstSegment = (rel: string) => rel.split('/')[0];
  const referenced = new Set<string>();
  for (const [rel, bookId] of index.sourceRefs ?? []) {
    const stored = index.bookLocations?.get(bookId);
    if (stored && firstSegment(stored) !== firstSegment(rel)) referenced.add(`${firstSegment(rel)}\0${bookId}`);
  }

  const addRelation = (source: string, target: string, kind: RelationMapRelation['kind'], reference = false) => {
    if (source === target || !nodes.has(source) || !nodes.has(target)) return;
    const pair = [source, target].sort();
    const id = JSON.stringify(pair);
    let edge = edges.get(id);
    if (!edge) {
      edge = { id, source: pair[0], target: pair[1], relations: [] };
      edges.set(id, edge);
    }
    if (!edge.relations.some(relation => relation.source === source && relation.target === target && relation.kind === kind)) {
      edge.relations.push({ source, target, kind, ...(reference ? { reference } : {}) });
    }
  };

  for (const page of index.byRel.values()) {
    const source = `page:${page.rel}`;
    if (page.topic && page.type === 'output') {
      const topic = resolveName(names, page.topic, page.type, page.rel);
      if (topic?.type === 'question') addRelation(`page:${topic.rel}`, source, 'includes');
    }
    for (const rel of new Set(page.outLinks)) {
      const target = `page:${rel}`;
      addRelation(source, target, 'link');
      if (page.type === 'output' && target !== source && nodes.has(target)) {
        nodes.get(target)!.outputCitations += 1;
      }
    }
    for (const bookId of ownedForMap(page)) {
      addRelation(source, `book:${bookId}`, page.type === 'question' ? 'includes' : 'book', page.type === 'question' && referenced.has(`${firstSegment(page.rel)}\0${bookId}`));
    }
    for (const bookId of referencedBookIds(page.linkNames)) addRelation(source, `book:${bookId}`, 'link');
  }

  return {
    nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}
