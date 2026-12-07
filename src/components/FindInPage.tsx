/**
 * FindInPage — 任何页面 ⌘F / Ctrl+F 的页内查找框（右上角浮出）
 *
 * 菜单「Edit → Find…」带 CmdOrCtrl+F 快捷键，主进程推 `app:find` 过来打开；不在 Electron 里
 * （纯网页开发）时退回监听 keydown。不用 Electron 的 findInPage：它会把查找框自己输入框里的字也算进去，
 * 而且高亮样式改不了。这里自己走一遍窗口里看得见的文字，用 CSS Custom Highlight 上色，不改 DOM，
 * 编辑器里搜也不会动到正文。
 *
 * 搜的是整个窗口（侧栏、标签名也算），跳过查找框本身和看不见的元素。iframe 里的内容（EPUB 正文）
 * 搜不到；PDF 只加载当前页前后几页，也只能搜到这几页。
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronUp, Search, X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { listen } from '@/platform';
import { suspendViewportWindows } from '@/components/wiki/viewportWindow';

/** 命中太多时只标前这么多处，免得长页面每敲一个字都卡 */
const MAX_HITS = 2000;

function collectHits(query: string, ignore: Element | null): Range[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const visible = new Map<Element, boolean>();
  const isVisible = (el: Element) => {
    let v = visible.get(el);
    if (v === undefined) {
      v = el.checkVisibility({ checkVisibilityCSS: true } as CheckVisibilityOptions);
      visible.set(el, v);
    }
    return v;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: node => {
      const el = node.parentElement;
      if (!el || !node.nodeValue?.trim()) return NodeFilter.FILTER_REJECT;
      if (ignore?.contains(el) || el.closest('script,style,noscript,textarea')) return NodeFilter.FILTER_REJECT;
      return isVisible(el) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const hits: Range[] = [];
  for (let node = walker.nextNode(); node && hits.length < MAX_HITS; node = walker.nextNode()) {
    const text = node.nodeValue!.toLowerCase();
    for (let i = text.indexOf(needle); i !== -1 && hits.length < MAX_HITS; i = text.indexOf(needle, i + needle.length)) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + needle.length);
      hits.push(range);
    }
  }
  return hits;
}

/** 把命中滚进视野：逐层调可滚动的祖先，不用 scrollIntoView（它会连 overflow:hidden 的外壳一起滚歪） */
function reveal(range: Range) {
  for (let el = range.startContainer.parentElement; el && el !== document.body; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (!/(auto|scroll)/.test(overflowY) || el.scrollHeight <= el.clientHeight) continue;
    const r = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - 40) el.scrollTop += r.top - (box.top + box.height / 2);
  }
}

function paint(hits: Range[], index: number) {
  if (typeof Highlight === 'undefined') return;
  CSS.highlights.set('find-match', new Highlight(...hits.filter((_, i) => i !== index)));
  CSS.highlights.set('find-current', new Highlight(...(index >= 0 ? [hits[index]] : [])));
}

function clearPaint() {
  if (typeof Highlight === 'undefined') return;
  CSS.highlights.delete('find-match');
  CSS.highlights.delete('find-current');
}

export function FindInPage() {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Range[]>([]);
  const [index, setIndex] = useState(-1);
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 查找框开着时大页面编辑器不做视窗化：藏起来的块里的字也要搜得到（见 viewportWindow） */
  const resumeWindows = useRef<(() => void) | null>(null);
  useEffect(() => () => { resumeWindows.current?.(); }, []);

  const run = useCallback((q: string, keepIndex = -1) => {
    const next = collectHits(q, barRef.current);
    const i = next.length ? Math.min(Math.max(keepIndex, 0), next.length - 1) : -1;
    setHits(next);
    setIndex(i);
    paint(next, i);
    if (i >= 0) reveal(next[i]);
  }, []);

  const show = useCallback(() => {
    // 先选中文字再按 ⌘F：选中的字直接填进去（与浏览器一致）
    const picked = String(window.getSelection() ?? '').trim();
    const fromPage = picked && !picked.includes('\n') && picked.length <= 80 && !barRef.current?.contains(document.activeElement);
    resumeWindows.current ??= suspendViewportWindows();
    setOpen(true);
    if (fromPage) {
      setQuery(picked);
      run(picked);
    } else if (query) {
      // 再次打开：页面可能已经换了，按原词重搜
      run(query);
    }
    requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); });
  }, [query, run]);

  const close = useCallback(() => {
    resumeWindows.current?.();
    resumeWindows.current = null;
    setOpen(false);
    setHits([]);
    setIndex(-1);
    clearPaint();
  }, []);

  const step = (delta: number) => {
    // 页面在查找框开着时变了（切标签、编辑），旧命中就失效了，按原词重搜再跳
    if (hits.some(r => !r.startContainer.isConnected)) return run(query, index + delta);
    if (!hits.length) return;
    const i = (index + delta + hits.length) % hits.length;
    setIndex(i);
    paint(hits, i);
    reveal(hits[i]);
  };

  // 菜单快捷键（Electron）
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen('app:find', () => show())
      .then(u => { if (disposed) u(); else unlisten = u; })
      .catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [show]);

  // 不在 Electron 里（没有菜单）时退回 keydown；Electron 下菜单先吃掉了这一键，到不了这里
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show]);

  useEffect(() => clearPaint, []);

  if (!open) return null;

  const counter = query ? (hits.length ? `${index + 1}/${hits.length}` : t('find.none')) : '';

  return (
    // 浮在窗口顶部的拖窗区域上面：不标 no-drag 的话，Electron 把这里的点击当成拖窗，按钮全点不动
    <div
      ref={barRef}
      role="search"
      style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
      className="fixed right-4 top-11 z-[60] flex h-9 w-80 items-center gap-0.5 rounded-lg border border-border bg-background pe-1 ps-2.5 shadow-lg"
    >
      <Search className="size-3 shrink-0 text-muted-foreground" />
      <input
        ref={inputRef}
        value={query}
        placeholder={t('find.placeholder')}
        aria-label={t('find.placeholder')}
        autoComplete="off"
        spellCheck={false}
        onChange={e => { setQuery(e.target.value); run(e.target.value); }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        }}
        className="h-7 min-w-0 flex-1 bg-transparent px-1.5 text-xs outline-none placeholder:text-muted-foreground"
      />
      <span className={`whitespace-nowrap px-1.5 text-meta tabular-nums ${query && !hits.length ? 'text-destructive' : 'text-muted-foreground'}`}>
        {counter}
      </span>
      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
      <button
        type="button"
        title={t('find.previous')}
        aria-label={t('find.previous')}
        disabled={hits.length < 2}
        onClick={() => step(-1)}
        className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
      >
        <ChevronUp className="size-3" />
      </button>
      <button
        type="button"
        title={t('find.next')}
        aria-label={t('find.next')}
        disabled={hits.length < 2}
        onClick={() => step(1)}
        className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
      >
        <ChevronDown className="size-3" />
      </button>
      <button
        type="button"
        title={t('find.close')}
        aria-label={t('find.close')}
        onClick={close}
        className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}
