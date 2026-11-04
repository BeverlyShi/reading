/**
 * AppTopBar — 阅读流程的常驻统一顶栏
 *
 * 各阅读页共用这一个顶栏 DOM（挂在 App 上，切页不重建），所以面包屑
 * 几段在切页时原地不动——位置稳定是结构保证，不靠两处样式对齐。
 *
 * 左边面包屑由导航状态（scene + bookId + from）直接算；右边动作区是一块空槽，
 * 由当前页面 portal 进来（原文阅读壳注入「···」，见 appTopBarStore）。
 *
 * 原文阅读壳（窄屏，见 ReaderFocusPage）的形状与主题页一致：普通态「主题 / 主题名」（书名在标签上；
 * 窄屏没有标签，书名接在面包屑末尾），专注态「主题 / 主题名 / 书名 ⤢ Esc 退出」，⤢ 是按下态，点了退出专注。
 * 第二段是从哪个主题页进来的那个（导航状态里的 from），否则取这本书所在的主题；还没放进主题的是「待整理」（点它回待整理列表）。
 */

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2 } from '@/components/ui/icons';
import { Breadcrumb, type BreadcrumbItem } from '@/components/Breadcrumb';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useIsWide } from '@/components/wiki/usePageTabs';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { cn } from '@/lib/utils';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { topicOf, type ReaderFrom } from '@/types/navigation';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { pageTitleOfRel } from '@/services/wiki/wikiLayout';

export function AppTopBar({
  scene,
  bookId,
  from,
  onBack,
  onOpenTopicsHome,
  onOpenTopic,
  onOpenTriage,
}: {
  /** 停在哪一屏：资料列表或阅读 */
  scene: 'library' | 'reader';
  /** scene = reader 时的当前这本书 */
  bookId?: string;
  /** 从哪个主题页进来的：面包屑第二段跟着它走，缺省是这本书所在的主题 */
  from?: ReaderFrom;
  /** 返回钮：阅读弹栈回来时那一屏；只在窄屏出（宽屏有书名标签，它的 ✕ 就是返回） */
  onBack?: () => void;
  /** 面包屑第一段「主题」：回主题首页 */
  onOpenTopicsHome: () => void;
  /** 面包屑第二段是主题时：回那个主题页 */
  onOpenTopic?: (rel: string) => void;
  /** 面包屑第二段是「待整理」时：回待整理列表 */
  onOpenTriage?: () => void;
}) {
  const { t } = useTranslation('app');
  const book = useBookStore(s => (bookId ? s.books.find(b => b.id === bookId) : undefined));
  const { index } = useWikiIndex();
  const setActionsSlot = useAppTopBarStore(s => s.setActionsSlot);
  const focused = useAppTopBarStore(s => s.readerFocus);
  const setReaderFocus = useAppTopBarStore(s => s.setReaderFocus);
  const wide = useIsWide();
  // 书名：专注态或窄屏（没有标签）才接在面包屑末尾
  const showTitle = focused || !wide;

  const items = useMemo<BreadcrumbItem[]>(() => {
    if (scene === 'reader') {
      const topic = topicOf(from) ?? (bookId ? buildBookTopicIndex(index).get(bookId)?.[0] : undefined);
      // 第二段是主题的名字（索引里没有这一页就退回文件名）；还没放进主题就是「待整理」
      const head: BreadcrumbItem[] = [
        { label: t('topBar.topics'), onClick: onOpenTopicsHome },
        topic
          ? {
            label: truncateTitle(index.byRel.get(topic)?.title ?? pageTitleOfRel(topic), 16),
            onClick: onOpenTopic ? () => onOpenTopic(topic) : undefined,
          }
          : { label: t('topBar.triage'), onClick: onOpenTriage },
      ];
      return showTitle ? [...head, { label: book?.title ?? t('topBar.reading') }] : head;
    }
    return [{ label: t('topBar.sources') }];
  }, [t, scene, book?.title, bookId, from, index, showTitle, onOpenTopicsHome, onOpenTopic, onOpenTriage]);

  const slotRef = useCallback((el: HTMLDivElement | null) => { setActionsSlot(el); }, [setActionsSlot]);

  return (
    <div
      data-tauri-drag-region="deep"
      className={cn(
        'h-14 pt-2 flex items-center shrink-0 gap-2 pr-3 select-none border-b border-border-soft',
        'overflow-hidden pl-6',
      )}
    >
      <Breadcrumb
        items={items}
        onBack={wide ? undefined : onBack}
        suffix={scene === 'reader' && focused ? (
          <>
            <button
              type="button"
              aria-label={t('topBar.exitFocus')}
              aria-pressed="true"
              title={t('topBar.exitFocusTitle')}
              onClick={() => setReaderFocus(false)}
              className="ml-1 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground transition-colors hover:bg-foreground/10"
            >
              <Maximize2 className="size-3" />
            </button>
            <span className="shrink-0 whitespace-nowrap text-xs text-fg-4">{t('topBar.escExit')}</span>
          </>
        ) : undefined}
        className="flex-1"
      />
      {/* 动作区：当前页面 portal 进来的按钮落在这儿 */}
      <div ref={slotRef} className="flex items-center gap-2 shrink-0" />
    </div>
  );
}
