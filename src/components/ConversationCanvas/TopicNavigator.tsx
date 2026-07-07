/**
 * TopicNavigator — 主题标题 + 合并下拉（本主题的书 + 切换其他主题）+ 聚焦药丸
 *
 * 顶栏中部唯一导航控件（合并改版）：
 * - 标题 chip：当前主题名 + N 本 + 下拉开关；聚焦时右侧冒出「只看《X》✕」药丸（平时不占位）。
 * - 下拉：上段「本主题的书」（每行 阅读 / 靶心，可读可聚焦）+ 下段「切换到其他主题」（点=横跳画布）。
 *
 * 为什么书只展开当前主题：靶心聚焦的是「当前加载的画布」，其他主题画布未加载，其书无法聚焦；
 * 故其他主题只作切换入口（切过去后它的书才进到上段变得可操作），避免「操作没加载的画布」。
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Folder, FolderKanban, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BookScopeRow } from './BookScopeRow';

export interface NavBook {
  id: string;
  title: string;
  coverData?: string | null;
  progressPercent: number;
}

export interface OtherTheme {
  id: string;
  name: string;
  bookCount: number;
}

interface TopicNavigatorProps {
  /** 当前主题名 */
  topicName: string;
  /** 主题成员书数 */
  bookCount: number;
  /** 本主题成员书（含封面 / 进度），下拉「本主题的书」段 */
  memberBooks: NavBook[];
  /** 当前聚焦的书 id；null = 看全部 */
  focusBookId: string | null;
  /** 其他研究主题（已排除当前），下拉「切换到其他主题」段 */
  otherThemes: OtherTheme[];
  /** 切换到其他主题（横跳画布） */
  onSwitchTheme: (projectId: string) => void;
  /** 打开某书阅读（不聚焦） */
  onOpenReader: (id: string) => void;
  /** 切换某书聚焦 */
  onToggleFocus: (id: string) => void;
  /** 清聚焦（回全部） */
  onClearFocus: () => void;
}

export function TopicNavigator({
  topicName,
  bookCount,
  memberBooks,
  focusBookId,
  otherThemes,
  onSwitchTheme,
  onOpenReader,
  onToggleFocus,
  onClearFocus,
}: TopicNavigatorProps) {
  const [open, setOpen] = useState(false);
  const focusedBook = focusBookId ? memberBooks.find(b => b.id === focusBookId) : undefined;

  // 关闭一致性：Esc 关下拉。capture + preventDefault，让画布的 Esc 级联（useCanvasKeyboard）
  // 经 defaultPrevented 感知「本次已被浮层消费」，不再往下清选中。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  return (
    <div className="relative flex items-center gap-2">
      {/* 主题标题 + 下拉开关 */}
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-2 rounded-lg px-2.5 py-1 transition-colors hover:bg-muted"
      >
        <FolderKanban className="h-[15px] w-[15px] text-primary shrink-0" />
        <span className="max-w-[32vw] truncate text-[13px] font-semibold text-foreground">{topicName}</span>
        <span className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-primary">
          {bookCount} 本
        </span>
        <ChevronDown className={cn('h-3 w-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>

      {/* 聚焦药丸：仅聚焦时出现（平时不占位）。点 ✕ 回全部 */}
      {focusedBook && (
        <div className="flex shrink-0 items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-[11px] font-semibold text-primary">
          <span className="max-w-[16vw] truncate">只看《{focusedBook.title}》</span>
          <button
            type="button"
            onClick={onClearFocus}
            title="回到全部"
            className="flex h-4 w-4 items-center justify-center rounded-full transition-colors hover:bg-primary/20"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* 合并下拉 */}
      {open && (
        <>
          {/* 点击外部关闭层：必须 portal 到 body——顶栏居中容器带 -translate-x-1/2（transform），
              transform 会把 fixed 后代的包含块改成自己，导致「全屏」关闭层实际只有顶栏中间一小条、
              点画布空白关不掉（用户实测 bug 的根因）。 */}
          {createPortal(
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />,
            document.body,
          )}
          <div className="absolute left-0 top-full z-50 mt-1.5 w-[320px] rounded-xl border border-border bg-popover p-1.5 shadow-lg">
            {/* 上段：本主题的书 */}
            <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
              <span className="truncate text-[10px] font-bold tracking-wide text-muted-foreground">{topicName}</span>
              {focusBookId && (
                <button
                  type="button"
                  onClick={() => { onClearFocus(); setOpen(false); }}
                  className="shrink-0 text-[10px] font-semibold text-primary hover:underline"
                >
                  看全部 {bookCount} 本
                </button>
              )}
            </div>
            {memberBooks.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[11px] text-muted-foreground/70">本主题暂无素材书</div>
            ) : (
              <div className="max-h-[240px] space-y-0.5 overflow-auto">
                {memberBooks.map(b => (
                  <BookScopeRow
                    key={b.id}
                    book={b}
                    isFocused={b.id === focusBookId}
                    onOpenReader={() => { onOpenReader(b.id); setOpen(false); }}
                    onToggleFocus={() => { onToggleFocus(b.id); setOpen(false); }}
                  />
                ))}
              </div>
            )}

            {/* 下段：切换到其他主题 */}
            <div className="mx-1.5 my-1 h-px bg-border" />
            <div className="px-2.5 pb-1 pt-0.5 text-[10px] font-bold tracking-wide text-muted-foreground">切换到其他主题</div>
            {otherThemes.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[11px] text-muted-foreground/70">暂无其他主题</div>
            ) : (
              <div className="max-h-[180px] overflow-auto">
                {otherThemes.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => { onSwitchTheme(t.id); setOpen(false); }}
                    title={`切换到主题《${t.name}》的画布`}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted"
                  >
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1 truncate text-[13px] font-medium text-foreground">{t.name}</span>
                    <span className="shrink-0 text-[11px] font-semibold tabular-nums text-muted-foreground">{t.bookCount} 本</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
