import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * 嵌入阅读器的顶部工具行：钉在容器顶上、不随正文滚动。
 * 右侧是阅读器自带的工具按钮 +「整屏阅读」；左侧 info 插槽目前留空（书名与所在主题在正文上方的文档头里）。
 */
export function EmbeddedToolbar({ info, actions, onOpenFullScreen }: {
  info?: ReactNode;
  actions?: ReactNode;
  onOpenFullScreen: () => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label="阅读工具"
      className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3"
    >
      <div className="flex min-w-0 flex-1 items-center">{info}</div>
      <div className="flex shrink-0 items-center gap-1">
        {actions}
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onOpenFullScreen}>
          整屏阅读<ArrowUpRight data-icon="inline-end" />
        </Button>
      </div>
    </div>
  );
}
