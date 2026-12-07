/**
 * initialEditorDoc — 编辑器的初始文档：markdown → 编辑器文档这一步不和挂载挤在同一帧里。
 *
 * 大页面（200 节约 22 万字）解析一趟要 20–30ms，挂编辑器、建整篇 DOM 又是几十 ms，
 * 两样挤在一个任务里就是一帧长卡。这里把解析拆出去：
 * - 短页面照旧当场解析（几毫秒，拆开反而多闪一帧空白）；
 * - 长页面先交出这一帧（外壳、页头先画出来），下一个任务里解析，再挂编辑器；
 * - 解析结果按「正文 + 页面名」缓存最近几篇：切回刚看过的标签、外部改动重建编辑器，都不必再解析。
 *
 * 缓存里的文档是只读的：交给 TipTap 建文档（nodeFromJSON 不改入参），谁也不许就地改它。
 */

import { useEffect, useState } from 'react';
import type { JSONContent } from '@tiptap/react';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { normalizeLeadingTitle, normalizeLeadingTitleDoc } from '@reading/core/wikiMarkup';

/** 超过这么长的正文才拆到下一个任务里解析（约 2 万字，解析 2–3ms 量级以上） */
export const DEFER_PARSE_CHARS = 20_000;
const CACHE_SIZE = 6;

const cache = new Map<string, JSONContent>();

function cacheKey(body: string, pageTitle: string | null): string {
  return `${pageTitle ?? '\u0000fragment'}\u0000${body}`;
}

function parse(body: string, pageTitle: string | null): JSONContent {
  const key = cacheKey(body, pageTitle);
  const hit = cache.get(key);
  if (hit) {
    // 挪到最新
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  // 页面名在页头当大标题：开头那行 `# ` 与页面名同名就去掉，免得显示两遍。片段不在页面开头，不处理
  const doc = markdownToDoc(pageTitle === null ? body : normalizeLeadingTitle(body, pageTitle).body);
  cache.set(key, doc);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return doc;
}

export interface InitialDocSource {
  /** 主题原生文档（JSON）：不经 Markdown，直接用 */
  document?: JSONContent;
  /** 其余页面的正文 markdown（已剥 frontmatter） */
  body: string;
  /** 页面名；null = 只是正文片段（审查态逐块渲染），不处理开头的一级标题 */
  pageTitle: string | null;
}

/** 现在就能给出（原生文档、短正文、缓存命中）就当场给；否则 null，等 resolveInitialDoc */
export function peekInitialDoc({ document, body, pageTitle }: InitialDocSource): JSONContent | null {
  if (document) return pageTitle === null ? document : normalizeLeadingTitleDoc(document, pageTitle).doc;
  if (body.length <= DEFER_PARSE_CHARS || cache.has(cacheKey(body, pageTitle))) return parse(body, pageTitle);
  return null;
}

export function resolveInitialDoc({ document, body, pageTitle }: InitialDocSource): JSONContent {
  return peekInitialDoc({ document, body, pageTitle }) ?? parse(body, pageTitle);
}

/**
 * 挂载时定下初始文档：能当场给就当场给；长正文先返回 null（调用方这一帧不挂编辑器），
 * 交出这一帧后在下一个任务里解析。只认挂载那一刻的入参——换页面由调用方用 key 重建。
 */
export function useInitialEditorDoc(source: InitialDocSource): JSONContent | null {
  const [doc, setDoc] = useState(() => peekInitialDoc(source));
  const [frozen] = useState(source);
  useEffect(() => {
    if (doc) return;
    // 下一帧开画前再排一个任务：解析排在这一帧绘制之后，外壳先画出来
    let timer = 0;
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => setDoc(resolveInitialDoc(frozen)), 0);
    });
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [doc, frozen]);
  return doc;
}
