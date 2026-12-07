import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { openUrl } from '@/platform';
import { useTranslation } from 'react-i18next';
import { getYouTubeVideoId } from '@/services/youtube';
import { YouTubePlayer } from './YouTubePlayer';
import { getContentRawText } from '@/services/contentRawService';
import { parsePosition, formatParaPosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { Book } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { DOC, DOC_CARD, DOC_H1, DOC_META, DOC_WRAP } from '@/components/wiki/docLayout';
import { isDesktop } from '@/services/env';
import { appFetch } from '@/services/httpClient';
import { sanitizeArticleHtml } from '@/services/htmlSanitize';
import { toContainerCoords } from '@/lib/selectionCoords';
import { rangeHtml, writeBookRefClipboard } from '@/lib/readerCopy';
import type { BookRefPayload } from '@/services/wiki/refClipboard';
import { hasRemoteImages, localizeArticleImages } from '@/services/articleImageService';
import { hasMathDelimiters, renderMathIn } from '@/services/mathRender';
import 'katex/dist/katex.min.css';
import { LoadingVeil } from '@/components/LoadingVeil';
import type { Highlight } from '@/services/wiki/highlights';
import { NoteMarkers } from './NoteMarkers';
import { useArticleHighlights } from './useArticleHighlights';
import { getProgress } from '@/stores/entityCache';

function plainTextToHtml(text: string): string {
  const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const parts: string[] = [];
  let current = '';
  for (const line of lines) {
    if (/^\d+\s*[|｜.]/.test(line)) {
      if (current) { parts.push(`<p>${current}</p>`); current = ''; }
      parts.push(`<h3>${line}</h3>`);
      continue;
    }
    if (!current) {
      current = line;
    } else if (current.endsWith('：') || current.endsWith(':') || line.length < 25) {
      current += line;
    } else {
      parts.push(`<p>${current}</p>`);
      current = line;
    }
  }
  if (current) parts.push(`<p>${current}</p>`);
  return parts.join('');
}

/** 这个节点落在第几段（`data-para-index` 是 IntersectionObserver 那一趟打上的）；不在正文里就是 null */
function paraIndexOf(node: Node | null | undefined): number | null {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  const para = el?.closest('[data-para-index]');
  const raw = para?.getAttribute('data-para-index');
  return raw == null ? null : Number(raw);
}

/** 这一段落在选区里的那部分文字：选区两端各自截一刀，整段在选区外就得到空串 */
function textInSelection(range: Range, el: Element): string {
  const clamped = (el.ownerDocument ?? document).createRange();
  clamped.selectNodeContents(el);
  if (range.compareBoundaryPoints(Range.START_TO_START, clamped) > 0) {
    clamped.setStart(range.startContainer, range.startOffset);
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, clamped) < 0) {
    clamped.setEnd(range.endContainer, range.endOffset);
  }
  return clamped.toString();
}

/** 选区覆盖到的段落，按文档顺序：每段各记自己的段号与选区内的那部分文字 */
function selectionBlocks(range: Range, container: HTMLElement): BookRefPayload['blocks'] {
  const blocks: BookRefPayload['blocks'] = [];
  for (const el of container.querySelectorAll<HTMLElement>('[data-para-index]')) {
    const text = textInSelection(range, el);
    if (!text.trim()) continue;
    blocks.push({ position: formatParaPosition(Number(el.getAttribute('data-para-index'))), text });
  }
  return blocks;
}

// 消毒白名单与微信图床 referrerpolicy hook 统一收口在 services/htmlSanitize.ts
//（与知乎入库侧共用同一配置，改白名单只改那一处）。

interface ArticleReaderProps {
  book: Book;
  /** 页头的页面名（同总结页的 DOC_H1）；不给就不出标题行 */
  title?: string;
  /** 页面名下面那一行元信息（同总结页的 DOC_META：作者、原链接…）；不给就不出 */
  meta?: React.ReactNode;
  onProgress: (position: string, percent: number) => void;
  onSelect?: (params: SelectionParams) => void;
  /**
   * 正文直接由调用方给（收件箱条目：临时 Book，id 形如 `feed:xxx`，库里根本没有这一行）。
   * 给了就不读 content_raw、也不跑图片本地化——那两条路都按 bookId 落库，临时 Book 不能碰。
   */
  html?: string;
  /**
   * 正文顶部的额外内容（收件箱条目的标题 + 元信息）。渲染在 `<article>` 内、正文之前，
   * 与正文同宽同缩进、跟着一起滚。段落定位会跳过这一块（见 data-article-header）。
   */
  header?: React.ReactNode;
  /** 这篇文章的高亮（摘录页里带位置的条目）；不给就不画 */
  highlights?: Highlight[];
  /** 点了正文里的一处高亮（选区为空时的单击） */
  onHighlightClick?: (id: string) => void;
  /** 点了页边的笔记标记 */
  onNoteMarkerClick?: (id: string) => void;
  /** 正开着卡片的那处高亮：页边标记不再出悬停预览 */
  activeHighlightId?: string | null;
}

export const ArticleReader = forwardRef<ReaderHandle, ArticleReaderProps>(
  ({ book, title, meta, onProgress, onSelect, html: htmlOverride, header, highlights, onHighlightClick, onNoteMarkerClick, activeHighlightId }, ref) => {
    const { t } = useTranslation('reader');
    const scrollRef      = useRef<HTMLDivElement>(null);
    const articleRef     = useRef<HTMLDivElement>(null);
    const [html, setHtml] = useState('');
    const [loading, setLoading] = useState(true);
    const [totalParas, setTotalParas] = useState(1);
    const [currentPara, setCurrentPara] = useState(0);
    const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // ── Load & sanitize HTML ──────────────────────────────────────────────────
    useEffect(() => {
      let cancelled = false;
      setLoading(true);

      if (htmlOverride !== undefined) {
        setHtml(sanitizeArticleHtml(htmlOverride.includes('<') ? htmlOverride : plainTextToHtml(htmlOverride)));
        setLoading(false);
        return;
      }

      getContentRawText(book.id).then(raw => {
        if (cancelled) return;
        // Plain text fallback: merge short lines into proper paragraphs
        const asHtml = raw.includes('<') ? raw : plainTextToHtml(raw);
        setHtml(sanitizeArticleHtml(asHtml));
        // 图片本地化补跑：正文里还有外链图就再抓一次（幂等，改写结果下次打开生效）
        if (hasRemoteImages(asHtml)) {
          void localizeArticleImages(book.id, book.sourceUrl);
        }
      }).catch(() => {
        if (!cancelled) setHtml('');
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });

      return () => { cancelled = true; };
    }, [book.id, book.sourceUrl, htmlOverride]);

    // ── Intercept link clicks → open in system browser ────────────────────────
    useEffect(() => {
      const el = articleRef.current;
      if (!el) return;
      const handler = (e: MouseEvent) => {
        const anchor = (e.target as HTMLElement).closest('a');
        if (!anchor) return;
        e.preventDefault();
        const href = anchor.getAttribute('href');
        if (!href) return;
        if (isDesktop()) {
          openUrl(href).catch(() => {});
        }
      };
      el.addEventListener('click', handler);
      return () => el.removeEventListener('click', handler);
    }, [html]);

    // ── 图床防盗链兜底（微信 mmbiz / 知乎 zhimg）──────────────────────────────────
    // WKWebView 不可靠地遵守 referrerpolicy="no-referrer"，图片仍带来源被拒（返回占位图）。
    // 改由原生 HTTP（appFetch，不带 Referer）取图 → 内存 blob URL 喂回 <img>，绕开 WebView
    // 的图片加载器。仅代理已知防盗链域名；图片不入库、随读随取，保持「在线加载」的轻量。
    useEffect(() => {
      const el = articleRef.current;
      if (!el || !html || !isDesktop()) return;

      const objectUrls: string[] = [];
      let cancelled = false;

      const imgs = Array.from(el.querySelectorAll<HTMLImageElement>('img')).filter(img => {
        const url = img.getAttribute('data-src') || img.getAttribute('src') || '';
        return /mmbiz\.qpic\.cn|mmbiz\.qlogo\.cn|\.zhimg\.com/.test(url);
      });

      imgs.forEach(async img => {
        const url = img.getAttribute('data-src') || img.getAttribute('src');
        if (!url) return;
        try {
          const resp = await appFetch(url, { method: 'GET' });
          if (!resp.ok || cancelled) return;
          const blob = await resp.blob();
          if (cancelled) return;
          const objUrl = URL.createObjectURL(blob);
          objectUrls.push(objUrl);
          img.src = objUrl;
        } catch {
          /* 单图失败保持原状，不阻断其余图片 */
        }
      });

      return () => {
        cancelled = true;
        objectUrls.forEach(u => URL.revokeObjectURL(u));
      };
    }, [html]);

    // ── 数学公式：正文里的裸 LaTeX 现场渲染成 KaTeX ────────────────────────────────
    // 只改行内内容，不增删 p/h/li 这些块级节点，所以排在段落索引之前跑也不影响 para:N。
    useEffect(() => {
      const el = articleRef.current;
      if (!el || !html || !hasMathDelimiters(html)) return;
      renderMathIn(el);
    }, [html]);

    // ── IntersectionObserver: track current paragraph + total count ───────────
    useEffect(() => {
      const container = articleRef.current;
      if (!container || !html) return;

      // header 里的 h1/p 不算正文段落，否则 para:N 会整体偏移（旧进度全错位）
      const paras = Array.from(
        container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, blockquote'),
      ).filter(el => !el.closest('[data-article-header]'));
      paras.forEach((el, i) => el.setAttribute('data-para-index', String(i)));
      setTotalParas(Math.max(paras.length, 1));

      const obs = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              const idx = Number((entry.target as HTMLElement).getAttribute('data-para-index') ?? 0);
              setCurrentPara(idx);
            }
          }
        },
        { threshold: 0.5 },
      );
      paras.forEach(el => obs.observe(el));
      return () => obs.disconnect();
    }, [html]);

    // ── 高亮：排在段落编号之后，按 para:N 找起始段 ─────────────────────────────
    const cardRef = useRef<HTMLDivElement>(null);
    const marks = useArticleHighlights(articleRef, scrollRef, html, highlights);

    // ── Restore initial scroll position ───────────────────────────────────────
    const restoredRef = useRef(false);
    const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
      if (!html || restoredRef.current) return;
      // 一次性恢复：进度现取（不订阅，存进度不让阅读器重渲）
      const pos = getProgress(book.id)?.position ?? book.progress?.cfiPosition;
      if (!pos) return;
      const parsed = parsePosition(pos);
      if (parsed.type !== 'para') return;
      restoredRef.current = true;
      restoreTimerRef.current = setTimeout(() => {
        restoreTimerRef.current = null;
        const el = articleRef.current?.querySelector(`[data-para-index="${parsed.para}"]`);
        el?.scrollIntoView({ block: 'start' });
      }, 100);
    }, [html, book.id]);

    // ── Emit progress ─────────────────────────────────────────────────────────
    useEffect(() => {
      const pct = Math.round((currentPara / totalParas) * 100);
      onProgress(formatParaPosition(currentPara), pct);
    }, [currentPara, totalParas, onProgress]);

    // ── Text selection → SelectionActionBar ───────────────────────────────────
    const { hitTest } = marks;
    const handleMouseUp = useCallback((event: React.MouseEvent) => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        // 没划字的单击：点中已有的高亮就交给阅读器开浮条（改颜色、笔记、删除）
        const id = onHighlightClick ? hitTest(event.clientX, event.clientY) : null;
        if (id) onHighlightClick?.(id);
        return;
      }
      if (!onSelect) return;
      const selectedText = sel.toString().trim();
      if (!selectedText) return;
      const root = scrollRef.current;
      if (!root) return;
      const range = sel.getRangeAt(0);
      // 根元素铺满外层 relative 容器，减去它的视口坐标就得到弹层要的容器坐标
      const coords = toContainerCoords(range.getBoundingClientRect(), root.getBoundingClientRect());
      onSelect({
        // 划的是哪一段就报哪一段：阅读进度的 currentPara 是「看到哪儿了」，
        // 长文里往回选一段时它俩差得很远，摘录会落到看不见的地方
        cfiRange: formatParaPosition(paraIndexOf(range.startContainer) ?? currentPara),
        selectedText,
        contextSentence: selectedText,
        ...coords,
      });
    }, [onSelect, currentPara, onHighlightClick, hitTest]);

    // ── 复制原文 → 剪贴板多带一份出处 ──────────────────────────────────────────
    // 收件箱条目是临时 Book（`feed:` 前缀，库里没有这一行），跳不回去，不接管复制
    const refBookId = book.id.startsWith('feed:') ? null : book.id;
    const handleCopy = useCallback((event: React.ClipboardEvent) => {
      const container = articleRef.current;
      const sel = window.getSelection();
      if (!refBookId || !container || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const text = sel.toString();
      if (!text.trim()) return;
      const range = sel.getRangeAt(0);
      const blocks = selectionBlocks(range, container);
      // 一段都没对上（选到 header、或正文还没编号）就整块当一段，位置取选区起点那一段
      const payload: BookRefPayload = {
        v: 1, kind: 'book', bookId: refBookId,
        blocks: blocks.length > 0
          ? blocks
          : [{ position: formatParaPosition(paraIndexOf(range.startContainer) ?? currentPara), text }],
      };
      writeBookRefClipboard(event.clipboardData, payload, rangeHtml(range), text);
      event.preventDefault();
    }, [refBookId, currentPara]);

    // ── Imperative handle ─────────────────────────────────────────────────────
    useImperativeHandle(ref, () => ({
      jumpTo: async (position: string) => {
        const parsed = parsePosition(position);
        if (parsed.type !== 'para') return false;
        const el = articleRef.current?.querySelector(`[data-para-index="${parsed.para}"]`) as HTMLElement | null;
        if (!el) return false;
        // 显式跳转压过「恢复上次阅读进度」：点的是某一处原文，不是「接着读」。
        // 恢复那一趟可能还在 100ms 的定时器里等着，撤掉它，也把标记打上，免得随后又滚回去
        if (restoreTimerRef.current) { clearTimeout(restoreTimerRef.current); restoreTimerRef.current = null; }
        restoredRef.current = true;
        // Clear any previous highlight first
        if (highlightTimerRef.current) { clearTimeout(highlightTimerRef.current); highlightTimerRef.current = null; }
        articleRef.current?.querySelectorAll('.article-jump-highlight').forEach(e => e.classList.remove('article-jump-highlight'));
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('article-jump-highlight');
        return true;
      },
      removeHighlight: () => {
        if (highlightTimerRef.current) { clearTimeout(highlightTimerRef.current); highlightTimerRef.current = null; }
        articleRef.current?.querySelectorAll('.article-jump-highlight').forEach(e => e.classList.remove('article-jump-highlight'));
      },
      getProgress: () => Math.round((currentPara / totalParas) * 100),
      getCurrentPosition: () => formatParaPosition(currentPara),
      highlightAnchor: marks.anchorOf,
      revealHighlight: marks.reveal,
      highlightAt: marks.hitTest,
    }), [currentPara, totalParas, marks.anchorOf, marks.reveal, marks.hitTest]);

    useEffect(() => () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
    }, []);

    const youtubeVideoId = getYouTubeVideoId(book.sourceUrl);

    const articleHtml = html || `<p class="text-muted-foreground">${t('article.empty')}</p>`;
    // 这个对象必须 useMemo 固定住身份，别写回内联的 `{{ __html: ... }}`：React 19 对
    // dangerouslySetInnerHTML 只按对象身份比较（不比较里头的 __html 字符串），每次重渲染
    // 拿到新对象就会无条件重设 innerHTML，把正文整块销毁重建——用户正拖着的选区会被截断、
    // KaTeX 现场渲染的公式、图片本地化改写、.article-jump-highlight 全被冲掉。
    const bodyHtml = useMemo(() => ({ __html: articleHtml }), [articleHtml]);
    const articleProps = {
      ref: articleRef,
      onCopy: handleCopy,
      // 正文排版与页面同一套（WikiEditor 的 prose-sm + wiki-lists + wiki-headings，链接 --link 蓝）：
      // 原文打开就是一张页面，不再有电子书式的字体 / 字号 / 底色设置。
      // contain:paint —— WebKit 画多行选区时会把行间的空隙铺到最近的绘制根整宽，
      // 不加这一条，选区高亮会一路铺到阅读区左右边缘（跳转高亮的 outline 只溢出 4px，裁不到）
      className: 'prose prose-sm prose-neutral wiki-lists wiki-headings max-w-none [contain:paint] [&_ul]:ps-6 [&_ol]:ps-6 [&_li]:ps-0.5 [&_li>p]:my-0 [&_li>p+p]:mt-2 [&_li>ul]:my-1 [&_li>ol]:my-1 [&_a]:text-link [&_a]:no-underline [&_a:hover]:underline',
    };

    if (loading) {
      return (
        <div className="relative h-full">
          <LoadingVeil label={t('article.loading')} />
        </div>
      );
    }

    return (
      // 外壳照总结页的 DocCardFrame（.doc-wrap > .doc > .doc-card）：页面名、元信息、视频、正文一起滚。
      // 页头在 <article> 外面，段落编号（para:N）只数 <article> 里的块，旧进度与书角标不受影响。
      <div ref={scrollRef} className={DOC_WRAP} onMouseUp={handleMouseUp}>
        <div className={DOC}>
          <div ref={cardRef} className={`relative ${DOC_CARD}`}>
            {title && <h1 className={DOC_H1}>{title}</h1>}
            {meta && <div className={DOC_META}>{meta}</div>}
            {youtubeVideoId && <YouTubePlayer key={`${book.id}:${youtubeVideoId}`} videoId={youtubeVideoId} className="mb-6" />}
            {header ? (
              // 有 header 时正文得多套一层（dangerouslySetInnerHTML 不能和 children 共存）
              <article {...articleProps}>
                <div data-article-header className="not-prose">{header}</div>
                {/* 正文多包了一层，prose 的「首尾节点去外边距」就落不到真正的首尾段上，补回来 */}
                <div
                  className="[&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
                  dangerouslySetInnerHTML={bodyHtml}
                />
              </article>
            ) : (
              <article {...articleProps} dangerouslySetInnerHTML={bodyHtml} />
            )}
            {highlights && onNoteMarkerClick && (
              <NoteMarkers
                highlights={highlights}
                ranges={marks.rangesRef}
                layoutVersion={marks.layoutVersion}
                containerRef={cardRef}
                suppressPreview={!!activeHighlightId}
                onOpen={onNoteMarkerClick}
              />
            )}
          </div>
        </div>

        <style>{`
          ${marks.css}
          article .article-jump-highlight {
            background-color: color-mix(in oklab, var(--warning) 28%, transparent) !important;
            border-radius: 4px;
            outline: 2px solid color-mix(in oklab, var(--warning) 55%, transparent);
            outline-offset: 2px;
            transition: background-color 0.3s ease-out, outline-color 0.3s ease-out;
          }
          /* long display math scrolls horizontally instead of widening the text column */
          article .katex-display {
            overflow-x: auto;
            overflow-y: hidden;
            padding: 2px 0;
          }
        `}</style>
      </div>
    );
  },
);

ArticleReader.displayName = 'ArticleReader';
