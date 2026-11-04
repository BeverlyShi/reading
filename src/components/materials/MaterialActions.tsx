/**
 * MaterialActions — 资料行与整屏阅读共用的动作零件：「⋯」菜单与 sm 按钮样式。
 * 菜单照原型 materials.js 的 `P.act.bookMenu`：阅读设置 / 放进主题… / 复制 ID / 删除资料。
 * 阅读设置只在整屏阅读里出（字体字号那套抽屉原来是顶栏一枚图标，现在收进这里）。
 */

import { Copy, Ellipsis, FolderPlus, SlidersHorizontal, Trash2 } from '@/components/ui/icons';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';

/** .btn.sm.ghost */
export const BTN_SM_GHOST = 'h-7 rounded-md px-2.5 text-xs text-fg-2 hover:bg-muted hover:text-foreground';
/** .btn.sm.quiet */
export const BTN_SM_QUIET = 'h-7 gap-1.5 rounded-md bg-primary/10 px-2.5 text-xs text-primary hover:bg-primary/16 hover:text-primary';

/** .menu .opt */
const MENU_ITEM = 'min-h-8 gap-2.5 px-2 py-1.5 text-xs';

/** 复制书籍 id——写页头 book_id / book_ids 时要用（WKWebView 支持 clipboard；兜底走临时 textarea） */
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
      toast.error(i18n.t('materials:actions.copyIdFailed'));
      return;
    }
  }
  toast.success(i18n.t('materials:actions.copiedId'));
}

export function MaterialMenu({ bookId, title, onOpenSettings, onAssign, onDelete, className }: {
  bookId: string;
  title: string;
  /** 不传就不出「阅读设置」（这份资料没有设置面板，或不在阅读器里） */
  onOpenSettings?: () => void;
  onAssign: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const { t } = useTranslation('materials');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('actions.moreFor', { title })}
        title={t('actions.more')}
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        <Ellipsis className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
        {onOpenSettings && (
          <DropdownMenuItem className={MENU_ITEM} onClick={onOpenSettings}>
            <SlidersHorizontal className="size-3" />
            <span className="flex-1">{t('actions.readingSettings')}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={MENU_ITEM} onClick={onAssign}>
          <FolderPlus className="size-3" />
          <span className="flex-1">{t('actions.assignTopic')}</span>
        </DropdownMenuItem>
        <DropdownMenuItem className={MENU_ITEM} onClick={() => void copyBookId(bookId)}>
          <Copy className="size-3" />
          <span className="flex-1">{t('actions.copyId')}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onDelete}>
          <Trash2 className="size-3" />
          <span className="flex-1">{t('actions.delete')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
