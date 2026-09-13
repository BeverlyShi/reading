import { useId, useState, type ReactNode, type RefObject } from 'react';
import { List } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { DOC, DOC_CARD } from './DocCard';
import { TopicDocumentOutline } from './TopicDocumentOutline';

/**
 * 目录与正文同处布局流；开关只改变列宽，保留编辑器实例。
 *
 * 给了 outlineOpen 就是主题工作区：目录开关在工作区头部（受控），正文是文档卡片（.doc-card，最大宽 760），
 * 目录打开时并排在卡片右边。没给则保留自带「目录」按钮的老版面（窄屏堆叠布局用）。
 */
export function TopicDocumentLayout({ header, scrollRef, compact, outlineOpen, children }: {
  header: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  compact?: boolean;
  outlineOpen?: boolean;
  children: ReactNode;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const outlineId = useId();
  const controlled = outlineOpen !== undefined;
  const open = controlled ? outlineOpen : ownOpen;

  if (controlled) {
    return (
      <div className={cn(DOC, open && 'max-w-[1000px]')}>
        <div className={cn('grid items-start', open ? 'grid-cols-[minmax(0,1fr)_clamp(140px,22%,220px)] gap-4 xl:gap-8' : 'grid-cols-[minmax(0,1fr)]')}>
          <div data-doc-card="" className={DOC_CARD}>
            {header}
            <div
              ref={setBody}
              className="[&_[data-slot=wiki-editor]]:h-auto [&_[data-slot=wiki-editor]]:overflow-visible [&_[data-slot=wiki-editor]]:p-0"
            >
              {children}
            </div>
          </div>
          {open && (
            <aside id={outlineId} className="sticky top-0 min-w-0">
              <TopicDocumentOutline body={body} scrollRef={scrollRef} />
            </aside>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={cn('mx-auto w-full', compact ? 'pt-3' : 'pt-5 xl:pt-8', open ? 'max-w-[1000px]' : 'max-w-[800px]')}>
      <div className="sticky top-0 z-10 mb-3 flex min-h-10 items-center justify-end gap-3 bg-background py-1">
        <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={outlineId} onClick={() => setOwnOpen(value => !value)}>
          <List />目录
        </Button>
      </div>
      <div className={cn('grid items-start', open ? 'grid-cols-[minmax(0,1fr)_clamp(140px,22%,220px)] gap-4 xl:gap-8' : 'grid-cols-[minmax(0,1fr)]')}>
        <Card className={cn('min-w-0 w-full gap-6 overflow-visible rounded-lg shadow-none ring-border/40', compact ? '[--card-spacing:--spacing(4)]' : '[--card-spacing:--spacing(6)] xl:[--card-spacing:--spacing(8)]')}>
          <CardHeader>{header}</CardHeader>
          <CardContent ref={setBody} className="[&_[data-slot=wiki-editor]]:p-0">{children}</CardContent>
        </Card>
        {open && (
          <aside id={outlineId} className="sticky top-14 min-w-0">
            <TopicDocumentOutline body={body} scrollRef={scrollRef} />
          </aside>
        )}
      </div>
    </div>
  );
}
