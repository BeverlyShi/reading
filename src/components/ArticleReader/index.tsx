import DOMPurify from 'dompurify';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { getContentRawText } from '@/services/contentRawService';
import { parsePosition, formatParaPosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { Book, ReaderSettings } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { THEME_COLORS } from '@/hooks/useEpub';
import { isTauri } from '@/services/env';
import { appFetch } from '@/services/httpClient';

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

// DOMPurify allowlist: keep semantic reading elements, strip dangerous tags
const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
    'ul', 'ol', 'li',
    'blockquote', 'pre', 'code',
    'figure', 'figcaption', 'img',
    'a', 'abbr', 'cite', 'time',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'div', 'span', 'section', 'article', 'aside',
  ],
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'id', 'target', 'rel', 'width', 'height', 'loading', 'referrerpolicy'],
  FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'button', 'select', 'textarea'],
};

// 微信图床（mmbiz.qpic.cn）防盗链：拒绝外站 Referer、放行无 Referer。
// 给所有正文图片强制 referrerpolicy="no-referrer"，请求便不带来源，图床返回真图。
// 对非微信图片同样无害，故统一处理。
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'IMG') {
    node.setAttribute('referrerpolicy', 'no-referrer');
  }
});

interface ArticleReaderProps {
  book: Book;
  settings: ReaderSettings;
  onProgress: (position: string, percent: number) => void;
  onSelect?: (params: SelectionParams) => void;
}

export const ArticleReader = forwardRef<ReaderHandle, ArticleReaderProps>(
  ({ book, settings, onProgress, onSelect }, ref) => {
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

      getContentRawText(book.id).then(raw => {
        if (cancelled) return;
        // Plain text fallback: merge short lines into proper paragraphs
        const asHtml = raw.includes('<') ? raw : plainTextToHtml(raw);
        const sanitized = DOMPurify.sanitize(asHtml, PURIFY_CONFIG) as unknown as string;
        setHtml(sanitized);
      }).catch(() => {
        if (!cancelled) setHtml('');
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });

      return () => { cancelled = true; };
    }, [book.id]);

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
        if (isTauri()) {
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
      if (!el || !html || !isTauri()) return;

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

    // ── IntersectionObserver: track current paragraph + total count ───────────
    useEffect(() => {
      const container = articleRef.current;
      if (!container || !html) return;

      const paras = Array.from(
        container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, blockquote'),
      );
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

    // ── Restore initial scroll position ───────────────────────────────────────
    const restoredRef = useRef(false);
    useEffect(() => {
      if (!html || restoredRef.current) return;
      const pos = book.progress?.cfiPosition;
      if (!pos) return;
      const parsed = parsePosition(pos);
      if (parsed.type !== 'para') return;
      restoredRef.current = true;
      setTimeout(() => {
        const el = articleRef.current?.querySelector(`[data-para-index="${parsed.para}"]`);
        el?.scrollIntoView({ block: 'start' });
      }, 100);
    }, [html, book.progress?.cfiPosition]);

    // ── Emit progress ─────────────────────────────────────────────────────────
    useEffect(() => {
      const pct = Math.round((currentPara / totalParas) * 100);
      onProgress(formatParaPosition(currentPara), pct);
    }, [currentPara, totalParas, onProgress]);

    // ── Text selection → SelectionActionBar ───────────────────────────────────
    const handleMouseUp = useCallback(() => {
      if (!onSelect) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const selectedText = sel.toString().trim();
      if (!selectedText) return;
      const range = sel.getRangeAt(0);
      const rect  = range.getBoundingClientRect();
      onSelect({
        cfiRange: formatParaPosition(currentPara),
        selectedText,
        contextSentence: selectedText,
        x: rect.left + rect.width / 2,
        y: rect.top,
        yBottom: rect.bottom,
      });
    }, [onSelect, currentPara]);

    // ── Imperative handle ─────────────────────────────────────────────────────
    useImperativeHandle(ref, () => ({
      jumpTo: async (position: string) => {
        const parsed = parsePosition(position);
        if (parsed.type !== 'para') return;
        const el = articleRef.current?.querySelector(`[data-para-index="${parsed.para}"]`) as HTMLElement | null;
        if (!el) return;
        // Clear any previous highlight first
        if (highlightTimerRef.current) { clearTimeout(highlightTimerRef.current); highlightTimerRef.current = null; }
        articleRef.current?.querySelectorAll('.article-jump-highlight').forEach(e => e.classList.remove('article-jump-highlight'));
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('article-jump-highlight');
      },
      removeHighlight: () => {
        if (highlightTimerRef.current) { clearTimeout(highlightTimerRef.current); highlightTimerRef.current = null; }
        articleRef.current?.querySelectorAll('.article-jump-highlight').forEach(e => e.classList.remove('article-jump-highlight'));
      },
      getProgress: () => Math.round((currentPara / totalParas) * 100),
      getCurrentPosition: () => formatParaPosition(currentPara),
    }), [currentPara, totalParas]);

    useEffect(() => () => { if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current); }, []);

    // ── Derive theme colors ───────────────────────────────────────────────────
    const themeBg = THEME_COLORS[settings.theme].bg;
    const themeFg = THEME_COLORS[settings.theme].fg;

    if (loading) {
      return (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          正在加载文章…
        </div>
      );
    }

    return (
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto transition-colors duration-300"
        style={{ backgroundColor: themeBg, color: themeFg }}
        onMouseUp={handleMouseUp}
      >
        <article
          ref={articleRef}
          className="mx-auto px-8 py-10 prose prose-neutral max-w-[720px]"
          style={{
            fontFamily: settings.fontFamily,
            fontSize: settings.fontSize,
            color: themeFg,
            '--tw-prose-body': themeFg,
            '--tw-prose-headings': themeFg,
            '--tw-prose-bold': themeFg,
            '--tw-prose-links': themeFg,
            '--tw-prose-quotes': themeFg,
          } as React.CSSProperties}
          dangerouslySetInnerHTML={{ __html: html || '<p class="text-muted-foreground">暂无内容</p>' }}
        />

        <style>{`
          article .article-jump-highlight {
            background-color: rgba(253, 224, 71, 0.5) !important;
            border-radius: 4px;
            outline: 2px solid rgba(253, 224, 71, 0.7);
            outline-offset: 2px;
            transition: background-color 0.3s ease-out, outline-color 0.3s ease-out;
          }
        `}</style>
      </div>
    );
  },
);

ArticleReader.displayName = 'ArticleReader';
