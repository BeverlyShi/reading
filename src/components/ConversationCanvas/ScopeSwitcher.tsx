/**
 * ScopeSwitcher — 常驻范围切换器（BEV-231 / BEV-228 子任务③）
 *
 * 主题工作台顶部常驻一条：左「主题锚」（父/容器）｜ 右「阅读源托盘」（成员书）。
 * 同一时刻一个高亮 = 当前画布范围（project→主题锚亮；book→对应书卡亮）。
 *  - 点主题锚 → 回主题画布（全景）；点某书 → 切到该书画布 + 开阅读面板（CanvasWorkspacePage 接线）。
 *  - 主次=容器包裹（变体 A）：托盘从锚右侧「长出」、同色系浅底，读作「这些书装在这个主题里」。
 *  - 渐进瘦身：≥5 本时非当前书收成封面缩略（hover 出书名），当前书始终完整（BEV-206 §E）。
 * 原型：prototype/BEV-228-用户流程原型.html（变体 A · 连体托盘）。
 */

import { FolderKanban } from 'lucide-react';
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
  onPickTopic: () => void;
  onPickBook: (id: string) => void;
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

export function ScopeSwitcher({ topicName, books, active, onPickTopic, onPickBook }: ScopeSwitcherProps) {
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
            const isActive = active.kind === 'book' && active.id === b.id;
            const compact = slim && !isActive;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => onPickBook(b.id)}
                title={compact ? `${b.title} · 切到这本书` : `切到《${b.title}》的画布`}
                className={cn(
                  'inline-flex items-center rounded-[11px] border bg-card transition hover:-translate-y-px',
                  compact ? 'p-1.5 gap-0' : 'gap-2 py-1.5 pl-1.5 pr-3',
                  isActive
                    ? 'border-primary ring-[3px] ring-primary/15'
                    : 'border-border hover:border-primary/60',
                )}
              >
                <Cover book={b} className={compact ? 'h-[31px] w-[24px]' : 'h-[34px] w-[26px]'} />
                {!compact && (
                  <span className="flex flex-col gap-1 leading-none">
                    <span className={cn('text-[12px] font-semibold whitespace-nowrap', isActive ? 'text-primary' : 'text-muted-foreground')}>
                      {b.title}
                    </span>
                    <span className="h-1 w-[52px] overflow-hidden rounded-full bg-foreground/10">
                      <span
                        className={cn('block h-full rounded-full', isActive ? 'bg-primary' : 'bg-muted-foreground/60')}
                        style={{ width: `${Math.max(0, Math.min(100, b.progressPercent))}%` }}
                      />
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
