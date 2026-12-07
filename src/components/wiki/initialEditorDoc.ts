/**
 * initialEditorDoc — 编辑器的初始文档：大页面的 markdown 解析不占界面线程、不和挂载挤在一帧里。
 *
 * 大页面（200 节约 22 万字）解析一趟要 20–30ms，挂编辑器、建首屏 DOM 又是几十 ms。这里：
 * - 主题原生文档、短正文照旧当场给（几毫秒，拆开反而多闪一帧）；
 * - 长正文交给后台解析线程（workers/markdownParse.worker），界面线程同时把编辑器挂起来，解析完再装进去；
 *   后台线程起不来或出错，退回界面线程上解析（排在下一帧画完之后）；
 * - 解析结果按「正文 + 页面名」缓存最近几篇：切回刚看过的标签、外部改动重建编辑器，都不必再解析。
 *
 * 缓存里的文档是只读的：交给 TipTap 建文档（nodeFromJSON 不改入参），谁也不许就地改它。
 */

import { useEffect, useState } from 'react';
import type { JSONContent } from '@tiptap/react';
import { normalizeLeadingTitleDoc } from '@reading/core/wikiMarkup';
import { parseEditorDoc } from '@/services/wiki/editorDocParse';
import type { ParseRequest, ParseResponse } from '@/workers/markdownParse.worker';

/** 超过这么长的正文才拆出去解析（约 2 万字，解析 2–3ms 量级以上） */
export const DEFER_PARSE_CHARS = 20_000;
const CACHE_SIZE = 6;

const cache = new Map<string, JSONContent>();

function cacheKey(body: string, pageTitle: string | null): string {
  return `${pageTitle ?? '\u0000fragment'}\u0000${body}`;
}

function remember(key: string, doc: JSONContent): JSONContent {
  cache.delete(key);
  cache.set(key, doc);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return doc;
}

function parseHere(body: string, pageTitle: string | null): JSONContent {
  const key = cacheKey(body, pageTitle);
  return remember(key, cache.get(key) ?? parseEditorDoc(body, pageTitle));
}

// ── 后台解析线程 ─────────────────────────────────────────────────────────

let worker: Worker | null = null;
let workerBroken = false;
let nextId = 1;
const waiting = new Map<number, { resolve: (doc: JSONContent) => void; reject: (error: Error) => void }>();

function getWorker(): Worker | null {
  if (worker || workerBroken || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker(new URL('../../workers/markdownParse.worker.ts', import.meta.url), { type: 'module', name: 'markdown-parse' });
  } catch {
    workerBroken = true;
    return null;
  }
  worker.onmessage = (event: MessageEvent<ParseResponse>) => {
    const entry = waiting.get(event.data.id);
    if (!entry) return;
    waiting.delete(event.data.id);
    if ('doc' in event.data) entry.resolve(event.data.doc as JSONContent);
    else entry.reject(new Error(event.data.error));
  };
  worker.onerror = () => {
    // 线程本身起不来（脚本加载失败）：以后都在界面线程上解析，手上等着的退回去
    workerBroken = true;
    worker?.terminate();
    worker = null;
    for (const entry of waiting.values()) entry.reject(new Error('markdown parse worker failed'));
    waiting.clear();
  };
  return worker;
}

/**
 * 预热后台解析线程：线程脚本六百多 KB，第一次起要上百 ms。应用启动后的空闲时机先起好（本模块随编辑器进首包，
 * 加载即预热），真点开大页面时就不用再等它
 */
export function warmParseWorker(): void {
  if (worker || workerBroken || typeof window === 'undefined' || typeof Worker === 'undefined') return;
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(() => { getWorker(); }, { timeout: 1000 });
  else window.setTimeout(() => { getWorker(); }, 500);
}

function parseInWorker(body: string, pageTitle: string | null): Promise<JSONContent> {
  const target = getWorker();
  if (!target) return Promise.reject(new Error('no worker'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    const request: ParseRequest = { id, body, pageTitle };
    target.postMessage(request);
  });
}

/** 下一帧画完之后再跑（rAF 在绘制前，里面再排的任务落在绘制之后） */
function afterNextPaint(fn: () => void): () => void {
  let timer = 0;
  const frame = window.requestAnimationFrame(() => { timer = window.setTimeout(fn, 0); });
  return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
}

warmParseWorker();

// ── 对外 ─────────────────────────────────────────────────────────────────

export interface InitialDocSource {
  /** 主题原生文档（JSON）：不经 Markdown，直接用 */
  document?: JSONContent;
  /** 其余页面的正文 markdown（已剥 frontmatter） */
  body: string;
  /** 页面名；null = 只是正文片段（审查态逐块渲染），不处理开头的一级标题 */
  pageTitle: string | null;
}

/** 现在就能给出（原生文档、短正文、缓存命中）就当场给；否则 null */
export function peekInitialDoc({ document, body, pageTitle }: InitialDocSource): JSONContent | null {
  if (document) return pageTitle === null ? document : normalizeLeadingTitleDoc(document, pageTitle).doc;
  if (body.length <= DEFER_PARSE_CHARS || cache.has(cacheKey(body, pageTitle))) return parseHere(body, pageTitle);
  return null;
}

/**
 * 挂载时定下初始文档：能当场给就当场给；长正文先返回 null（调用方先把编辑器挂起来），解析好再给。
 * 只认挂载那一刻的入参——换页面由调用方用 key 重建。
 */
export function useInitialEditorDoc(source: InitialDocSource): JSONContent | null {
  const [doc, setDoc] = useState(() => peekInitialDoc(source));
  const [frozen] = useState(source);
  useEffect(() => {
    if (doc) return;
    let alive = true;
    let cancel = () => {};
    const { body, pageTitle } = frozen;
    const fallback = () => { cancel = afterNextPaint(() => { if (alive) setDoc(parseHere(body, pageTitle)); }); };
    parseInWorker(body, pageTitle).then(
      parsed => { if (alive) setDoc(remember(cacheKey(body, pageTitle), parsed)); },
      () => { if (alive) fallback(); },
    );
    return () => { alive = false; cancel(); };
  }, [doc, frozen]);
  return doc;
}
