import i18n from '@/i18n';
import type { RelationMap, RelationMapEdge } from './relationMapTypes';

import type { WikiIndex } from './wikiIndex';
import type { Book } from '@/types/book';
import { buildRelationMap as coreBuildRelationMap } from '@reading/core/wikiIndex/relationMap';

// 建图引擎已搬进 core（知识库服务的 pages.relationMap 同一份），这里只留边的说明文字（跟界面语言）
export { ownedBookIds, relationMapBookIds } from '@reading/core/wikiIndex/relationMap';

/** 全库只读图（见 core 的 buildRelationMap）；原文格式按书库的格式类型 */
export function buildRelationMap(
  index: WikiIndex,
  books: Array<{ id: string; title: string; format?: Book['format'] }>,
  opts?: { dropMissingBooks?: boolean },
): RelationMap {
  return coreBuildRelationMap<Book['format']>(index, books, opts);
}

export function describeMapEdge(edge: RelationMapEdge, graph: RelationMap): string {
  const titles = new Map(graph.nodes.map(node => [node.id, node.title]));
  return edge.relations.map(relation => {
    const source = titles.get(relation.source) ?? relation.source;
    const target = titles.get(relation.target) ?? relation.target;
    switch (relation.kind) {
      case 'link': return i18n.t('map:edges.link', { source, target });
      case 'includes': return i18n.t('map:edges.topicIncludes', { source, target });
      case 'book': return i18n.t('map:edges.sourceBook', { source, target });
    }
  }).join(i18n.t('map:edges.separator'));
}
