import { buildNameIndex, resolveName } from './pageView';
import type { RelationKind } from './localGraph';
import type { RelationMap, RelationMapEdge, RelationMapNode, RelationMapRelation } from './relationMapTypes';
import type { WikiIndex, WikiPage } from './wikiIndex';
import { referencedBookIds } from './bookReference';

/** 页头声明的归属书：来源 / 摘录取 book_id，主题 / 概念 / 实体取 book_ids。 */
export function ownedBookIds(page: WikiPage): string[] {
  if (page.type === 'source' || page.type === 'excerpt') return page.bookId ? [page.bookId] : [];
  if (page.type === 'question' || page.type === 'concept' || page.type === 'entity') return page.bookIds ?? [];
  return [];
}

/** 地图会画出的全部书 ID（归属 + 正文 [[book:…]]），取书名必须用同一口径，否则节点会被误判为原书不可用。 */
export function relationMapBookIds(index: WikiIndex): string[] {
  return [...new Set([...index.byRel.values()].flatMap(page => [...ownedBookIds(page), ...referencedBookIds(page.linkNames)]))].sort();
}

/** 全库只读图。父子统一按父 → 子存储，其余页面关系保留声明方向；归属按来源 / 主题 / 概念 / 实体 → 书。 */
export function buildRelationMap(index: WikiIndex, books: Array<{ id: string; title: string }>): RelationMap {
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
      const bookId = `book:${rawBookId}`;
      nodes.set(bookId, {
        id: bookId, type: 'book', title: book?.title || `原书已不可用（${rawBookId}）`,
        summary: book ? '' : '这本书已不在书库中，仍保留来源关系。',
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

/** 判定始终基于完整图，原书归属不代表页面已接入知识网络。 */
export function unconnectedPageIds(graph: RelationMap): Set<string> {
  const pageIds = new Set(graph.nodes.filter(node => node.type !== 'book').map(node => node.id));
  const unconnected = new Set(pageIds);
  for (const edge of graph.edges) {
    if (edge.source !== edge.target && pageIds.has(edge.source) && pageIds.has(edge.target)) {
      unconnected.delete(edge.source);
      unconnected.delete(edge.target);
    }
  }
  return unconnected;
}

export function describeMapEdge(edge: RelationMapEdge, graph: RelationMap): string {
  const titles = new Map(graph.nodes.map(node => [node.id, node.title]));
  return edge.relations.map(relation => {
    const source = `「${titles.get(relation.source) ?? relation.source}」`;
    const target = `「${titles.get(relation.target) ?? relation.target}」`;
    switch (relation.kind) {
      case 'parent': return `${source}是${target}的父级`;
      case 'related': return `${source}将${target}标记为相关`;
      case 'depends': return `${source}依赖${target}`;
      case 'conflict': return `${source}将${target}标记为冲突`;
      case 'link': return `${source}在正文中链接${target}`;
      case 'book': return `${source}的原文书籍是${target}`;
    }
  }).join('；');
}
