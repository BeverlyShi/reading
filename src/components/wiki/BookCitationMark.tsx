/**
 * BookCitationMark — 摘录条目段尾的原文角标（阅读器摘录 · 批 4）
 *
 * 磁盘上就是一条不带别名的书链接（`[[book:<id>?pos=<位置>]]`）。与出处角标同一副长相
 * （同尺寸、同底色、同圆角），只是画一个小图标而不是序号：它指的是原书里的某个位置，
 * 不参与页面引用的序号计数，点了就回阅读器跳到划这条时的地方。
 *
 * 编辑态（wikiEditorExtensions 的 NodeView）与阅读态（WikiMarkdown）共用这一份。
 */

import { BookOpen } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 角标的提示语：有位置才说得出「跳到原文位置」；知道是哪本书就先报书名 */
export function bookCitationTitle(position?: string | null, available = true, bookTitle?: string | null): string {
  if (!available) return '原书当前不可用';
  const name = bookTitle?.trim() || '原文';
  return position ? `${name} · 跳到原文位置` : name;
}

export function BookCitationMark({ position, bookTitle, onOpen, onMouseDown, className }: {
  position?: string | null;
  /** 知道是哪本书就写进提示语（编辑器从上下文的 books 里认）；不知道就只说「原文」 */
  bookTitle?: string | null;
  /** 不给 = 原书当前不可用，角标画成灰的、不可点 */
  onOpen?: () => void;
  onMouseDown?: (event: React.MouseEvent) => void;
  className?: string;
}) {
  return (
    <sup
      contentEditable={false}
      title={bookCitationTitle(position, !!onOpen, bookTitle)}
      onMouseDown={onMouseDown}
      onClick={onOpen ? event => { event.preventDefault(); onOpen(); } : undefined}
      className={cn(
        'mx-px align-super rounded-sm px-1',
        onOpen
          ? 'bg-primary/10 text-primary cursor-pointer hover:outline-2 hover:outline hover:outline-primary/25 hover:outline-offset-1'
          : 'bg-muted text-muted-foreground/60',
        className,
      )}
    >
      <BookOpen className="inline size-[10px] align-baseline" />
    </sup>
  );
}
