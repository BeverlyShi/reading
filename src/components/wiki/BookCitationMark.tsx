/**
 * BookCitationMark — 摘录条目段尾的原文角标（阅读器摘录 · 批 4）
 *
 * 磁盘上就是一条不带别名的书链接（`[[book:<id>?pos=<位置>]]`）。与出处角标同一副长相
 * （同尺寸、同底色、同圆角），只是画一个小图标而不是序号：它指的是原书里的某个位置，
 * 不参与页面引用的序号计数，点了就回阅读器跳到划这条时的地方。
 *
 * 编辑态（wikiEditorExtensions 的 NodeView）与阅读态（WikiMarkdown）共用这一份。
 */

import { BookOpen } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCitationPopover } from './useCitationPopover';

/** 角标的提示语：有位置才说得出「跳到原文位置」；知道是哪本书就先报书名 */
export function bookCitationTitle(position?: string | null, available = true, bookTitle?: string | null): string {
  if (!available) return i18n.t('editor:bookCitation.unavailable');
  const name = bookTitle?.trim() || i18n.t('editor:bookCitation.source');
  return position ? i18n.t('editor:bookCitation.titleWithPosition', { name }) : name;
}

/**
 * 带显示名的原文链接（`[[book:<id>|名字]]`）跟在名字后面的小书本：和角标同一个图标，
 * 一眼看出点进去是原文、不是 wiki 页面。不带显示名的原文链接仍是 BookCitationMark 角标。
 */
export function BookLinkIcon() {
  return <BookOpen aria-hidden className="ml-0.5 inline size-3 align-[-1px]" />;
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
  const { t } = useTranslation('editor');
  const label = bookCitationTitle(position, !!onOpen, bookTitle);
  const { open, setOpen, close, triggerRef } = useCitationPopover();
  const go = onOpen ? (event: React.MouseEvent) => { event.preventDefault(); close(); onOpen(); } : undefined;
  // 悬停浮层与订阅条目角标同一副样子（信息速递 · 批 2）：白底细边框、无阴影；第一行出处类型，第二行书名，第三行点了做什么
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        nativeButton={false}
        openOnHover
        delay={300}
        ref={triggerRef}
        render={<sup />}
        contentEditable={false}
        aria-label={label}
        onMouseDown={onMouseDown}
        onClick={go}
        className={cn(
          'mx-px align-super rounded-sm px-1',
          onOpen
            ? 'bg-link/10 text-link cursor-pointer hover:outline-2 hover:outline hover:outline-link/25 hover:outline-offset-1'
            : 'bg-muted text-fg-4',
          className,
        )}
      >
        <BookOpen className="inline size-2.5 align-baseline" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        // 锚点（角标）所在的标签被藏起来时，定位层整块不显示，免得飘到窗口左上角
        positionerClassName="data-[anchor-hidden]:hidden"
        className={cn(
          'w-[320px] rounded-lg border border-border bg-background p-2.5 shadow-none backdrop-blur-none',
          onOpen && 'cursor-pointer hover:bg-hover',
        )}
        // 浮层整块可点：和点角标一样跳原文
        onClick={go}
        onMouseDown={(event: React.MouseEvent) => event.preventDefault()}
      >
        <div className="text-meta text-muted-foreground">{position ? t('bookCitation.sourceExcerptPosition') : t('bookCitation.source')}</div>
        <div className="mt-1 text-xs font-semibold leading-tight text-foreground line-clamp-2">{bookTitle?.trim() || t('bookCitation.book')}</div>
        <div className="mt-1 text-meta text-muted-foreground">
          {!onOpen ? t('bookCitation.unavailable') : position ? t('bookCitation.clickToPosition') : t('bookCitation.clickToOpen')}
        </div>
      </PopoverContent>
    </Popover>
  );
}
