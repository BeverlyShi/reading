/**
 * 名字 → 页面的解析（从界面 src/services/wiki/pageView.ts 搬来，任务 14：服务里改名、改链接要用同一套解析）。
 * 界面 pageView 原位置只留再导出。
 */
import { PAGE_TYPE_ORDER, pickLinkCandidate, type LegacyAwarePageType, type WikiIndex, type WikiPage, type WikiPageType } from './build.js';
import { normalizeLinkRel, normalizeLinkTarget } from './links.js';

/** 类型参数只在迁移时放宽（并进了待迁移的旧内容总结，见 withLegacySourcePages），界面一律用默认 */
export type WikiNameIndex<T extends LegacyAwarePageType = WikiPageType> = Map<string, WikiPage<T>[]>;

const REL_KEY_PREFIX = '\u0000rel:';

/** 规范化名字 → 候选页（按类型顺序排好），一次算好给整页的链接复用 */
export function buildNameIndex<T extends LegacyAwarePageType = WikiPageType>(index: WikiIndex<T>): WikiNameIndex<T> {
  const names: WikiNameIndex<T> = new Map();
  for (const page of index.byRel.values()) {
    const relKey = normalizeLinkRel(page.rel);
    if (relKey) names.set(REL_KEY_PREFIX + relKey, [page]);
    const key = normalizeLinkTarget(page.title);
    const bucket = names.get(key);
    if (bucket) bucket.push(page);
    else names.set(key, [page]);
  }
  for (const bucket of names.values()) {
    bucket.sort((a, b) => {
      const ta = PAGE_TYPE_ORDER.indexOf(a.type);
      const tb = PAGE_TYPE_ORDER.indexOf(b.type);
      return ta !== tb ? ta - tb : a.rel.localeCompare(b.rel);
    });
  }
  return names;
}

/**
 * 按名字取页；fromRel（发起链接的那一页）给的话本主题优先，fromType 给的话同目录优先。
 * 找不到返回 null（= 悬空）
 */
export function resolveName<T extends LegacyAwarePageType = WikiPageType>(
  names: WikiNameIndex<T>,
  name: string,
  fromType?: LegacyAwarePageType,
  fromRel?: string,
): WikiPage<T> | null {
  const rel = normalizeLinkRel(name);
  if (rel) {
    const exact = names.get(REL_KEY_PREFIX + rel) ?? (!rel.toLowerCase().endsWith('.md')
      ? names.get(REL_KEY_PREFIX + `${rel}.md`)
      : undefined);
    if (exact?.[0]) return exact[0];
  }
  const bucket = names.get(normalizeLinkTarget(name));
  if (!bucket || bucket.length === 0) return null;
  return pickLinkCandidate(bucket, fromType, fromRel);
}

/**
 * 按 rel 取页；没有就是 null（页面被删/改名了）。引用块的出处存的是 rel 而不是页面名——
 * 同名页不必再择优，直接就是那一页。名字索引里已经有全部页面，不为它再建一张表。
 */
export function resolveRel(names: WikiNameIndex, rel: string): WikiPage | null {
  for (const bucket of names.values()) {
    const hit = bucket.find(p => p.rel === rel);
    if (hit) return hit;
  }
  return null;
}
