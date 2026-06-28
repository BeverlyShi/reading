/**
 * TopicSidebar — 左栏「主题目录树」（BEV-270）
 *
 * 接替顶栏面包屑（TopicNavigator）：把「主题 ⊃ 书籍 + 切换其他主题」的目录树常驻到左栏。
 *  - 主题态（mode='topic'）：顶部当前主题（单击 = 回主题画布/全景）｜书以缩进导轨挂在其下。
 *    书行交互（BEV-270 二期）：单击 = 阅读（左栏原地切到嵌入 Reader，由父级承载）；
 *    双击 = 钻进该书的单书镜头（画布范围切到这本）；hover 出 🎯 = 在画布聚焦高亮（不开阅读）。
 *  - 单书态（mode='book'）：只渲染锚点书一行（退化）。
 *  - 头部「« 收起」整条侧边栏（父级把左栏宽度收 0，顶栏留重开入口）。
 *
 * 单击/双击落在同一行：单击动作延迟 ~220ms 等双击判定，双击命中则取消单击。
 * 阅读内容不在此渲染——父级在 readerVisible 时用嵌入 Reader 替换本组件，二者共用同一左栏宽度。
 */

import { useRef } from 'react';
import { FolderOpen, Folder, Crosshair, PanelLeftClose, ListTree } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';
import type { NavBook, OtherTheme } from './TopicNavigator';

interface TopicSidebarProps {
  /** 'topic' = 主题镜头（多书全景）；'book' = 单书镜头退化 */
  mode: 'topic' | 'book';
  topicName: string;
  books: NavBook[];
  otherThemes: OtherTheme[];
  /** 当前在画布上聚焦高亮的书；null = 未聚焦 */
  focusBookId: string | null;
  /** 当前画布钻进的书（canvasScope=book）；null = 主题全景 */
  drilledBookId: string | null;
  /** 单击书 = 打开阅读（父级把左栏切到嵌入 Reader） */
  onReadBook: (id: string) => void;
  /** 双击书 = 钻进该书的单书镜头（画布范围切到这本） */
  onDrillBook: (id: string) => void;
  /** 🎯 聚焦某书（画布高亮、不开阅读面板）；再点取消 */
  onFocusBook: (id: string) => void;
  /** 单击主题 = 回主题画布（全景、清聚焦/退出钻取） */
  onPickTopic: () => void;
  /** 横跳到其他主题 */
  onSwitchTheme: (projectId: string) => void;
  /** 收起整条侧边栏 */
  onCollapse: () => void;
  /** 打开「写作大纲」子页面（BEV-268）：主题行右侧大纲 icon。undefined = 不显示（如单书镜头） */
  onOpenOutline?: () => void;
}

function Cover({ book }: { book: NavBook }) {
  return book.coverData ? (
    <img src={book.coverData} alt="" className="h-[26px] w-5 shrink-0 rounded-[3px] object-cover shadow-[0_1px_2px_rgba(20,30,55,.2)]" />
  ) : (
    <span
      className="relative h-[26px] w-5 shrink-0 rounded-[3px] shadow-[0_1px_2px_rgba(20,30,55,.2)]"
      style={{ backgroundColor: getPlaceholderColor(book.title) }}
    >
      <span className="pointer-events-none absolute inset-y-0.5 left-[2.5px] w-px rounded bg-white/40" />
    </span>
  );
}

/** 单本书行：单击=阅读、双击=钻进单书镜头、hover 出 🎯 聚焦 */
function BookRow({
  book, focused, selected, onRead, onDrill, onFocus,
}: {
  book: NavBook; focused: boolean; selected: boolean;
  onRead: () => void; onDrill: () => void; onFocus: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleClick = () => {
    if (timer.current) return;                 // 第二次点击交给 dblclick 处理
    timer.current = setTimeout(() => { timer.current = null; onRead(); }, 220);
  };
  const handleDouble = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    onDrill();
  };
  return (
    <div
      onClick={handleClick}
      onDoubleClick={handleDouble}
      title={`单击阅读《${book.title}》 · 双击进入单书画布`}
      className={cn(
        'group relative flex cursor-pointer select-none items-center gap-2.5 rounded-lg py-1.5 pl-2.5 pr-1.5 transition-colors',
        selected ? 'bg-primary/10' : 'hover:bg-muted',
      )}
    >
      <Cover book={book} />
      <span className={cn('flex-1 truncate text-[12.5px]', selected ? 'font-semibold text-primary' : 'font-medium text-foreground')}>
        {book.title}
      </span>
      {/* 🎯 聚焦：默认隐藏，hover/已聚焦时显形（点它=画布高亮、不开阅读） */}
      <button
        type="button"
        onClick={e => { e.stopPropagation(); onFocus(); }}
        title="在画布聚焦（高亮、不开阅读）"
        className={cn(
          'grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] transition-all',
          focused
            ? 'bg-primary text-primary-foreground opacity-100'
            : 'text-muted-foreground opacity-0 hover:bg-background hover:text-primary group-hover:opacity-100',
        )}
      >
        <Crosshair className="h-[15px] w-[15px]" />
      </button>
    </div>
  );
}

function CollapseButton({ onCollapse }: { onCollapse: () => void }) {
  return (
    <button
      type="button"
      onClick={onCollapse}
      title="收起侧边栏"
      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <PanelLeftClose className="h-[17px] w-[17px]" />
    </button>
  );
}

export function TopicSidebar({
  mode, topicName, books, otherThemes,
  focusBookId, drilledBookId,
  onReadBook, onDrillBook, onFocusBook, onPickTopic, onSwitchTheme, onCollapse, onOpenOutline,
}: TopicSidebarProps) {
  // 单书镜头：只渲染锚点书，高亮 + 聚焦键点亮（BEV-270 退化）
  if (mode === 'book') {
    return (
      <div className="h-full overflow-auto p-2">
        <div className="flex items-center justify-between pb-1.5 pl-2.5 pr-1 pt-1">
          <span className="text-[10.5px] font-bold tracking-wide text-muted-foreground">正在阅读</span>
          <CollapseButton onCollapse={onCollapse} />
        </div>
        {books.map(b => (
          <BookRow
            key={b.id}
            book={b}
            focused={focusBookId === b.id}
            selected={focusBookId === b.id || drilledBookId === b.id}
            onRead={() => onReadBook(b.id)}
            onDrill={() => onDrillBook(b.id)}
            onFocus={() => onFocusBook(b.id)}
          />
        ))}
      </div>
    );
  }

  const inPanorama = focusBookId === null && drilledBookId === null;
  return (
    <div className="h-full overflow-auto p-2">
      {/* 当前主题 = 主题画布入口（打开的文件夹），单击回全景；右侧「«收起」 */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onPickTopic}
          title="回主题画布"
          className={cn(
            'relative flex flex-1 items-center gap-2 rounded-lg py-2 pl-3 pr-2.5 text-left transition-colors',
            'before:absolute before:left-0.5 before:top-2 before:bottom-2 before:w-[3px] before:rounded',
            inPanorama ? 'bg-primary/10 before:bg-primary' : 'hover:bg-muted before:bg-transparent',
          )}
        >
          <FolderOpen className={cn('h-[18px] w-[18px] shrink-0', inPanorama ? 'text-primary' : 'text-muted-foreground')} />
          <span className="flex-1 truncate text-[13.5px] font-bold text-foreground">{topicName}</span>
          <span className="shrink-0 text-[11.5px] font-semibold text-muted-foreground">{books.length} 本</span>
        </button>
        {onOpenOutline && (
          <button
            type="button"
            onClick={onOpenOutline}
            title="打开写作大纲"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
          >
            <ListTree className="h-[17px] w-[17px]" />
          </button>
        )}
        <CollapseButton onCollapse={onCollapse} />
      </div>

      {/* 书：连续缩进导轨 = 属于当前主题 */}
      <div className="relative ml-4 mt-1 pl-3.5">
        <span className="pointer-events-none absolute left-0 top-0.5 bottom-2 w-px rounded bg-border" />
        {books.map(b => (
          <BookRow
            key={b.id}
            book={b}
            focused={focusBookId === b.id}
            selected={focusBookId === b.id || drilledBookId === b.id}
            onRead={() => onReadBook(b.id)}
            onDrill={() => onDrillBook(b.id)}
            onFocus={() => onFocusBook(b.id)}
          />
        ))}
        {books.length === 0 && (
          <div className="py-2 text-[11.5px] text-muted-foreground/70">这个主题还没有书</div>
        )}
      </div>

      {/* 切换到其他主题（合起的文件夹，整体压暗） */}
      {otherThemes.length > 0 && (
        <div className="mt-2.5 border-t border-border pt-2">
          <div className="px-2.5 pb-1.5 text-[10.5px] font-bold tracking-wide text-muted-foreground">切换到其他主题</div>
          {otherThemes.map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => onSwitchTheme(t.id)}
              title={`切换到主题《${t.name}》的画布`}
              className="flex w-full items-center gap-2 rounded-lg py-2 pl-3 pr-2.5 text-left transition-colors hover:bg-muted"
            >
              <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate text-[12.5px] font-medium text-muted-foreground">{t.name}</span>
              <span className="shrink-0 text-[11px] font-semibold text-muted-foreground">{t.bookCount} 本</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
