/**
 * AppTopBar — 阅读流程的常驻统一顶栏
 *
 * 各阅读页共用这一个顶栏 DOM（挂在 App 上，切页不重建），所以面包屑
 * 几段在切页时原地不动——位置稳定是结构保证，不靠两处样式对齐。
 *
 * 左边面包屑由导航状态（scene + bookId + from）直接算；右边动作区是一块空槽，
 * 由当前页面 portal 进来（EPUB 注入目录，阅读页注入所在主题 / 放进主题 / 「···」，见 appTopBarStore）。
 *
 * 阅读时的形状与退役前的资料页一致：「主题 › 全部资料 / 未归类 › 标题」。第二段跟着导航状态里的
 * from 走；没记（从别处横跳进来的）就按这本书归没归主题兜底。
 */

import { useCallback, useMemo } from 'react';
import { Breadcrumb, type BreadcrumbItem } from '@/components/Breadcrumb';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { cn } from '@/lib/utils';
import type { MaterialsFilter } from '@/pages/MaterialsPage';

export function AppTopBar({
  scene,
  bookId,
  from,
  onBack,
  onOpenTopicsHome,
  onOpenMaterials,
}: {
  /** 停在哪一屏：资料列表或阅读 */
  scene: 'library' | 'reader';
  /** scene = reader 时的当前这本书 */
  bookId?: string;
  /** 从哪个资料列表进来：面包屑第二段跟着它走，缺省按这本书归没归主题判断 */
  from?: MaterialsFilter;
  /** 返回钮：阅读弹栈回来时那一屏；资料列表由调用方决定是否提供 */
  onBack?: () => void;
  /** 面包屑「主题」：回主题首页 */
  onOpenTopicsHome: () => void;
  /** 面包屑「全部资料 / 未归类」：跳到那一层 */
  onOpenMaterials: (filter: MaterialsFilter) => void;
}) {
  const book = useBookStore(s => (bookId ? s.books.find(b => b.id === bookId) : undefined));
  const { index } = useWikiIndex();
  const immersive = useAppTopBarStore(s => s.immersive);
  const setActionsSlot = useAppTopBarStore(s => s.setActionsSlot);
  const hasTopics = useMemo(
    () => (bookId ? (buildBookTopicIndex(index).get(bookId)?.length ?? 0) > 0 : false),
    [index, bookId],
  );

  const items = useMemo<BreadcrumbItem[]>(() => {
    if (scene === 'reader') {
      const filter: MaterialsFilter = from ?? (hasTopics ? 'all' : 'unclassified');
      return [
        { label: '主题', onClick: onOpenTopicsHome },
        { label: filter === 'unclassified' ? '未归类' : '全部资料', onClick: () => onOpenMaterials(filter) },
        { label: book?.title ?? '阅读' },
      ];
    }
    return [{ label: '全部资料' }];
  }, [scene, book?.title, from, hasTopics, onOpenTopicsHome, onOpenMaterials]);

  const slotRef = useCallback((el: HTMLDivElement | null) => { setActionsSlot(el); }, [setActionsSlot]);

  return (
    <div
      data-tauri-drag-region
      className={cn(
        'h-11 flex items-center shrink-0 gap-2 pr-3 select-none border-b border-border/50',
        'transition-all duration-300 ease-in-out overflow-hidden pl-6',
        // 沉浸阅读：整条收起
        immersive && 'h-0 opacity-0 pointer-events-none',
      )}
    >
      <Breadcrumb
        items={items}
        onBack={onBack}
        className="flex-1"
      />
      {/* 动作区：当前页面 portal 进来的按钮落在这儿 */}
      <div ref={slotRef} className="flex items-center gap-2 shrink-0" />
    </div>
  );
}
