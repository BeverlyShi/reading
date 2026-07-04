import { useRef, useCallback, useState } from "react";
import { Book, Topic } from "@/types/book";
import { useBookStore } from "@/stores/bookStore";
import { cn } from "@/lib/utils";
import { getPlaceholderColor, getReadingStatus, formatLastRead } from "@/lib/cover";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { BookOpen, FileText, Globe, Video, MoreHorizontal, Trash2, RefreshCw, FolderInput, ChevronLeft, Check, Plus, Pin, HelpCircle } from "lucide-react";

const STATUS_CONFIG = {
  unread:  { label: '未读',   dotClass: 'bg-muted-foreground/30', textClass: 'text-muted-foreground/60' },
  reading: { label: '阅读中', dotClass: 'bg-amber-500',           textClass: 'text-amber-600 dark:text-amber-400' },
  done:    { label: '已完成', dotClass: 'bg-emerald-500',         textClass: 'text-emerald-600 dark:text-emerald-400' },
} as const;

const FORMAT_CONFIG = {
  epub:    { label: 'EPUB',   icon: BookOpen,  iconClass: 'text-slate-500' },
  pdf:     { label: 'PDF',    icon: FileText,  iconClass: 'text-orange-500' },
  article: { label: '文章',   icon: Globe,     iconClass: 'text-violet-500' },
  transcript: { label: '视频', icon: Video,    iconClass: 'text-teal-500' },
} as const;

const ACTION_LABEL = { unread: '打开', reading: '继续', done: '回顾' } as const;

function Thumb({ book }: { book: Book }) {
  if (book.format === 'epub') {
    return book.coverData ? (
      <img src={book.coverData} alt={book.title} className="w-full h-full object-cover" />
    ) : (
      <div
        className="w-full h-full flex items-center justify-center"
        style={{ backgroundColor: getPlaceholderColor(book.title) }}
      >
        <span className="text-white text-xl font-bold select-none">{book.title?.[0] ?? '·'}</span>
      </div>
    );
  }
  if (book.format === 'pdf') {
    return (
      <div className="w-full h-full flex items-center justify-center bg-orange-500/15">
        <FileText className="h-6 w-6 text-orange-400" />
      </div>
    );
  }
  if (book.format === 'transcript') {
    return (
      <div className="w-full h-full flex items-center justify-center bg-teal-500/15">
        <Video className="h-6 w-6 text-teal-400" />
      </div>
    );
  }
  return (
    <div className="w-full h-full flex items-center justify-center bg-violet-500/15">
      <Globe className="h-6 w-6 text-violet-400" />
    </div>
  );
}

function getDescription(book: Book): string {
  const parts: string[] = [];
  if (book.aiSummary) {
    const sentence = book.aiSummary.split(/[。！？.!?]/)[0];
    parts.push(sentence.length > 56 ? sentence.slice(0, 56) + '\u2026' : sentence);
  } else if (book.tags?.length) {
    parts.push(book.tags.slice(0, 3).join(' · '));
  } else {
    const t = formatLastRead(book.progress?.lastReadAt);
    if (t) parts.push(t);
    else parts.push(`${book.author || ''}`.trim() || '刚导入');
  }
  return parts.join(' · ');
}

interface ContentCardProps {
  book: Book;
  onOpen: (id: string) => void;
  onRemove?: (id: string) => void;
  onReanalyze?: (id: string) => void;
  /** 主题组织（BEV-159）：传入后「⋯」菜单出现「移动到主题…」二级列表 */
  topics?: Topic[];
  onMoveToTopic?: (bookId: string, topicId: string | null) => void;
  /** 「＋ 新建主题并移入」入口（弹窗由父级承载） */
  onNewTopicAndMove?: (bookId: string) => void;
  /** 主题视图下，手动归类的书显 📌（topic_source='user' 且有主题） */
  showPin?: boolean;
  /** 紧凑变体（BEV-159 主题视图 · 方案C）：小封面 + 描边卡 + 多列铺满，省略描述行与悬停按钮 */
  compact?: boolean;
  /** BEV-189：导入后等待 AI 分类中——整卡极光呼吸（C-2，暂存区内展示） */
  classifying?: boolean;
  /** BEV-189：刚移入分组——slot-in 展开淡入 */
  arriving?: boolean;
  /** BEV-216：transcript 正在抽音频/转写——显进度（label + 百分比）。
   * 不传时组件内部用细粒度 selector 订阅（避免全量 transcribeProgress 对象重渲染）。
   */
  transcribing?: { percent: number; label: string };
  /** BEV-216：transcript 转写失败——显错误 + 重试 */
  transcribeError?: { message: string; onRetry: () => void };
}

export function ContentCard({ book, onOpen, onRemove, onReanalyze, topics, onMoveToTopic, onNewTopicAndMove, showPin, compact, classifying, arriving, transcribeError }: ContentCardProps) {
  // 细粒度订阅：仅在这个 book 的转写进度变化时重渲染（避免全量对象变化时全列表重渲染）
  const transcribeProgressForThisBook = useBookStore(s => s.transcribeProgress[book.id]);
  const transcribing = transcribeProgressForThisBook;
  const status = getReadingStatus(book);
  // 状态徽章优先级：转写失败 > 解析中 > 待解析（未转写）> 常规阅读状态
  const statusCfg = transcribeError
    ? { label: '转写失败', dotClass: 'bg-red-500', textClass: 'text-red-600 dark:text-red-400' }
    : transcribing
    ? { label: '解析中', dotClass: 'bg-teal-500', textClass: 'text-teal-600 dark:text-teal-400' }
    : book.format === 'transcript' && !book.transcriptReady
    ? { label: '待解析', dotClass: 'bg-amber-500', textClass: 'text-amber-600 dark:text-amber-400' }
    : STATUS_CONFIG[status];
  // book.format 是从数据库行强转来的，遇到枚举外的值（旧导入/异常数据）必须兜底——
  // 否则 fmtCfg.icon 抛错，而书卡没有错误边界，一张坏卡会把整页 React 树带崩成白屏。
  const fmtCfg = FORMAT_CONFIG[book.format] ?? { label: (book.format || '文件').toUpperCase(), icon: FileText, iconClass: 'text-slate-400' };
  const FmtIcon = fmtCfg.icon;
  const desc = getDescription(book);
  const pct = book.progress?.progressPercent ?? 0;
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // 「⋯」菜单二级页：main = 常规动作；move = 移动到主题列表
  const [menuView, setMenuView] = useState<'main' | 'move'>('main');
  const pinned = !!showPin && book.topicSource === 'user' && book.topicId != null;
  const canMove = !!onMoveToTopic;

  const handleMenuOpenChange = useCallback((open: boolean) => {
    setMenuOpen(open);
    if (!open) setMenuView('main');
  }, []);

  const handleTouchStart = useCallback(() => {
    longPressRef.current = setTimeout(() => {
      setMenuOpen(true);
    }, 500);
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }, []);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className={cn(
          "group flex items-center cursor-pointer transition-colors [content-visibility:auto]",
          compact
            ? "rounded-[10px] p-2.5 gap-3 border border-border bg-card hover:shadow-sm hover:border-[color:rgba(24,24,30,0.14)] [contain-intrinsic-size:auto_64px]"
            : "rounded-xl p-4 gap-3.5 hover:bg-muted/40 min-h-[88px] [contain-intrinsic-size:auto_128px]",
          classifying && "classifying-aurora border border-[#5e5ce6]/35 rounded-xl",
          arriving && "book-arrive",
        )}
        onClick={() => onOpen(book.id)}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchMove={handleTouchEnd}
      >
          <div className={cn(
            "overflow-hidden flex-shrink-0",
            compact ? "w-11 h-11 rounded-[9px]" : "w-16 h-16 rounded-xl",
          )}>
            <Thumb book={book} />
          </div>

          <div className="flex-1 min-w-0">
            <div className={cn("flex items-center gap-2", compact ? "mb-0.5" : "mb-1.5")}>
              {/* 紧凑卡省略格式文字徽章——封面图标已表达格式 */}
              {!compact && (
                <span className={cn("flex items-center gap-1 text-[10px] font-medium", fmtCfg.iconClass)}>
                  <FmtIcon className="h-3 w-3" />
                  {fmtCfg.label}
                </span>
              )}
              <span className="flex items-center gap-1">
                <span className={cn('w-1.5 h-1.5 rounded-full flex-shrink-0', statusCfg.dotClass)} />
                <span className={cn('text-[10px] font-medium', statusCfg.textClass)}>{statusCfg.label}</span>
              </span>
              {pinned && (
                <span
                  title="手动归类 · AI 不会挪动"
                  className="flex items-center gap-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-400"
                >
                  <Pin className="h-3 w-3" />
                  已钉住
                </span>
              )}
              {/* BEV-189：未归类且 AI 不会再处理——问号可点击，直接呼出「移动到主题」菜单 */}
              {!classifying && book.topicId == null && canMove && (
                <button
                  title="未归类 · 点击指定主题"
                  className="flex items-center text-muted-foreground/60 hover:text-foreground transition-colors"
                  onClick={e => { e.stopPropagation(); setMenuView('move'); setMenuOpen(true); }}
                >
                  <HelpCircle className="h-3 w-3" />
                </button>
              )}
            </div>
            <p className={cn("font-bold leading-tight truncate", compact ? "text-[12.5px]" : "text-[15px]")}>{book.title}</p>
            {transcribeError ? (
              // BEV-216：转写失败——错误文案 + 重试（不卡死在「解析中」）
              <div className="mt-1 flex items-center gap-2">
                <p className="flex-1 text-[12px] text-red-600 dark:text-red-400 truncate" title={transcribeError.message}>
                  {transcribeError.message}
                </p>
                <button
                  onClick={e => { e.stopPropagation(); transcribeError.onRetry(); }}
                  className="shrink-0 rounded-md bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-red-600 transition-colors hover:bg-red-500/20 dark:text-red-400"
                >
                  重试
                </button>
              </div>
            ) : transcribing ? (
              // BEV-216：解析中——真实进度（teal 条 + 百分比 + 成本副文案）
              <div className="mt-1.5">
                <div className="flex items-center gap-2">
                  <div className="h-[3px] flex-1 max-w-[200px] overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-teal-500 transition-all duration-300"
                      style={{ width: `${Math.max(4, transcribing.percent)}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-medium tabular-nums text-teal-600 dark:text-teal-400">
                    {transcribing.percent}%
                  </span>
                </div>
                <p className="mt-1 truncate text-[11.5px] text-muted-foreground">
                  {transcribing.label} · 按时长计费（每月前 10h 免费）
                </p>
              </div>
            ) : (!compact && desc && (
              <p className="text-[13px] text-muted-foreground mt-1 truncate">{desc}</p>
            ))}
            {!transcribing && !transcribeError && pct > 0 && pct < 100 && (
              compact ? (
                <div className="h-[3px] w-full rounded-full bg-muted overflow-hidden mt-1.5">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500" style={{ width: `${pct}%` }} />
                </div>
              ) : (
                <div className="flex items-center gap-2 mt-2">
                  <div className="h-1 flex-1 max-w-[180px] rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-bold tabular-nums text-muted-foreground">{pct}%</span>
                </div>
              )
            )}
          </div>

          {/* Desktop hover action button — 紧凑卡省略，点卡片即打开 */}
          {!compact && (
            <button
              className="flex-shrink-0 text-[12px] font-bold bg-muted text-muted-foreground rounded-lg px-3 py-2 opacity-0 group-hover:opacity-100 hover:bg-primary hover:text-primary-foreground transition-all"
              onClick={e => { e.stopPropagation(); onOpen(book.id); }}
            >
              {ACTION_LABEL[status]}
            </button>
          )}

          {/* Three-dot menu */}
          <Popover open={menuOpen} onOpenChange={handleMenuOpenChange}>
            <PopoverTrigger
              className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-lg opacity-0 group-hover:opacity-100 hover:bg-muted transition-all"
              onClick={e => e.stopPropagation()}
            >
              <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={4}
              className="w-48 p-1.5"
              onClick={e => e.stopPropagation()}
            >
              {menuView === 'main' ? (
                <>
                  <button
                    onClick={() => { handleMenuOpenChange(false); onOpen(book.id); }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    {ACTION_LABEL[status]}
                  </button>
                  {canMove && (
                    <button
                      onClick={() => setMenuView('move')}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
                    >
                      <FolderInput className="h-3.5 w-3.5" />
                      移动到主题…
                    </button>
                  )}
                  {onReanalyze && (
                    <button
                      onClick={() => { handleMenuOpenChange(false); onReanalyze(book.id); }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      重新分析
                    </button>
                  )}
                  {onRemove && (
                    <button
                      onClick={() => { handleMenuOpenChange(false); onRemove?.(book.id); }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium text-destructive hover:bg-destructive/10 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      移除
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    onClick={() => setMenuView('main')}
                    className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[11px] font-medium text-muted-foreground hover:bg-muted transition-colors"
                  >
                    <ChevronLeft className="h-3 w-3" />
                    移动到主题
                  </button>
                  <div className="max-h-56 overflow-y-auto">
                    {(topics ?? []).map(t => (
                      <button
                        key={t.id}
                        onClick={() => { handleMenuOpenChange(false); onMoveToTopic?.(book.id, t.id); }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
                      >
                        <span
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ backgroundColor: getPlaceholderColor(t.name) }}
                        />
                        <span className="flex-1 text-left truncate">{t.name}</span>
                        {book.topicId === t.id && <Check className="h-3.5 w-3.5 text-primary flex-shrink-0" />}
                      </button>
                    ))}
                    <button
                      onClick={() => { handleMenuOpenChange(false); onMoveToTopic?.(book.id, null); }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium text-muted-foreground hover:bg-muted transition-colors"
                    >
                      <span className="w-2 h-2 rounded-full border border-muted-foreground/40 flex-shrink-0" />
                      <span className="flex-1 text-left">未归类</span>
                      {book.topicId == null && <Check className="h-3.5 w-3.5 text-primary flex-shrink-0" />}
                    </button>
                  </div>
                  {onNewTopicAndMove && (
                    <>
                      <div className="h-px bg-border my-1" />
                      <button
                        onClick={() => { handleMenuOpenChange(false); onNewTopicAndMove(book.id); }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        新建主题并移入
                      </button>
                    </>
                  )}
                </>
              )}
            </PopoverContent>
          </Popover>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-44">
        <ContextMenuItem onClick={() => onOpen(book.id)}>
          <BookOpen className="mr-2 h-3.5 w-3.5" />
          {ACTION_LABEL[status]}
        </ContextMenuItem>
        {onReanalyze && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => onReanalyze(book.id)}>
              重新分析主题和摘要
            </ContextMenuItem>
          </>
        )}
        {onRemove && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => onRemove(book.id)}
            >
              从内容库移除
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
