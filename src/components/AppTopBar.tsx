/**
 * AppTopBar — 资料库/阅读这条流程的常驻统一顶栏
 *
 * 资料库与阅读页共用这一个顶栏 DOM（挂在 App 上，切页不重建），所以「‹ 资料库 / 书名」
 * 几段在切页时原地不动——位置稳定是结构保证，不靠两处样式对齐。
 *
 * 左边面包屑由导航状态（scene + bookId）直接算；右边动作区是一块空槽，
 * 由当前页面 portal 进来（资料库注入排序/导入，EPUB 注入目录与设置，见 appTopBarStore）。
 */

import { useCallback, useMemo } from 'react';
import { Breadcrumb, type BreadcrumbItem } from '@/components/Breadcrumb';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import { cn } from '@/lib/utils';

export function AppTopBar({
  scene,
  bookId,
  onBack,
  onOpenAllMaterials,
}: {
  /** 停在哪一屏：资料列表或阅读 */
  scene: 'library' | 'reader';
  /** scene = reader 时的当前这本书 */
  bookId?: string;
  /** 返回钮：阅读弹栈回来时那一屏；资料列表由调用方决定是否提供 */
  onBack?: () => void;
  /** 面包屑「全部资料」：跳到全部资料那一层 */
  onOpenAllMaterials: () => void;
}) {
  const book = useBookStore(s => (bookId ? s.books.find(b => b.id === bookId) : undefined));
  const immersive = useAppTopBarStore(s => s.immersive);
  const setActionsSlot = useAppTopBarStore(s => s.setActionsSlot);

  const items = useMemo<BreadcrumbItem[]>(() => {
    if (scene === 'reader') {
      return [
        { label: '全部资料', onClick: onOpenAllMaterials },
        { label: book?.title ?? '阅读' },
      ];
    }
    return [{ label: '全部资料' }];
  }, [scene, book?.title, onOpenAllMaterials]);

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
