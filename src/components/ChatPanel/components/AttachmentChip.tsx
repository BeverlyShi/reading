import { X, FileText, BookOpen, AudioLines } from 'lucide-react';
import { cn } from '@/lib/utils';
import { attachmentKind, formatFileSize, type ChatAttachment } from '../attachments';

/** chip 图标与着色按类型分档（对齐原型的 --type-pdf/epub/txt/video） */
const KIND_STYLE = {
  pdf: { icon: FileText, color: 'var(--type-pdf)' },
  epub: { icon: BookOpen, color: 'var(--type-epub)' },
  txt: { icon: FileText, color: 'var(--type-txt)' },
  media: { icon: AudioLines, color: 'var(--type-video)' },
} as const;

/**
 * 附件胶囊：输入框上方（可删）与用户气泡内（只读回看）共用一枚，
 * 两处形状必须一致——发出去的东西和发之前看到的东西不该长得不一样。
 */
export function AttachmentChip({
  attachment,
  onRemove,
  inBubble = false,
}: {
  attachment: ChatAttachment;
  onRemove?: (id: string) => void;
  inBubble?: boolean;
}) {
  const { icon: Icon, color } = KIND_STYLE[attachmentKind(attachment.name)];
  const size = attachment.size !== undefined ? formatFileSize(attachment.size) : '';
  return (
    <span
      className={cn(
        'inline-flex h-[26px] max-w-[200px] items-center gap-1.5 rounded-full border pl-2 pr-1.5',
        'text-[11px] text-foreground/70',
        inBubble ? 'border-border/50 bg-background/60' : 'border-border/60 bg-muted/60',
      )}
      title={attachment.path}
    >
      <Icon className="h-3 w-3 shrink-0" style={{ color }} />
      <span className="min-w-0 truncate font-medium text-foreground">{attachment.name}</span>
      {size && <span className="shrink-0 tabular-nums text-muted-foreground">{size}</span>}
      {onRemove && (
        <button
          type="button"
          onClick={() => onRemove(attachment.id)}
          aria-label={`移除附件 ${attachment.name}`}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-muted-foreground
                     transition-colors hover:bg-foreground/10 hover:text-foreground"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}
