import { buildNameIndex, resolveName } from './pageView';
import type { RelationKind } from './localGraph';
import type { RelationMap, RelationMapEdge, RelationMapNode, RelationMapRelation } from './relationMapTypes';
import type { WikiIndex } from './wikiIndex';

/** 全库只读图。父子统一按父 → 子存储，其余页面关系保留声明方向；归属按来源 → 书。 */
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
    if (page.type === 'source' && page.bookId) {
      const book = booksById.get(page.bookId);
      const bookId = `book:${page.bookId}`;
      nodes.set(bookId, {
        id: bookId, type: 'book', title: book?.title || `原书已不可用（${page.bookId}）`,
        summary: book ? '' : '这本书已不在书库中，仍保留来源关系。',
        bookId: page.bookId, available: !!book, outputCitations: 0,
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
    if (page.type === 'source' && page.bookId) addRelation(source, `book:${page.bookId}`, 'book');
  }

  return {
    nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** 一跳页面加其原书，来源与书成组裁剪；省略数量按所有候选节点去重计算。 */
export function selectLocalRelationMap(graph: RelationMap, centerId: string, limit = 20): RelationMap & { hiddenCount: number } {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  if (!byId.has(centerId)) return { nodes: [], edges: [], hiddenCount: 0 };
  const neighbors = new Set<string>();
  const conflicts = new Set<string>();
  const sourceBooks = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (edge.source === centerId || edge.target === centerId) {
      const neighbor = edge.source === centerId ? edge.target : edge.source;
      neighbors.add(neighbor);
      if (edge.conflict) conflicts.add(neighbor);
    }
    for (const relation of edge.relations) {
      if (relation.kind !== 'book') continue;
      const books = sourceBooks.get(relation.source) ?? new Set<string>();
      books.add(relation.target);
      sourceBooks.set(relation.source, books);
    }
  }

  const candidates = new Set(neighbors);
  for (const id of [centerId, ...neighbors]) {
    for (const book of sourceBooks.get(id) ?? []) candidates.add(book);
  }
  candidates.delete(centerId);
  const selected = new Set([centerId]);
  const capacity = Math.max(0, Math.min(20, Math.floor(limit)));
  const addGroup = (group: string[]) => {
    const missing = [...new Set(group)].filter(id => !selected.has(id));
    if (selected.size - 1 + missing.length > capacity) return;
    for (const id of missing) selected.add(id);
  };
  // 中心来源的原书优先，其他来源与书不可拆开。
  addGroup([...(sourceBooks.get(centerId) ?? [])]);
  const ordered = [...neighbors].sort((a, b) => Number(conflicts.has(b)) - Number(conflicts.has(a)) || a.localeCompare(b));
  for (const id of ordered) addGroup([id, ...(sourceBooks.get(id) ?? [])]);

  return {
    nodes: graph.nodes.filter(node => selected.has(node.id)),
    edges: graph.edges.filter(edge => selected.has(edge.source) && selected.has(edge.target)),
    hiddenCount: candidates.size - (selected.size - 1),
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
