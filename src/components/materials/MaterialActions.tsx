/**
 * MaterialActions — 资料行与资料页共用的动作零件：「⋯」菜单与 sm 按钮样式。
 * 菜单照原型 materials.js 的 `P.act.bookMenu`：阅读设置 / 打开资料页 / 放进主题… / 复制 ID / 删除资料。
 * 阅读设置只在整屏阅读里出（字体字号那套抽屉原来是顶栏一枚图标，现在收进这里）。
 */

import { Copy, FileText, FolderPlus, MoreHorizontal, Settings2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** .btn.sm.ghost */
export const BTN_SM_GHOST = 'h-7 rounded-md px-2.5 text-xs font-medium text-foreground/70 hover:bg-muted hover:text-foreground';
/** .btn.sm.quiet */
export const BTN_SM_QUIET = 'h-7 gap-1.5 rounded-md bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/16 hover:text-primary';

/** .menu .opt */
const MENU_ITEM = 'min-h-8 gap-2.5 px-2 py-1.5 text-[13px]';

/** 复制书籍 id——写来源页 frontmatter 的 book_id 时要用（WKWebView 支持 clipboard；兜底走临时 textarea） */
async function copyBookId(id: string) {
  try {
    await navigator.clipboard.writeText(id);
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = id;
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
}

export function MaterialMenu({ bookId, title, onOpenSettings, onOpenSpace, onAssign, onDelete, className }: {
  bookId: string;
  title: string;
  /** 不传就不出「阅读设置」（这份资料没有设置面板，或不在阅读器里） */
  onOpenSettings?: () => void;
  /** 不传就不出「打开资料页」（已经在资料页上） */
  onOpenSpace?: () => void;
  onAssign: () => void;
  onDelete: () => void;
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`更多操作：${title}`}
        title="更多"
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        <MoreHorizontal className="size-[15px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
        {onOpenSettings && (
          <DropdownMenuItem className={MENU_ITEM} onClick={onOpenSettings}>
            <Settings2 className="size-3.5" />
            <span className="flex-1">阅读设置</span>
          </DropdownMenuItem>
        )}
        {onOpenSpace && (
          <DropdownMenuItem className={MENU_ITEM} onClick={onOpenSpace}>
            <FileText className="size-3.5" />
            <span className="flex-1">打开资料页</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={MENU_ITEM} onClick={onAssign}>
          <FolderPlus className="size-3.5" />
          <span className="flex-1">放进主题…</span>
        </DropdownMenuItem>
        <DropdownMenuItem className={MENU_ITEM} onClick={() => void copyBookId(bookId)}>
          <Copy className="size-3.5" />
          <span className="flex-1">复制 ID</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onDelete}>
          <Trash2 className="size-3.5" />
          <span className="flex-1">删除资料</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
