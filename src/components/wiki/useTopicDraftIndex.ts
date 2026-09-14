import { useMemo, useState } from 'react';
import { updateWikiIndexPage, type WikiIndex } from '@/services/wiki/wikiIndex';

/** 草稿只投影到当前主题视图；普通文字输入保留索引引用，避免地图重复布局。 */
export function useTopicDraftIndex(index: WikiIndex, rel: string, text: string | null): WikiIndex {
  const candidate = useMemo(() => text === null ? index
    : updateWikiIndexPage(index, rel, text, index.byRel.get(rel)?.mtimeMs ?? null), [index, rel, text]);
  const page = candidate.byRel.get(rel);
  const key = JSON.stringify([page?.bookIds, page?.linkNames, page?.relations, page?.referenceBooks, page?.noResearchNote]);
  const [previous, setPrevious] = useState({ base: index, rel, active: text !== null, key, index: candidate });

  // 与当前输入同步派生，不能等 effect：两处视图必须在同一次渲染拿到新关系。
  if (previous.base !== index || previous.rel !== rel || previous.active !== (text !== null) || previous.key !== key) {
    setPrevious({ base: index, rel, active: text !== null, key, index: candidate });
    return candidate;
  }
  return previous.index;
}
