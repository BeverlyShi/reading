/**
 * BookCard — 书库二级（主题内书目网格）的书卡（问题导向知识库 · 批 1a）
 *
 * 竖版封面 + 标题/作者/「格式 · 添加时间」。封面缺席时用标题色块兜底（getPlaceholderColor）。
 * hover 出两个动作：「阅读」进整屏阅读；「看摘要」跳这本书在 wiki 里的来源页——没有来源页
 * （或没设 wiki 根）时是禁用态。⋯ 菜单管「移动到主题…」「复制书籍 ID」与「移除」。
 * 换主题另有一条拖拽路径（与 ⋯ 菜单并存）：封面上按住拖走，手势由调用方的 useCardDrag 接。
 */

import { useState } from 'react';
import { BookOpen, Copy, FileText, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { getPlaceholderColor } from '@/lib/cover';
import { cn } from '@/lib/utils';
import type { Book, Topic } from '@/types/book';

const FORMAT_LABELS: Record<Book['format'], string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  article: '文章',
  transcript: '音视频',
};

/** 添加时间只到「几月几号」——书卡上不需要更精确 */
function shortDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function BookCard({ book, topics, sourceRel, onRead, onOpenSummary, onMoveToTopic, onRemove, onPointerDown, onClickCapture }: {
  book: Book;
  topics: Topic[];
  /** 该书在 wiki 里的来源页 rel；null = 还没有，「看摘要」禁用 */
  sourceRel: string | null;
  onRead: (id: string) => void;
  onOpenSummary: (rel: string) => void;
  onMoveToTopic: (bookId: string, topicId: string | null) => void;
  onRemove: (book: Book) => void;
  /** 拖拽手势入口；单卡片单独用时可以不传 */
  onPointerDown?: (e: React.PointerEvent) => void;
  /** 拖起后吞掉紧随的 click，别把拖动当点击打开阅读 */
  onClickCapture?: (e: React.MouseEvent) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  const pick = (topicId: string | null) => {
    setMenuOpen(false);
    onMoveToTopic(book.id, topicId);
  };

  // 复制书籍 id——写来源页 frontmatter 的 book_id 时要用（Tauri WKWebView 支持
  // navigator.clipboard；兜底走临时 textarea，同 MessageBubble）
  const copyId = async () => {
    setMenuOpen(false);
    try {
      await navigator.clipboard.writeText(book.id);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = book.id;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      } catch {
        toast.error('复制失败，请手动记录书籍 ID');
        return;
      }
    }
    toast.success('已复制书籍 ID');
  };

  return (
    <div className="group flex flex-col gap-2">
      <div
        onPointerDown={onPointerDown}
        onClickCapture={onClickCapture}
        onClick={() => onRead(book.id)}
        className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted cursor-pointer"
      >
        {book.coverData ? (
          <img src={book.coverData} alt={book.title} className="w-full h-full object-cover" />
        ) : (
          <div
            className="w-full h-full flex items-center justify-center"
            style={{ backgroundColor: getPlaceholderColor(book.title) }}
          >
            <span className="text-white text-3xl font-bold select-none">{book.title[0]}</span>
          </div>
        )}

        {/* hover 遮罩：阅读 / 看摘要 */}
        <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2">
          <button
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); onRead(book.id); }}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white text-[13px] font-semibold text-foreground hover:bg-white/90 transition-colors"
          >
            <BookOpen className="h-3.5 w-3.5" />
            阅读
          </button>
          <button
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation();
              if (sourceRel) onOpenSummary(sourceRel);
            }}
            disabled={!sourceRel}
            title={sourceRel ? '打开这本书的来源页' : '这本书还没有来源页'}
            className={cn(
              'inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-semibold transition-colors',
              sourceRel
                ? 'bg-white/20 text-white hover:bg-white/30'
                : 'bg-white/10 text-white/50 cursor-not-allowed',
            )}
          >
            <FileText className="h-3.5 w-3.5" />
            {sourceRel ? '看摘要' : '暂无摘要'}
          </button>
        </div>

        {/* ⋯ 菜单：移动到主题 / 移除 */}
        <div
          onPointerDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
          className={cn(
            'absolute top-1.5 right-1.5 transition-opacity',
            menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger
              title="更多"
              className="w-6 h-6 flex items-center justify-center rounded-md bg-background/85 text-muted-foreground hover:text-foreground transition-colors"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-44 p-1.5">
              <p className="px-2 py-1 text-[11px] text-muted-foreground">移动到主题…</p>
              <div className="max-h-52 overflow-y-auto">
                {topics.map(t => (
                  <button
                    key={t.id}
                    onClick={() => pick(t.id)}
                    disabled={(book.topicId ?? null) === t.id}
                    className={cn(
                      'w-full text-left px-2 py-1.5 rounded-md text-[13px] truncate transition-colors',
                      (book.topicId ?? null) === t.id
                        ? 'text-muted-foreground/50 cursor-default'
                        : 'text-foreground hover:bg-muted',
                    )}
                  >
                    {t.name}
                  </button>
                ))}
                <button
                  onClick={() => pick(null)}
                  disabled={(book.topicId ?? null) === null}
                  className={cn(
                    'w-full text-left px-2 py-1.5 rounded-md text-[13px] truncate transition-colors',
                    (book.topicId ?? null) === null
                      ? 'text-muted-foreground/50 cursor-default'
                      : 'text-foreground hover:bg-muted',
                  )}
                >
                  未整理
                </button>
              </div>
              <div className="my-1 h-px bg-border" />
              <button
                onClick={copyId}
                title="写来源页 frontmatter 的 book_id 时用"
                className="w-full flex items-center gap-1.5 text-left px-2 py-1.5 rounded-md text-[13px] text-foreground hover:bg-muted transition-colors"
              >
                <Copy className="h-3.5 w-3.5 shrink-0" />
                复制书籍 ID
              </button>
              <div className="my-1 h-px bg-border" />
              <button
                onClick={() => { setMenuOpen(false); onRemove(book); }}
                className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-destructive hover:bg-destructive/10 transition-colors"
              >
                移除
              </button>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="flex flex-col gap-0.5 px-0.5">
        <p className="text-[13px] font-semibold leading-snug line-clamp-2" title={book.title}>{book.title}</p>
        <p className="text-xs text-muted-foreground truncate">{book.author || '未知作者'}</p>
        <p className="text-[11px] text-muted-foreground/70">
          {FORMAT_LABELS[book.format]} · {shortDate(book.createdAt)}
        </p>
      </div>
    </div>
  );
}
