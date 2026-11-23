/**
 * SingleTabStrip — 只有一个标签的标签条（未归类原文的阅读壳）。
 *
 * 长相与主题工作区的标签条一模一样（TabStrip 的 pills：白底一行 48 高、28 高的圆角小块、当前标签浅灰底、
 * 名字前带类型小图标、✕ 常驻），这样从主题里读和在「待整理」里读，标签那一行对得上。
 * 只是不接标签状态机：不能拖、不能分屏、没有右键菜单、没有「+」。✕ = 离开这一屏。
 */

import { X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { TabMarkIcon, type TabMark } from './TabStrip';

export function SingleTabStrip({ title, mark = 'book', onClose }: { title: string; mark?: TabMark; onClose: () => void }) {
  const { t } = useTranslation('page');
  return (
    <div data-tauri-drag-region="deep" className="h-12 shrink-0 flex items-center px-2 bg-background">
      <div role="tablist" aria-label={t('tabs.label')} className="min-w-0 shrink flex items-center">
        <div
          role="tab"
          aria-selected="true"
          title={title}
          className={cn(
            // 宽度同 TabStrip 的标签（基准 200，等宽）
            'group relative shrink grow-0 basis-[200px] min-w-[100px] h-7 flex items-center gap-1.5 pl-2.5 pr-1.5',
            'rounded-md bg-foreground/[0.06] text-xs text-foreground cursor-default select-none',
          )}
        >
          <TabMarkIcon mark={mark} />
          <span className="flex-1 min-w-0 truncate">{title}</span>
          <button
            type="button"
            aria-label={t('tabs.closeNamed', { title })}
            title={t('tabs.close')}
            onClick={onClose}
            className="size-4 shrink-0 flex items-center justify-center rounded-full text-muted-foreground hover:bg-border hover:text-foreground"
          >
            <X className="size-2.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
