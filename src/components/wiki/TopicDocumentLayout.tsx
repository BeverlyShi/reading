import { useId, useState, type ReactNode, type RefObject } from 'react';
import { List } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { TopicDocumentOutline } from './TopicDocumentOutline';

/** 目录与正文同处布局流；开关只改变列宽，保留编辑器实例。 */
export function TopicDocumentLayout({ header, breadcrumb, scrollRef, compact, children }: {
  header: ReactNode;
  breadcrumb?: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  compact?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const outlineId = useId();

  return (
    <div className={cn('mx-auto w-full', compact ? 'pt-3' : 'pt-5 xl:pt-8', open ? 'max-w-[1000px]' : 'max-w-[800px]')}>
      <div className="sticky top-0 z-10 mb-3 flex min-h-10 items-center gap-3 bg-background py-1">
        <div className="min-w-0 flex-1 [&>[data-slot=breadcrumb]]:mb-0">{breadcrumb}</div>
        <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={outlineId} onClick={() => setOpen(value => !value)}>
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
