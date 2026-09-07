/**
 * RailPanel — 右栏（局部关系图 · 按栏数分级降级）
 *
 * 栏开得越多，右栏让得越多：一栏时是今天的 400 宽整块（关系图 + 元信息），两栏时缩成 240
 * 的文字栏（只留元信息，关系图收进一个按钮），三栏起缩成 48 的图标轨（竖排页名 + 一个图标）。
 * 图与面板不是被删掉，是被收进悬浮层——按钮点开，层贴着右栏左边浮出来，宽度照旧 400。
 *
 * 元信息跟着「聚焦栏」走；图的探索状态由页面外壳持有，不随预览栏焦点切换。
 * 非主栏没有文档钩子（审查行、编辑者头像都要读盘），那几行只在主栏出，其余从索引现算。
 *
 * 输出页（sidebar 给了）不走文字栏：线索面板本身就是密集面板，缩成 240 只会两头不讨好，
 * 一栏之外直接进图标轨，点开还是完整的面板。
 */

import { useEffect, useState, type ReactNode } from 'react';
import { PenLine, Sparkles, Waypoints, X } from 'lucide-react';
import { relatedConceptPages, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { countOutputCitations } from './OutputCitations';
import type { OpenPeek } from './peekContext';
import { RelationGraph } from './RelationGraph';
import { STATUS_DOT, typeDotClass } from './wikiVisuals';

/** 右栏三档形态：full=400 整块，text=240 文字栏，icon=48 图标轨 */
export type RailTier = 'full' | 'text' | 'icon';

export function RailPanel({ tier, page, isMain, index, names, openRels, aside, sidebar, onOpenPage, onOpenMap, onGraphContainer, onResetMap, revealGraph = 0 }: {
  tier: RailTier;
  /** 聚焦页：右栏这一刻在讲的那一页 */
  page: WikiPage;
  /** 聚焦的是不是主栏——决定 aside（要文档钩子的那几行）能不能用 */
  isMain: boolean;
  index: WikiIndex;
  names: WikiNameIndex;
  openRels: Set<string>;
  /** 主页的元信息（审查行、编辑者头像这些只有主栏拿得到） */
  aside?: ReactNode;
  /** 整个换掉右栏内容（输出页的线索面板） */
  sidebar?: (openPage: OpenPeek, openRels: Set<string>, openMap: () => void) => ReactNode;
  onOpenPage: OpenPeek;
  onOpenMap?: () => void;
  onGraphContainer?: (element: HTMLDivElement | null) => void;
  onResetMap?: () => void;
  /** Opening a page from the map keeps the small graph visible as the rail shrinks. */
  revealGraph?: number;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (revealGraph > 0) setOpen(true); }, [revealGraph]);
  const toggleOpen = () => {
    if (!open && !sidebar) onResetMap?.();
    setOpen(value => !value);
  };
  // 悬浮层的 Esc 要抢在 usePeekColumns 前面：那边监听在冒泡阶段关最右栏，这里捕获 + 拦截，
  // 于是「Esc 先收起悬浮层，再按才关栏」——按一下同时干两件事最容易让人以为点错了。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-knowledge-map="true"]')) return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  // 关系图那一路的关闭按钮长在图自己的标题行里，只有悬浮层给 onClose——400 整块不是层，没得关
  const graphBody = (onClose?: () => void) => (
    <>
      <RelationGraph onContainer={onGraphContainer} onClose={onClose} />
      {isMain ? aside : <PageBrief page={page} index={index} names={names} onOpenPage={onOpenPage} />}
    </>
  );

  if (tier === 'full') {
    return (
      <aside className="w-[400px] shrink-0 h-full overflow-y-auto border-l border-border px-4 py-5 space-y-4 transition-[width] duration-200">
        {sidebar ? sidebar(onOpenPage, openRels, onOpenMap ?? (() => {})) : graphBody()}
      </aside>
    );
  }

  const label = sidebar ? '线索面板' : '局部关系图';
  const Icon = sidebar ? Sparkles : Waypoints;
  const cites = sidebar ? 0 : countOutputCitations(page, index);

  return (
    <aside
      className={cn(
        'shrink-0 h-full relative border-l border-border transition-[width] duration-200',
        tier === 'icon' ? 'w-12' : 'w-[240px]',
      )}
    >
      {tier === 'text' ? (
        <div className="h-full overflow-y-auto px-3 py-4 space-y-3">
          <button
            onClick={toggleOpen}
            className="w-full h-7 inline-flex items-center gap-1.5 px-2 rounded-md text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            {label}
          </button>
          {isMain ? aside : <PageBrief page={page} index={index} names={names} onOpenPage={onOpenPage} />}
        </div>
      ) : (
        <div className="h-full flex flex-col items-center gap-3 py-4">
          <span className={typeDotClass(page.type)} />
          <span
            title={page.title}
            className="max-h-[140px] truncate text-[12px] text-muted-foreground"
            style={{ writingMode: 'vertical-rl' }}
          >
            {page.title}
          </span>
          <button
            onClick={toggleOpen}
            title={label}
            aria-label={label}
            className={cn(
              'w-8 h-8 shrink-0 flex items-center justify-center rounded-md transition-colors',
              open ? 'text-primary bg-muted' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <Icon className="h-4 w-4" />
          </button>
          {cites > 0 && (
            <span
              title={`被 ${cites} 篇输出引用`}
              className="shrink-0 inline-flex flex-col items-center gap-0.5 px-1 py-1 rounded-md bg-muted text-[10px] text-muted-foreground tabular-nums"
            >
              <PenLine className="h-3 w-3" />
              {cites}
            </span>
          )}
        </div>
      )}

      {open && (
        <>
          {/* 点层外收起：背板铺满窗口但压在悬浮层下面 */}
          <div className="fixed inset-0 z-30" onMouseDown={() => setOpen(false)} />
          <div className="absolute top-3 right-full mr-2 z-40 w-[400px] max-h-[calc(100%-24px)] overflow-y-auto rounded-xl border border-border bg-background shadow-lg p-4 space-y-4">
            {sidebar ? (
              <>
                {/* 线索面板自己的标题行没有关闭入口，外层这一行得留着 */}
                <div className="flex items-center gap-2">
                  <span className="flex-1 min-w-0 truncate text-[12px] font-semibold" title={page.rel}>
                    {label} · {page.title}
                  </span>
                  <button
                    onClick={() => setOpen(false)}
                    title="关闭"
                    aria-label="关闭"
                    className="w-[22px] h-[22px] shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {sidebar(onOpenPage, openRels, onOpenMap ?? (() => {}))}
              </>
            ) : graphBody(() => setOpen(false))}
          </div>
        </>
      )}
    </aside>
  );
}

/**
 * PageBrief — 非主栏聚焦时的元信息：只出索引里现算得出来的三样。
 * 审查行与编辑者头像要 useWikiDocument 读盘，那是主栏 aside 的活，这里不出。
 */
export function PageBrief({ page, index, names, onOpenPage }: {
  page: WikiPage;
  index: WikiIndex;
  names: WikiNameIndex;
  onOpenPage: (rel: string) => void;
}) {
  const concepts = relatedConceptPages(page, index, names);

  return (
    <>
      {page.type === 'question' && (
        <div className="flex items-center gap-2">
          <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[page.status]}`} />
          <span className="text-[12px] text-muted-foreground">{page.status}</span>
        </div>
      )}
      {concepts.length > 0 && (
        <div>
          <div className="text-[12px] font-semibold text-muted-foreground mb-2">相关概念</div>
          <div className="flex flex-wrap gap-1.5">
            {concepts.map(c => (
              <button
                key={c.rel}
                onClick={() => onOpenPage(c.rel)}
                title={c.rel}
                className="h-6 px-2 rounded-full bg-muted text-[12px] text-foreground/80 hover:bg-muted/70 transition-colors"
              >
                {c.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
