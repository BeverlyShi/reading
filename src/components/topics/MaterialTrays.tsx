/**
 * MaterialTrays — 主题首页上层「资料」的两个灰色托盘（照原型 home.js 的 unTray / allTray）。
 *
 * 未归类：计数、「N 份新到」、最近加入的 3 份；全部资料：按格式各一行计数。
 * 书库还没加载完一次时不报数（计数与红点都不出），免得先闪一个 0。
 */

import type { ReactNode } from 'react';
import { ChevronRight, Inbox, Library } from 'lucide-react';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { Book } from '@/types/book';
import { FormatTile } from './topicVisuals';

/** 全部资料托盘里的格式行：顺序固定，transcript 归音视频 */
const FORMAT_ROWS: Array<{ format: Book['format']; label: string }> = [
  { format: 'article', label: '网页文章' },
  { format: 'epub', label: 'EPUB 书籍' },
  { format: 'transcript', label: '音视频' },
  { format: 'pdf', label: 'PDF' },
];

const ROW = 'flex h-[34px] w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 text-left hover:bg-muted';

function Tray({ icon, title, count, extra, subtitle, go, onOpen, children }: {
  icon: ReactNode;
  title: string;
  count: number | null;
  extra?: ReactNode;
  subtitle: string;
  go: ReactNode;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-2xl border border-border/70 bg-muted p-1.5">
      <button type="button" onClick={onOpen} className="group flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-black/[0.035]">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background text-foreground/75 shadow-[0_1px_2px_rgba(0,0,0,.06)]">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm leading-[1.3] font-semibold">
            {title}
            {count !== null && <span className="text-muted-foreground tabular-nums">{count}</span>}
            {extra}
          </span>
          <span className="mt-px block text-xs text-muted-foreground">{subtitle}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground group-hover:text-foreground">{go}</span>
      </button>
      <div className="flex-1 rounded-lg bg-background p-1 shadow-[0_0_0_1px_rgba(0,0,0,.04)]">{children}</div>
    </div>
  );
}

export function MaterialTrays({ books, loaded, unclassified, onOpenMaterials, onOpenBook }: {
  books: Book[];
  loaded: boolean;
  /** 未归类资料；索引或书库还没就绪时是 null */
  unclassified: Book[] | null;
  onOpenMaterials: (filter: 'unclassified' | 'all') => void;
  onOpenBook: (bookId: string) => void;
}) {
  const recent = (unclassified ?? []).slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 3);
  const fresh = (unclassified ?? []).filter(book => book.firstOpenedAt == null).length;

  return (
    <div className="grid grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] gap-4">
      <Tray
        icon={<Inbox className="size-4" />}
        title="未归类"
        count={unclassified ? unclassified.length : null}
        extra={fresh > 0 && (
          <span className="inline-flex items-center gap-[5px] text-[11px] font-normal text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-red-500" />{fresh} 份新到
          </span>
        )}
        subtitle="还没放进任何主题的资料，读完再决定放哪"
        go={<>去整理<ChevronRight className="size-[13px]" /></>}
        onOpen={() => onOpenMaterials('unclassified')}
      >
        {unclassified && (recent.length > 0 ? recent.map(book => (
          <button key={book.id} type="button" title={book.title} onClick={() => onOpenBook(book.id)} className={ROW}>
            <FormatTile format={book.format} />
            {book.firstOpenedAt == null && <span role="img" aria-label="未读" title="未读" className="size-1.5 shrink-0 rounded-full bg-primary" />}
            <span className="min-w-0 flex-1 truncate text-[13px]">{book.title}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{formatMonthDayFromMs(book.createdAt)}</span>
          </button>
        )) : (
          <div className="py-[34px] text-center text-xs text-muted-foreground">都放进主题了</div>
        ))}
      </Tray>

      <Tray
        icon={<Library className="size-4" />}
        title="全部资料"
        count={loaded ? books.length : null}
        subtitle="按加入时间排，删除资料也在这里"
        go={<ChevronRight className="size-[13px]" />}
        onOpen={() => onOpenMaterials('all')}
      >
        {loaded && FORMAT_ROWS.map(({ format, label }) => {
          const count = books.filter(book => book.format === format).length;
          if (!count) return null;
          return (
            <button key={format} type="button" onClick={() => onOpenMaterials('all')} className={ROW}>
              <FormatTile format={format} />
              <span className="min-w-0 flex-1 truncate text-[13px]">{label}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{count} 份</span>
            </button>
          );
        })}
      </Tray>
    </div>
  );
}
