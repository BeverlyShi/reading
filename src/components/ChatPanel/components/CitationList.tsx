import { useMemo, useState } from 'react';
import { BookOpen, ChevronRight, Globe } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatTimecode } from '@/services/transcriptReadService';
import { isTauri } from '@/services/env';
import { openUrl as tauriOpenUrl } from '@tauri-apps/plugin-opener';
import { safeHostname, isOpenableUrl } from '../chatUtils';
import type { Citation } from '@/services/aiChatService';
import type { WebCitation } from '@/services/citationLocator';

/* ── BEV-155/BEV-329 PR2：底部引用来源 ──
   书内：出处书 chips 常显（《书名》×N），点 chip 或「展开引文」再看逐条原文列表。
   网络：分组显示网页引用（若有）；行点击直接打开外链。 */
export function CitationList({
  citations,
  webCitations,
  onJump,
}: {
  citations?: Citation[];
  webCitations?: WebCitation[];
  onJump?: (citation: Citation) => void;
}) {
  const [open, setOpen] = useState(false);

  // 检查是否有内容可显示
  const hasCitations = (citations ?? []).length > 0;
  const hasWebCitations = (webCitations ?? []).length > 0;
  if (!hasCitations && !hasWebCitations) return null;

  // 按出处书聚合（保持首次出现顺序）；bookTitle 缺省（单书情境）归为「本书原文」
  const byBook = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of citations ?? []) {
      const key = c.bookTitle ?? '';
      m.set(key, (m.get(key) ?? 0) + 1);
    }
    return [...m.entries()];
  }, [citations]);

  // 打开外链的函数
  const openExternal = (url: string) => {
    if (!isOpenableUrl(url)) {
      console.warn('[CitationList] 非法 URL 协议，拒绝打开:', url);
      return;
    }
    if (isTauri()) {
      void tauriOpenUrl(url);
    } else {
      window.open(url, '_blank');
    }
  };

  return (
    <div className="not-prose mt-2 border-t border-border/40 pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {/* 书内引用 chips */}
        {byBook.map(([title, n]) => (
          <button
            key={title || '__self__'}
            type="button"
            onClick={() => setOpen(o => !o)}
            title={open ? '收起引文' : '展开引文'}
            className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-foreground/[0.03] px-2.5 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <BookOpen className="h-3 w-3" />
            <span className="font-medium text-foreground/80">{title ? `《${title}》` : '本书原文'}</span>
            ×{n}
          </button>
        ))}
        {/* 网络引用 chips */}
        {hasWebCitations && (
          <button
            type="button"
            onClick={() => setOpen(o => !o)}
            title={open ? '收起引文' : '展开引文'}
            className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-foreground/[0.03] px-2.5 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <Globe className="h-3 w-3" />
            <span className="font-medium text-foreground/80">网络引用</span>
            ×{webCitations?.length ?? 0}
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
        >
          {open ? '收起' : '展开引文'}
          <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
        </button>
      </div>
      {open && (
        <ol className="mt-1.5 flex flex-col gap-1">
          {/* 书内引用列表 */}
          {hasCitations && citations?.map((c) => {
            const jumpable = !!c.jumpCfi && !!onJump;
            const tMatch = /^t:(\d+)/.exec(c.jumpCfi);
            return (
              <li key={`e-${c.no}`} className="flex gap-1.5 text-xs leading-snug">
                <span className="shrink-0 text-muted-foreground/70 tabular-nums">{c.no}.</span>
                <button
                  type="button"
                  onClick={jumpable ? () => onJump!(c) : undefined}
                  disabled={!jumpable}
                  title={jumpable ? '跳转到原文' : '该段无法定位'}
                  className={cn(
                    'min-w-0 flex-1 text-left line-clamp-2',
                    jumpable
                      ? 'text-foreground/80 hover:text-primary transition-colors cursor-pointer'
                      : 'text-muted-foreground cursor-default',
                  )}
                >
                  {c.bookTitle && (
                    <span className="mr-1 rounded bg-foreground/[0.06] px-1 py-px text-[10px] font-medium text-muted-foreground">
                      《{c.bookTitle}》
                    </span>
                  )}
                  {tMatch && (
                    <span className="mr-1 rounded bg-type-video/12 px-1 py-px font-mono text-[10px] font-bold text-type-video">
                      {formatTimecode(Number(tMatch[1]))}
                    </span>
                  )}
                  「{c.text.trim()}」
                </button>
              </li>
            );
          })}
          {/* 网络引用列表 */}
          {hasWebCitations && webCitations?.map((w) => {
            const hostname = safeHostname(w.url);
            const title = w.pageTitle || hostname;
            return (
              <li key={`w-${w.id}`} className="flex gap-1.5 text-xs leading-snug">
                <span className="shrink-0 text-muted-foreground/70 tabular-nums">W{w.id}.</span>
                <button
                  type="button"
                  onClick={() => openExternal(w.url)}
                  title="打开网页"
                  className="min-w-0 flex-1 text-left line-clamp-2 text-foreground/80 hover:text-primary transition-colors cursor-pointer"
                >
                  <span className="mr-1 rounded bg-type-article/12 px-1 py-px text-[10px] font-medium text-type-article">
                    {title}
                  </span>
                  <span className="text-muted-foreground">· {hostname}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
