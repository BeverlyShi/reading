/**
 * useDirtyPages — 全库有未审查改动的页面（审查三态为 dirty），给审查提示条（ReviewBanner）报数用。
 * 索引里已经找不到的 rel（刚删 / 改名）直接跳过。
 */

import { useMemo } from 'react';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { PageReviewState } from '@/services/wiki/reviewEngine';

export function useDirtyPages(index: WikiIndex, reviewStates: Map<string, PageReviewState>): WikiPage[] {
  return useMemo(
    () => [...reviewStates]
      .filter(([, state]) => state === 'dirty')
      .map(([rel]) => index.byRel.get(rel))
      .filter((p): p is WikiPage => p !== undefined),
    [reviewStates, index],
  );
}
