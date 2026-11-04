/**
 * SingleTabStrip — 只有一个标签的标签条（未归类原文的阅读壳）。
 *
 * 长相与 TabStrip 的当前标签一模一样（36px 浅灰底、白底标签与正文连成一片、名字加粗、✕ 悬停才出），
 * 只是不接标签状态机：不能拖、不能分屏、没有右键菜单、没有「+」。✕ = 离开这一屏。
 */

import { X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export function SingleTabStrip({ title, onClose }: { title: string; onClose: () => void }) {
  const { t } = useTranslation('page');
  return (
    <div data-tauri-drag-region="deep" className="h-12 shrink-0 flex items-end pl-3 pr-1.5 bg-muted">
      <div role="tablist" aria-label={t('tabs.label')} className="min-w-0 shrink flex items-end">
        <div
          role="tab"
          aria-selected="true"
          title={title}
          className={cn(
            // 宽度同 TabStrip 的标签（基准 200，等宽）
            'group relative shrink grow-0 basis-[200px] min-w-[100px] h-[30px] flex items-center gap-1 pl-3 pr-1.5',
            'rounded-t-md bg-background text-xs text-foreground cursor-default select-none',
          )}
        >
          <span className="flex-1 min-w-0 truncate font-semibold">{title}</span>
          <button
            type="button"
            aria-label={t('tabs.closeNamed', { title })}
            title={t('tabs.close')}
            onClick={onClose}
            className={cn(
              'size-4 shrink-0 flex items-center justify-center rounded-xs text-muted-foreground',
              'invisible group-hover:visible focus-visible:visible',
              'hover:bg-border hover:text-foreground',
            )}
          >
            <X className="size-2.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
