/**
 * TopicNavigator — 顶栏面包屑式主题/书导航（BEV-236 / 方案 E）
 *
 * 接替原横排 ScopeSwitcher：把主题/书切换收进顶栏标题行（0 新增高度）。
 *  - 主题态：标题即主题「📁 <主题> · 主题画布 ▾」，点开 = 分区导航下拉。
 *  - 书态：面包屑「[📁 主题 · 主题画布]  ›  《书名》▾」，主题部分是实体可点按钮（回主题画布）。
 *  - 分区下拉：① 主题画布·全景 ② 本主题·切换书（每行带「并入/收起」次级开关）③ 切换到其他主题。
 *  - 强调「主题可点」：进书时主题胶囊一次注意力脉冲 + 首次进书指引气泡（localStorage，仅前几次）。
 * 动画用 WAAPI / CSS（与 TopicsView 一致，不引入 motion 依赖），含 prefers-reduced-motion 兜底。
 * 原型：prototype/BEV-234-方案E-主题可点优化.html
 */

import { useEffect, useRef, useState } from 'react';
import { FolderKanban, ChevronDown, Check, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';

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
  topicName: string;
  books: NavBook[];
  /** 当前画布范围是某本书时的 id；null = 在主题画布（全景） */
  activeBookId: string | null;
  /** 概念节点已并入主题画布的书集合 */
  includedIds: Set<string>;
  /** 其他研究主题（已排除当前），喂下拉「切换到其他主题」 */
  otherThemes: OtherTheme[];
  onPickTopic: () => void;
  onPickBook: (id: string) => void;
  onToggleInclude: (id: string, included: boolean) => void;
  onSwitchTheme: (projectId: string) => void;
}

const COACH_KEY = 'bev236-theme-coach-count';
const COACH_MAX = 3; // 首次进书指引气泡只在前几次出现，之后不再打扰

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function Cover({ book, className }: { book: NavBook; className?: string }) {
  return book.coverData ? (
    <img src={book.coverData} alt="" className={cn('rounded object-cover shrink-0', className)} />
  ) : (
    <span
      className={cn('rounded shrink-0 flex items-end justify-center pb-0.5 text-white font-bold', className)}
      style={{ backgroundColor: getPlaceholderColor(book.title) }}
    >
      <span className="text-[9px] leading-none">{book.title?.[0] ?? '·'}</span>
    </span>
  );
}

export function TopicNavigator({
  topicName, books, activeBookId, includedIds, otherThemes,
  onPickTopic, onPickBook, onToggleInclude, onSwitchTheme,
}: TopicNavigatorProps) {
  const [open, setOpen] = useState(false);
  const [coach, setCoach] = useState(false);
  const homeRef = useRef<HTMLButtonElement>(null);
  const prevBookRef = useRef<string | null>(activeBookId);

  const inBook = activeBookId !== null;
  const activeBook = inBook ? books.find(b => b.id === activeBookId) : undefined;

  // 进书（主题→书）瞬间：主题胶囊播注意力脉冲 + 首次几次弹指引气泡
  useEffect(() => {
    const prev = prevBookRef.current;
    prevBookRef.current = activeBookId;
    if (prev === null && activeBookId !== null) {
      const reduced = prefersReducedMotion();
      const el = homeRef.current;
      if (el && !reduced) {
        el.animate(
          [{ boxShadow: '0 0 0 0 rgba(47,95,216,.55)' }, { boxShadow: '0 0 0 12px rgba(47,95,216,0)' }],
          { duration: 900, easing: 'cubic-bezier(.3,.8,.3,1)' },
        );
        el.animate(
          [{ transform: 'scale(1)' }, { transform: 'scale(1.07)' }, { transform: 'scale(1)' }],
          { duration: 560, easing: 'cubic-bezier(.3,1.4,.4,1)' },
        );
      }
      let n = 0;
      try { n = Number(localStorage.getItem(COACH_KEY) ?? '0'); } catch { /* ignore */ }
      if (n < COACH_MAX) {
        try { localStorage.setItem(COACH_KEY, String(n + 1)); } catch { /* ignore */ }
        setCoach(true);
        const t = setTimeout(() => setCoach(false), 2600);
        return () => clearTimeout(t);
      }
    }
  }, [activeBookId]);

  const dropdown = (
    <>
      {/* 透明背板：点外部关闭 */}
      <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
      <div className="absolute left-1/2 top-full z-50 mt-1.5 w-[320px] -translate-x-1/2 rounded-xl border border-border bg-popover p-1.5 shadow-[0_12px_36px_rgba(20,30,55,.18)]">
        {/* BEV-241 ① 主题文件夹头：主题 = 文件夹（点击回全景）。全景态高亮 + ✓ + 「N 本」计数 */}
        <button
          type="button"
          onClick={() => { onPickTopic(); setOpen(false); }}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 transition-colors',
            !inBook ? 'bg-primary/10' : 'hover:bg-muted',
          )}
        >
          <FolderKanban className={cn('h-4 w-4 shrink-0', !inBook ? 'text-primary' : 'text-muted-foreground')} />
          <span className={cn('truncate text-[12.5px] font-bold', !inBook ? 'text-primary' : 'text-foreground')}>{topicName}</span>
          <span className={cn(
            'rounded px-1.5 py-0.5 text-[9px] font-bold tracking-wide shrink-0',
            !inBook ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
          )}>全景</span>
          <span className="ml-auto text-[11px] font-semibold text-muted-foreground shrink-0">{books.length} 本</span>
          {!inBook && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
        </button>

        {/* BEV-241 ② 书 = 文件夹里的文件：缩进 + 左侧目录连接线，明确「挂在」主题之下 */}
        <div className="relative mt-0.5 max-h-[230px] overflow-auto pl-6">
          {/* 目录竖线 */}
          <span className="pointer-events-none absolute left-3 top-0 bottom-4 w-px bg-border" />
          {books.map(b => {
            const included = includedIds.has(b.id);
            const isActive = b.id === activeBookId;
            return (
              <div key={b.id} className="relative">
                {/* 连到竖线的横向短线 */}
                <span className="pointer-events-none absolute left-[-12px] top-1/2 h-px w-3 bg-border" />
                <div
                  className={cn(
                    'group/row flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors',
                    isActive ? 'bg-primary/10' : 'hover:bg-muted',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => { onPickBook(b.id); setOpen(false); }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    title={`进入《${b.title}》的画布`}
                  >
                    <Cover book={b} className="h-[26px] w-5" />
                    <span className={cn('truncate text-[12px]', isActive ? 'text-primary font-semibold' : 'text-foreground font-medium')}>
                      {b.title}
                    </span>
                    {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                  </button>
                  {/* 次级：并入 / 收起这本书的概念节点。自定义即时 tooltip（避开原生 title 的延迟） */}
                  <span className="group/inc relative shrink-0">
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); onToggleInclude(b.id, !included); }}
                      className={cn(
                        'flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold transition-colors',
                        included
                          ? 'bg-primary/12 text-primary hover:bg-primary/20'
                          : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
                      )}
                    >
                      {included ? <><Check className="h-3 w-3" />已并入</> : <><Plus className="h-3 w-3" />并入</>}
                    </button>
                    <span className="pointer-events-none absolute right-full top-1/2 z-50 mr-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[10.5px] font-medium text-background opacity-0 transition-opacity duration-75 group-hover/inc:opacity-100">
                      {included ? '从主题画布收起这本书的概念' : '把这本书的概念并入主题画布'}
                    </span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* ③ 切换到其他主题 */}
        <div className="mx-1.5 my-1 h-px bg-border" />
        <div className="px-2.5 pb-1 text-[9.5px] font-bold tracking-wide text-muted-foreground">切换到其他主题</div>
        {otherThemes.length === 0 ? (
          <div className="px-2.5 py-1.5 text-[11px] text-muted-foreground/70">暂无其他主题</div>
        ) : (
          <div className="max-h-[150px] overflow-auto">
            {otherThemes.map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => { onSwitchTheme(t.id); setOpen(false); }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold text-primary transition-colors hover:bg-primary/10"
                title={`切换到主题《${t.name}》的画布`}
              >
                <FolderKanban className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t.name}</span>
                <span className="ml-auto shrink-0 text-[10px] font-normal text-muted-foreground">{t.bookCount} 本</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="relative flex items-center gap-1.5 select-none">
      {!inBook ? (
        // ── 主题态：标题即主题（点开下拉）──
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          className="flex items-center gap-2 rounded-lg px-2.5 py-1 transition-colors hover:bg-muted"
        >
          <FolderKanban className="h-[15px] w-[15px] text-primary" />
          <span className="text-[14px] font-bold text-primary">{topicName}</span>
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-primary">主题画布</span>
          <ChevronDown className="h-3 w-3 text-muted-foreground" />
        </button>
      ) : (
        // ── 书态：分段面包屑（BEV-241）。当前书 = 选中段（白底主色焦点），主题 = 同轨道另一段（点回全景）。
        //    取代原「主题重胶囊 + 裸书名」——修复父级喧宾夺主：现在焦点落在你真正所在的这本书上。──
        <div className="flex items-center rounded-xl bg-muted p-0.5">
          <button
            ref={homeRef}
            type="button"
            onClick={onPickTopic}
            title="回到主题画布（全景）"
            className="flex items-center gap-1.5 rounded-[10px] px-2.5 py-1 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <FolderKanban className="h-[14px] w-[14px]" />
            <span className="max-w-[160px] truncate">{topicName}</span>
          </button>
          <button
            type="button"
            onClick={() => setOpen(o => !o)}
            className="flex items-center gap-1.5 rounded-[10px] bg-background px-3 py-1 shadow-[0_1px_3px_rgba(20,30,55,.14)]"
          >
            <span className="max-w-[220px] truncate text-[13px] font-bold text-primary">《{activeBook?.title ?? '…'}》</span>
            <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          </button>

          {/* 首次进书指引气泡：指向主题段（点它回全景） */}
          {coach && (
            <div className="pointer-events-none absolute left-0 top-full z-50 mt-2 rounded-lg bg-primary px-3 py-2 text-[11.5px] font-semibold text-primary-foreground shadow-[0_12px_36px_rgba(20,30,55,.18)] whitespace-nowrap animate-in fade-in-0 slide-in-from-top-1">
              ↩ 点这里随时回主题画布（全景）
              <span className="absolute -top-1.5 left-6 h-3 w-3 rotate-45 bg-primary" />
            </div>
          )}
        </div>
      )}

      {open && dropdown}
    </div>
  );
}
