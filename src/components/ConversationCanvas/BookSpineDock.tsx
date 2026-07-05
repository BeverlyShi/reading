/**
 * BookSpineDock — 书脊程序坞（画布导航改版 · 步骤 4，替换 TopicSidebar 宽目录栏）
 *
 * 60px 常驻窄坞，每本书 = 一枚竖书脊。给画布让出空间、导航永远在。
 *  - 点书脊 = 打开阅读 + 聚焦该书（父级 onSpineClick 内做「阅读即聚焦」；再点同一本 = 收起，回全景）。
 *  - hover 出提示条（书名 · 进度），认书不靠猜。
 *  - 顶部 home = 回画布全景（收面板、清聚焦）；底部 + = 去内容库导入。
 * 主题切换已迁顶栏 WorkspaceTopBar、大纲已迁画布 OutlineFloat——坞只管「书」，一件事一个含义。
 * 数据用现成 NavBook{title,coverData,progressPercent} + getPlaceholderColor。design-spec：图标坞语义色 / 圆角 md-lg。
 */

import { FolderOpen, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';
import type { NavBook } from './TopicNavigator';

interface BookSpineDockProps {
  /** 坞内书脊（主题镜头=成员书；单书镜头=锚点书一枚） */
  books: NavBook[];
  /** 正在阅读的书 id（书脊高亮）；null = 未在读 */
  activeBookId: string | null;
  /** 当前聚焦的书 id（书脊高亮，通常与 activeBookId 同步——阅读即聚焦） */
  focusBookId: string | null;
  /** 点书脊：打开阅读+聚焦；再点同一本收起（切换逻辑在父级） */
  onSpineClick: (id: string) => void;
  /** home：回画布全景（收面板、清聚焦） */
  onHome: () => void;
  /** + 导入：去内容库导入素材 */
  onImport: () => void;
  /** 坞顶「素材 / 正在读」小标签 */
  lensLabel: string;
}

function progressText(pct: number): string {
  return pct > 0 ? `已读 ${Math.round(pct)}%` : '未开始';
}

/** 单枚书脊：有封面渲封面，无封面用占位色 + 书名首字 */
function Spine({
  book, active, onClick,
}: {
  book: NavBook; active: boolean; onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group relative grid h-[58px] w-11 shrink-0 place-items-center"
    >
      {/* 选中态左侧竖条 */}
      {active && (
        <span className="pointer-events-none absolute left-[-9px] top-1/2 h-7 w-[3px] -translate-y-1/2 rounded-full bg-primary" />
      )}
      <span
        className={cn(
          'relative block h-[52px] w-10 overflow-hidden rounded-md shadow-md transition-transform duration-150 group-hover:translate-x-0.5 group-hover:scale-105',
          active && 'ring-2 ring-primary',
        )}
      >
        {book.coverData ? (
          <img src={book.coverData} alt="" className="h-full w-full object-cover" />
        ) : (
          <span
            className="flex h-full w-full items-center justify-center px-0.5 text-center text-[8px] font-extrabold leading-tight text-white"
            style={{ backgroundColor: getPlaceholderColor(book.title) }}
          >
            {book.title.trim().slice(0, 4)}
          </span>
        )}
        {/* 书脊内侧高光 */}
        <span className="pointer-events-none absolute inset-y-0 left-[3px] w-px bg-white/35" />
      </span>

      {/* hover 提示条：书名 · 进度 */}
      <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 translate-x-[-6px] whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] font-semibold text-background opacity-0 shadow-md transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100">
        {book.title} <span className="font-normal opacity-70">· {progressText(book.progressPercent)}</span>
      </span>
    </button>
  );
}

export function BookSpineDock({
  books, activeBookId, focusBookId, onSpineClick, onHome, onImport, lensLabel,
}: BookSpineDockProps) {
  return (
    <nav className="flex w-[60px] shrink-0 flex-col items-center gap-1.5 overflow-visible border-r border-border bg-muted/40 py-2">
      {/* home = 回画布全景 */}
      <button
        type="button"
        onClick={onHome}
        title="回画布全景（收起面板、清聚焦）"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary transition-colors hover:bg-primary/20"
      >
        <FolderOpen className="h-[18px] w-[18px]" />
      </button>

      <span className="my-1 h-px w-6 shrink-0 bg-border" />
      <span className="shrink-0 text-[9px] font-bold uppercase tracking-wide text-muted-foreground [writing-mode:vertical-rl]">
        {lensLabel}
      </span>

      {books.map(b => (
        <Spine
          key={b.id}
          book={b}
          active={b.id === activeBookId || b.id === focusBookId}
          onClick={() => onSpineClick(b.id)}
        />
      ))}

      {/* + 导入 */}
      <button
        type="button"
        onClick={onImport}
        title="去内容库导入素材"
        className="group relative mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Plus className="h-[18px] w-[18px]" />
        <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 translate-x-[-6px] whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] font-semibold text-background opacity-0 shadow-md transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100">
          去内容库导入素材
        </span>
      </button>

      <div className="min-h-2 flex-1" />
    </nav>
  );
}
