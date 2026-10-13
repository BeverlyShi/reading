/**
 * RailPanel — 右栏（局部关系图 · 按栏数分级降级）
 *
 * 分屏就让位：单栏时是今天的 400 宽整块（关系图 + 元信息），分成两栏时缩成 240 的文字栏
 * （只留元信息，关系图收进一个按钮）。图与面板不是被删掉，是被收进悬浮层——按钮点开，
 * 层贴着右栏左边浮出来，宽度照旧 400。
 *
 * 元信息跟着「聚焦栏」当前那个标签走；图的探索状态由页面外壳持有，不随标签切换。
 * 非主题页没有文档钩子（审查行、编辑者头像都要读盘），那几行只在主题标签出，其余从索引现算。
 */

import { useEffect, useState, type ReactNode } from 'react';
import { Waypoints } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { relatedConceptPages, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import type { OpenPeek } from './peekContext';
import { RelationGraph } from './RelationGraph';
import { STATUS_DOT, STATUS_LABEL } from './wikiVisuals';

/** 右栏两档形态：full=400 整块（单栏），text=240 文字栏（分屏） */
export type RailTier = 'full' | 'text';

export function RailPanel({ tier, page, isMain, index, names, aside, onOpenPage, onGraphContainer, onResetMap, revealGraph = 0, className }: {
  tier: RailTier;
  className?: string;
  /** 聚焦页：右栏这一刻在讲的那一页 */
  page: WikiPage;
  /** 聚焦的是不是主题标签——决定 aside（要文档钩子的那几行）能不能用 */
  isMain: boolean;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 主页的元信息（审查行、编辑者头像这些只有主栏拿得到） */
  aside?: ReactNode;
  onOpenPage: OpenPeek;
  onGraphContainer?: (element: HTMLDivElement | null) => void;
  onResetMap?: () => void;
  /** Opening a page from the map keeps the small graph visible as the rail shrinks. */
  revealGraph?: number;
}) {
  const { t } = useTranslation('map');
  const [open, setOpen] = useState(false);
  useEffect(() => { if (revealGraph > 0) setOpen(true); }, [revealGraph]);
  const toggleOpen = () => {
    if (!open) onResetMap?.();
    setOpen(value => !value);
  };
  // 悬浮层的 Esc 要抢在 usePageTabs 前面：那边监听在冒泡阶段关当前标签，这里捕获 + 拦截，
  // 于是「Esc 先收起悬浮层，再按才关标签」——按一下同时干两件事最容易让人以为点错了。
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
      <aside className={cn('w-[400px] shrink-0 h-full overflow-y-auto border-l border-border px-4 py-5 space-y-4 transition-[width] duration-200', className)}>
        {graphBody()}
      </aside>
    );
  }

  const label = t('knowledgeMap.localGraph');

  return (
    <aside
      className={cn(
        'w-[240px] shrink-0 h-full relative border-l border-border transition-[width] duration-200',
        className,
      )}
    >
      <div className="h-full overflow-y-auto px-3 py-4 space-y-3">
        <button
          onClick={toggleOpen}
          className="w-full h-7 inline-flex items-center gap-1.5 px-2 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <Waypoints className="size-3 shrink-0" />
          {label}
        </button>
        {isMain ? aside : <PageBrief page={page} index={index} names={names} onOpenPage={onOpenPage} />}
      </div>

      {open && (
        <>
          {/* 点层外收起：背板铺满窗口但压在悬浮层下面 */}
          <div className="fixed inset-0 z-30" onMouseDown={() => setOpen(false)} />
          <div className="absolute top-3 right-full mr-2 z-40 w-[400px] max-h-[calc(100%-24px)] overflow-y-auto rounded-xl border border-border bg-background shadow-lg p-4 space-y-4">
            {graphBody(() => setOpen(false))}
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
  const { t } = useTranslation('page');
  const concepts = relatedConceptPages(page, index, names);

  return (
    <>
      {page.type === 'question' && (
        <div className="flex items-center gap-2">
          <span className={`size-1.5 rounded-full ${STATUS_DOT[page.status]}`} />
          <span className="text-[11px] text-muted-foreground">{STATUS_LABEL[page.status]}</span>
        </div>
      )}
      {concepts.length > 0 && (
        <div>
          <div className="text-[11px] text-muted-foreground mb-2">{t('relatedConcepts')}</div>
          <div className="flex flex-wrap gap-1.5">
            {concepts.map(c => (
              <button
                key={c.rel}
                onClick={() => onOpenPage(c.rel)}
                title={c.rel}
                className="h-6 px-2 rounded-full bg-muted text-[11px] text-foreground/80 hover:bg-muted/70 transition-colors"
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
