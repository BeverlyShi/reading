import { useMemo, useState } from 'react';
import { updateWikiIndexPage, type WikiIndex } from '@/services/wiki/wikiIndex';

/** 草稿投影出来的索引 → 它基于的那份完整索引 */
const draftBases = new WeakMap<WikiIndex, WikiIndex>();

/**
 * 这份索引是不是 base 本身、或由 base 投影一页草稿得来：两种都是完整的图（只是当前主题页换成了正在编辑的内容），
 * 地图可以据此清理失效坐标、存坐标和归属
 */
export function isIndexOrDraftOf(index: WikiIndex, base: WikiIndex): boolean {
  return index === base || draftBases.get(index) === base;
}

/** 草稿只投影到当前主题视图；普通文字输入保留索引引用，避免地图重复布局。 */
export function useTopicDraftIndex(index: WikiIndex, rel: string, text: string | null): WikiIndex {
  const candidate = useMemo(() => {
    if (text === null) return index;
    const next = updateWikiIndexPage(index, rel, text, index.byRel.get(rel)?.mtimeMs ?? null);
    if (next !== index) draftBases.set(next, index);
    return next;
  }, [index, rel, text]);
  const page = candidate.byRel.get(rel);
  const key = JSON.stringify([page?.bookIds, page?.linkNames, page?.topic, page?.referenceBooks, page?.noResearchNote, page?.status]);
  const [previous, setPrevious] = useState({ base: index, rel, active: text !== null, key, index: candidate });

  // 与当前输入同步派生，不能等 effect：两处视图必须在同一次渲染拿到新关系。
  if (previous.base !== index || previous.rel !== rel || previous.active !== (text !== null) || previous.key !== key) {
    setPrevious({ base: index, rel, active: text !== null, key, index: candidate });
    return candidate;
  }
  return previous.index;
}
