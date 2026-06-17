/**
 * ScopeSwitcher — 常驻范围切换器（BEV-231 / BEV-228 子任务③）
 *
 * 主题工作台顶部常驻一条：左「主题锚」（父/容器）｜ 右「阅读源托盘」（成员书）。
 * 同一时刻一个高亮 = 当前画布范围（project→主题锚亮；book→对应书卡亮）。
 *  - 点书卡本体 → 切到该书画布（单书镜头）+ 开阅读面板（CanvasWorkspacePage 接线）。
 *  - 悬停书卡浮出两个动作（取代旧的画布内容节点，BEV：合并重复书卡）：
 *      「阅读」→ 在主题内打开这本书（提炼进主题画布，画布范围不变）；
 *      「并入画布 / 收起」→ 把这本书的概念节点放进 / 收起主题画布。
 *  - 正在阅读的书 = 书卡选中态（原落在画布内容节点上的高亮挪到这里）。
 *  - 主次=容器包裹（变体 A）：托盘从锚右侧「长出」、同色系浅底，读作「这些书装在这个主题里」。
 *  - 渐进瘦身：≥5 本时非当前书收成封面缩略（hover 出书名），当前书始终完整（BEV-206 §E）。
 * 原型：prototype/BEV-228-用户流程原型.html（变体 A · 连体托盘）。
 */

import { FolderKanban, BookOpen } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';

export interface ScopeSwitcherBook {
  id: string;
  title: string;
  coverData?: string | null;
  progressPercent: number;
}

export type SwitcherActive = { kind: 'project' } | { kind: 'book'; id: string };

interface ScopeSwitcherProps {
  topicName: string;
  books: ScopeSwitcherBook[];
  active: SwitcherActive;
  /** 正在阅读面板打开的书 id → 对应书卡显示选中态（取代旧内容节点的「正在阅读」高亮） */
  readingId: string | null;
  /** 概念节点已并入主题画布的书集合 → 决定「并入画布 / 收起」按钮文案 */
  includedIds: Set<string>;
  onPickTopic: () => void;
  /** 点书卡本体 → 切到该书画布（单书镜头）+ 开阅读 */
  onPickBook: (id: string) => void;
  /** 悬停「阅读」→ 在主题内打开这本书（画布范围不变） */
  onReadBook: (id: string) => void;
  /** 悬停「并入画布 / 收起」→ 切换这本书概念节点在主题画布的显隐 */
  onToggleInclude: (id: string, included: boolean) => void;
}

const SLIM_THRESHOLD = 5; // ≥5 本：非当前书收成封面缩略

function Cover({ book, className }: { book: ScopeSwitcherBook; className?: string }) {
  return book.coverData ? (
    <img src={book.coverData} alt={book.title} className={cn('rounded object-cover shrink-0', className)} />
  ) : (
    <span
      className={cn('rounded shrink-0 flex items-end justify-center pb-0.5 text-white font-bold', className)}
      style={{ backgroundColor: getPlaceholderColor(book.title) }}
    >
      <span className="text-[9px] leading-none">{book.title?.[0] ?? '·'}</span>
    </span>
  );
}

export function ScopeSwitcher({
  topicName, books, active, readingId, includedIds,
  onPickTopic, onPickBook, onReadBook, onToggleInclude,
}: ScopeSwitcherProps) {
  const topicActive = active.kind === 'project';
  const slim = books.length >= SLIM_THRESHOLD;

  return (
    <div className="flex items-stretch shrink-0 select-none">
      {/* 主题锚（父/容器）：圆角偏左、压在托盘之上 */}
      <button
        type="button"
        onClick={onPickTopic}
        title={`回到「${topicName}」主题画布`}
        className={cn(
          'relative z-[2] inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-[13px] font-bold whitespace-nowrap transition',
          'border', topicActive
            ? 'bg-violet-600 text-white border-violet-600 shadow-[0_5px_18px_rgba(124,79,208,0.34)]'
            : 'bg-card text-violet-700 border-violet-400 hover:-translate-y-px hover:shadow-[0_5px_16px_rgba(124,79,208,0.22)] dark:text-violet-300',
        )}
      >
        <FolderKanban className="h-[15px] w-[15px]" />
        <span className="max-w-[160px] truncate">{topicName}</span>
        <span
          className={cn(
            'text-[9px] font-bold rounded px-1.5 py-0.5 tracking-wide',
            topicActive ? 'bg-white/90 text-violet-700' : 'bg-violet-100 text-violet-600 dark:bg-violet-500/15',
          )}
        >
          主题
        </span>
      </button>

      {/* 连体托盘（阅读源·成员书）：左缘塞到锚底下，同色系浅底把书圈成主题的家族 */}
      <div className="-ml-3.5 flex items-center gap-2 rounded-r-2xl border border-l-0 border-violet-200 bg-violet-50/70 pl-6 pr-3.5 py-1.5 dark:border-violet-500/20 dark:bg-violet-500/5">
        <span className="shrink-0 text-[10.5px] font-semibold text-violet-600/90 dark:text-violet-300/80">
          本主题 · {books.length} 本书
        </span>
        <div className="flex items-center gap-1.5">
          {books.map(b => {
            // 选中态 = 正在阅读这本书（取代旧内容节点的「正在阅读」高亮）
            const isReading = readingId === b.id;
            const compact = slim && !isReading;
            const included = includedIds.has(b.id);
            return (
              <div key={b.id} className="relative group/bk">
                {/* 书卡本体：点击 → 切到这本书的画布（单书镜头）+ 开阅读 */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onPickBook(b.id)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPickBook(b.id); } }}
                  title={compact ? `${b.title} · 进入这本书的画布` : `进入《${b.title}》的画布`}
                  className={cn(
                    'inline-flex items-center rounded-[11px] border bg-card transition cursor-pointer hover:-translate-y-px',
                    compact ? 'p-1.5 gap-0' : 'gap-2 py-1.5 pl-1.5 pr-3',
                    isReading
                      ? 'border-primary ring-[3px] ring-primary/15'
                      : 'border-border hover:border-primary/60',
                  )}
                >
                  <Cover book={b} className={compact ? 'h-[31px] w-[24px]' : 'h-[34px] w-[26px]'} />
                  {!compact && (
                    <span className="flex flex-col gap-1 leading-none">
                      <span className={cn('text-[12px] font-semibold whitespace-nowrap', isReading ? 'text-primary' : 'text-muted-foreground')}>
                        {b.title}
                      </span>
                      <span className="h-1 w-[52px] overflow-hidden rounded-full bg-foreground/10">
                        <span
                          className={cn('block h-full rounded-full', isReading ? 'bg-primary' : 'bg-muted-foreground/60')}
                          style={{ width: `${Math.max(0, Math.min(100, b.progressPercent))}%` }}
                        />
                      </span>
                    </span>
                  )}
                </div>

                {/* 悬停浮出的两个动作（取代旧画布内容节点）：阅读 / 并入画布。
                    外层 top-full 紧贴卡底 + pt-1 搭桥，避免鼠标移向浮层时的悬停断档。 */}
                <div className="absolute left-0 top-full z-50 hidden pt-1 group-hover/bk:block">
                  <div className="flex gap-1 rounded-lg border border-border bg-popover p-1 shadow-lg">
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); onReadBook(b.id); }}
                      title="在本主题内阅读这本书（提炼进主题画布）"
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-muted-foreground whitespace-nowrap transition hover:bg-muted hover:text-foreground"
                    >
                      <BookOpen className="h-3 w-3" /> 阅读
                    </button>
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); onToggleInclude(b.id, !included); }}
                      title={included ? '把这本书的概念节点从主题画布收起' : '把这本书的概念节点并入主题画布'}
                      className={cn(
                        'inline-flex items-center rounded-md px-2 py-1 text-[11px] font-semibold whitespace-nowrap transition',
                        included
                          ? 'bg-primary/10 text-primary hover:bg-primary/20'
                          : 'text-primary hover:bg-primary/10',
                      )}
                    >
                      {included ? '✓ 已并入 · 收起' : '＋ 并入画布'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
