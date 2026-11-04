/**
 * TopicWorkspaceHeader — 主题工作区停在首页或专注态时最上面那一行（高 56：上 8 让中线对齐红绿灯 32，横跨整宽）。
 *
 * 首页：只有「‹ 主题」回主题列表。主题名、研究状态、固定到侧边栏都在正文页头（TopicNoteHeader）里，
 * 删除主题在主题列表里做，这一行不再有「⋯」。开着标签时这一行不出，标签条顶上来当最上面一行
 * （左边「‹」回主题首页，右边「地图」，见 WikiPageShell）。
 * 专注态（整屏阅读）时标签条藏了：「‹」退出专注，接书名 + 按下态的 ⤢ +「Esc 退出」。
 */

import { ChevronLeft, Maximize2 } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';

/** .icon-btn */
const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

export function TopicWorkspaceHeader({ focus, onOpenTopicsRoot }: {
  /** 专注态：正在整屏读的那本书与退出动作 */
  focus?: { title: string; onExit: () => void } | null;
  onOpenTopicsRoot: () => void;
}) {
  const { t } = useTranslation('topics');

  return (
    <div data-tauri-drag-region="deep" className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3 pt-2">
      {focus ? (
        <>
          <button type="button" aria-label={t('header.exitFocus')} title={t('header.exitFocusEsc')} onClick={focus.onExit} className={ICON_BTN}>
            <ChevronLeft aria-hidden="true" className="size-3.5" />
          </button>
          <span title={focus.title} aria-current="page" className="min-w-0 truncate text-sm font-semibold text-foreground">{focus.title}</span>
          <button
            type="button"
            aria-label={t('header.exitFocus')}
            aria-pressed="true"
            title={t('header.exitFocusEsc')}
            onClick={focus.onExit}
            className={cn(ICON_BTN, 'bg-muted text-foreground')}
          >
            <Maximize2 className="size-3" />
          </button>
          <span className="shrink-0 whitespace-nowrap text-xs text-fg-4">{t('header.escToExit')}</span>
        </>
      ) : (
        <button
          type="button"
          onClick={onOpenTopicsRoot}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md pr-2 pl-1.5 text-sm text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft aria-hidden="true" className="size-3.5" />
          {t('header.topics')}
        </button>
      )}
    </div>
  );
}
