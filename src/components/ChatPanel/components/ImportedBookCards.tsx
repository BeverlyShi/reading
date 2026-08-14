import { ChevronRight, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { ImportedBookCard } from '@/services/agentV2/protocol';

/** 封面色块的渐变与角标缩写：与书架/原型的类型着色同一套 */
const COVER = {
  pdf: { tag: 'PDF', className: 'from-[#d9905a] to-[#b0642f]' },
  epub: { tag: 'EPUB', className: 'from-[#7d8fbd] to-[#54648f]' },
  article: { tag: '网页', className: 'from-[#9186ee] to-[#6455cf]' },
  transcript: { tag: '音视频', className: 'from-[#43b3aa] to-[#22807a]' },
} as const;

function coverOf(format: string) {
  return COVER[format as keyof typeof COVER] ?? COVER.article;
}

/** 卡片副行：说清这本书此刻在做什么（建索引 / 转写 / 早就在架上） */
function subtitleOf(book: ImportedBookCard): { text: string; spinning: boolean } | null {
  if (book.status === 'transcribing') return { text: '正在转写中，完成后自动归类', spinning: true };
  if (book.status === 'imported') return { text: '正在建立索引中', spinning: true };
  if (book.importedAgo) return { text: book.importedAgo, spinning: false };
  return null;
}

/**
 * 对话内导入结果的书卡片（决策 5/15）：点一下直接打开该书的阅读器与画布。
 *
 * 导航能力由 App.tsx 注册进 agentShellStore（同 registerCitationJump 的连线方式）——
 * 助手浮层挂在导航栈外面，拿不到 nav，只能靠回调注入。没人注册时卡片降级为不可点。
 */
export function ImportedBookCards({ books }: { books: ImportedBookCard[] }) {
  const openBook = useAgentShellStore(s => s.bookOpen);
  if (books.length === 0) return null;
  // 多本时用紧凑模式（原型 compact）：一次导三本还给每张卡满高，回答就被卡片淹没了
  const compact = books.length > 1;

  return (
    // w-full 不可省：宿主气泡是 items-start 的列 flex，不给定宽这一块就按 shrink-to-fit 算，
    // WebView 会拿「标题不折行时的固有宽度」把卡片撑出面板（同一坑答案正文那层也是靠 w-full 躲开的）
    <div className="mt-2 flex w-full min-w-0 flex-col gap-1.5">
      {books.map(book => {
        const cover = coverOf(book.format);
        const sub = subtitleOf(book);
        return (
          <button
            key={book.bookId}
            type="button"
            disabled={!openBook}
            onClick={() => openBook?.(book.bookId)}
            title={openBook ? `打开《${book.title}》` : undefined}
            className={cn(
              'group/card flex w-full min-w-0 max-w-full items-center gap-2.5 overflow-hidden',
              'rounded-xl border border-border bg-card p-2.5 text-left',
              'shadow-sm transition-all duration-150',
              openBook
                ? 'hover:-translate-y-0.5 hover:border-[var(--canvas-accent)]/40 hover:shadow-md active:translate-y-0'
                : 'cursor-default',
              compact && 'p-2',
            )}
          >
            <span
              className={cn(
                'flex shrink-0 items-center justify-center rounded-md bg-gradient-to-br text-[10px] font-bold text-white',
                'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]',
                cover.className,
                compact ? 'h-[42px] w-8' : 'h-[54px] w-10',
              )}
            >
              {cover.tag}
            </span>
            {/* min-w-0 + overflow-hidden：flex 子项默认 min-width:auto，会按内容固有宽度顶开父级，
                下面每一层都得显式解除，截断才落得到最里面那行标题上 */}
            <span className="flex min-w-0 flex-1 flex-col gap-1 overflow-hidden">
              <span
                title={book.title}
                className="block w-full truncate text-[13px] font-semibold leading-tight text-foreground"
              >
                {book.title}
              </span>
              <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                {book.topicName && (
                  // inline-block 而不是 inline-flex：text-overflow 只作用于块容器，
                  // flex 容器里的文字会被裹进匿名子项，省略号根本不出来
                  <span
                    title={book.topicName}
                    className="inline-block h-[18px] max-w-[150px] truncate rounded-full px-1.5
                               text-[10px] font-medium leading-[18px] text-[var(--canvas-accent)]
                               bg-[var(--canvas-accent)]/12"
                  >
                    {book.topicName}{book.topicIsNew ? ' · 新建' : ''}
                  </span>
                )}
                {sub && (
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-[11px] text-muted-foreground">
                    {sub.spinning && <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin text-[var(--canvas-accent)]" />}
                    <span className="min-w-0 truncate">{sub.text}</span>
                  </span>
                )}
              </span>
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-all
                                     group-hover/card:translate-x-0.5 group-hover/card:text-[var(--canvas-accent)]" />
          </button>
        );
      })}
    </div>
  );
}
