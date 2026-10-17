import i18n from '@/i18n';
import { buildNameIndex, resolveName } from './pageView';
import type { RelationKind } from './localGraph';
import type { RelationMap, RelationMapEdge, RelationMapNode, RelationMapRelation } from './relationMapTypes';
import type { WikiIndex, WikiPage } from './wikiIndex';
import { referencedBookIds } from './bookReference';

/**
 * 页头声明的归属书：摘录取 book_id，主题取 book_ids。概念 / 实体页头的 book_ids 已退役（与书只有正文引用，
 * 走下面的 link 边），残留的旧字段这里不认，等 migrateKnowledgeTopics 改成正文书引用行。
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
 * 全库只读图。父子统一按父 → 子存储，其余页面关系保留声明方向；归属按摘录 / 主题 → 书，正文书引用是 link 边。
 * `dropMissingBooks`：书库里已经没有的书不画节点（连带它的边）。只有书名确实读完了才能开——
 * 还在读、读失败时 books 是空的，开了会把所有原文都当成删掉。
 */
export function buildRelationMap(
  index: WikiIndex,
  books: Array<{ id: string; title: string }>,
  opts?: { dropMissingBooks?: boolean },
): RelationMap {
  const nodes = new Map<string, RelationMapNode>();
  const edges = new Map<string, RelationMapEdge>();
  const names = buildNameIndex(index);
  const booksById = new Map(books.map(book => [book.id, book]));

  for (const page of index.byRel.values()) {
    const id = `page:${page.rel}`;
    nodes.set(id, {
      id, type: page.type, title: page.title, summary: page.summary,
      page, available: true, outputCitations: 0,
    });
    for (const rawBookId of [...ownedBookIds(page), ...referencedBookIds(page.linkNames)]) {
      const book = booksById.get(rawBookId);
      if (!book && opts?.dropMissingBooks) continue;
      const bookId = `book:${rawBookId}`;
      nodes.set(bookId, {
        id: bookId, type: 'book',
        // i18n-exception: 节点标题与说明同时经 mcpBridgeService 返回给 Claude，保持与 packages/core 同一中文口径
        title: book?.title || `原书已不可用（${rawBookId}）`,
        summary: book ? '' : '这本书已不在书库中，仍保留来源关系。', // i18n-exception: 同上，MCP 共用
        bookId: rawBookId, available: !!book, outputCitations: 0,
      });
    }
  }

  const addRelation = (source: string, target: string, kind: RelationMapRelation['kind']) => {
    if (source === target || !nodes.has(source) || !nodes.has(target)) return;
    const pair = [source, target].sort();
    const id = JSON.stringify(pair);
    let edge = edges.get(id);
    if (!edge) {
      edge = { id, source: pair[0], target: pair[1], relations: [], conflict: false };
      edges.set(id, edge);
    }
    if (!edge.relations.some(relation => relation.source === source && relation.target === target && relation.kind === kind)) {
      edge.relations.push({ source, target, kind });
    }
    if (kind === 'conflict') edge.conflict = true;
  };

  for (const page of index.byRel.values()) {
    const source = `page:${page.rel}`;
    const declarations: Array<[string[], RelationKind, boolean]> = [
      [page.relations.parent, 'parent', true],
      [page.relations.children, 'parent', false],
      [page.relations.related, 'related', false],
      [page.relations.dependsOn, 'depends', false],
      [page.relations.conflictsWith, 'conflict', false],
    ];
    for (const [targets, kind, reverse] of declarations) {
      for (const name of targets) {
        const target = resolveName(names, name, page.type);
        if (target) {
          const targetId = `page:${target.rel}`;
          addRelation(reverse ? targetId : source, reverse ? source : targetId, kind);
        }
      }
    }
    for (const rel of new Set(page.outLinks)) {
      const target = `page:${rel}`;
      addRelation(source, target, 'link');
      if (page.type === 'output' && target !== source && nodes.has(target)) {
        nodes.get(target)!.outputCitations += 1;
      }
    }
    for (const bookId of ownedBookIds(page)) addRelation(source, `book:${bookId}`, 'book');
    for (const bookId of referencedBookIds(page.linkNames)) addRelation(source, `book:${bookId}`, 'link');
  }

  return {
    nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function describeMapEdge(edge: RelationMapEdge, graph: RelationMap): string {
  const titles = new Map(graph.nodes.map(node => [node.id, node.title]));
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  return edge.relations.map(relation => {
    const source = titles.get(relation.source) ?? relation.source;
    const target = titles.get(relation.target) ?? relation.target;
    switch (relation.kind) {
      case 'parent': return i18n.t('map:edges.parent', { source, target });
      case 'related': return i18n.t('map:edges.related', { source, target });
      case 'depends': return i18n.t('map:edges.depends', { source, target });
      case 'conflict': return i18n.t('map:edges.conflict', { source, target });
      case 'link': return i18n.t('map:edges.link', { source, target });
      case 'book': return types.get(relation.source) === 'question' ? i18n.t('map:edges.topicIncludes', { source, target }) : i18n.t('map:edges.sourceBook', { source, target });
    }
  }).join(i18n.t('map:edges.separator'));
}
