/**
 * TopicMapDrawer — 主题工作区的「地图」抽屉（页头「地图」按钮开关），取代原来的左栏（资料 / 关系）。
 *
 * ui/drawer（shadcn Drawer 样式、base-ui Dialog 引擎）从右侧滑出、盖在正文上，360 宽；宽窄屏同一套。**不是模态**：
 * 没有遮罩、不抢焦点、不困焦点，用户要边看地图边写。头部只有「地图」+ 放大到全库地图 + 关闭；焦点在抽屉里按 Esc 也关。
 *
 * 内容只有以当前焦点为中心的一层局部关系图（外壳把 KnowledgeMap portal 进 graph 槽位），下面不再列文字版清单。
 */

import { useRef, type ReactNode } from 'react';
import { Download, FilePlus, FolderOpen, Maximize2, X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import type { NewPageActions } from '@/components/topics/NewPageMenu';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';

const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
/** 主题首页组名行的带字动作 */
export const HOME_ACTION = 'flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:hover:bg-transparent';

export function TopicMapDrawer({ open, onClose, onExpand, graph, children }: {
  open: boolean;
  onClose: () => void;
  /** 放大成全库地图（定位到当前中心） */
  onExpand: () => void;
  /** 局部关系图的挂载槽 */
  graph: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation('map');
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    // 非模态：没有遮罩、不锁页面、不困焦点，用户要边看地图边写。点外面不关（点正文是常态）；
    // Esc 只在焦点落在抽屉里时关——正文里的 Esc 另有用途（关目录、关标签），不能顺手把地图也关了
    <Drawer
      open={open}
      modal={false}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === 'escape-key' && !popupRef.current?.contains(details.event.target as Node)) {
          details.cancel();
          details.allowPropagation(); // 这下 Esc 不归抽屉：别截住，让工作区自己的 Esc 处理照常收到
          return;
        }
        onClose();
      }}
    >
      <DrawerContent
        ref={popupRef}
        side="right"
        overlay={false}
        initialFocus={false}
        data-map-drawer=""
        className="inset-y-3 right-3 w-[360px] max-w-[calc(100%-24px)] overflow-hidden rounded-xl border shadow-xl sm:max-w-none"
      >
        <DrawerHeader data-tauri-drag-region="deep" className="flex h-11 flex-row items-center gap-1 p-0 pr-2 pl-4 md:gap-1">
          <DrawerTitle className="flex-1 text-ui">{t('drawer.title')}</DrawerTitle>
          <button type="button" aria-label={t('drawer.expand')} title={t('drawer.expand')} onClick={onExpand} className={ICON_BTN}>
            <Maximize2 className="size-3" />
          </button>
          <button type="button" aria-label={t('drawer.close')} title={t('drawer.close')} onClick={onClose} className={ICON_BTN}>
            <X className="size-3.5" />
          </button>
        </DrawerHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
          {graph}
          {children}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** 空主题首页的两个动作：与文件树「+」菜单里的「新建总结」「导入文件…」走同一条路 */
export interface TopicHomeEmptyActions {
  onNewSummary: () => void;
  onImport?: () => void;
}

/**
 * 主题首页（一个标签都没开）：抽屉的内容平铺在标题下面——地图卡片（右上角放大到全库地图）+ 列表（children）。
 * 主题里还没有东西时地图换成一块空的主题区域：
 * - 给了 emptyActions（可整理的主题，2026-11-04 照原型「主题首页优化」Page 3）：文件夹小图标 +「这个主题还是空的」
 *  +「新建总结」（实心，这一屏唯一的主按钮）「导入文件」（描边）。有了第一份东西就换回地图。
 * - 没给（只读）：照旧写「还没有内容」。
 */
export function TopicHome({ title, empty, graph, onExpand, emptyActions, children }: {
  title: string;
  empty: boolean;
  /** 地图的挂载槽（外壳把 KnowledgeMap portal 进来） */
  graph: ReactNode;
  onExpand: () => void;
  emptyActions?: TopicHomeEmptyActions;
  children?: ReactNode;
}) {
  const { t } = useTranslation('map');
  return (
    <div data-topic-home="" className="mt-6">
      {empty && emptyActions ? (
        <section
          aria-label={t('drawer.emptyTitle')}
          data-topic-home-empty=""
          className="flex h-[200px] flex-col items-center justify-center rounded-xl bg-sidebar text-center"
        >
          <span aria-hidden="true" className="mb-2.5 flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <FolderOpen className="size-4" />
          </span>
          <h2 className="text-sm font-semibold text-foreground">{t('drawer.emptyTitle')}</h2>
          <div className="mt-3.5 flex gap-2">
            <Button onClick={emptyActions.onNewSummary}>
              <FilePlus aria-hidden="true" className="size-3" />{t('drawer.newSummary')}
            </Button>
            <Button variant="outline" disabled={!emptyActions.onImport} onClick={emptyActions.onImport}>
              <Download aria-hidden="true" className="size-3" />{t('drawer.importFiles')}
            </Button>
          </div>
        </section>
      ) : empty ? (
        <div data-topic-home-empty="" className="relative h-[200px] overflow-hidden rounded-xl bg-sidebar">
          <div className="absolute inset-x-8 inset-y-7 flex items-center justify-center rounded-full bg-muted">
            <span className="text-xs text-muted-foreground">{t('drawer.emptyTopic')}</span>
          </div>
          <span className="absolute top-11 left-14 max-w-[60%] truncate text-meta font-semibold text-muted-foreground">{title}</span>
        </div>
      ) : (
        <div className="relative">
          {graph}
          <button type="button" aria-label={t('drawer.expand')} title={t('drawer.expand')} onClick={onExpand}
            className="absolute top-2 right-2 z-[7] flex size-6 items-center justify-center rounded-md border border-border bg-background text-muted-foreground shadow-xs outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <Maximize2 className="size-3" />
          </button>
        </div>
      )}
      {children}
    </div>
  );
}

/** 主题首页组名行的「新建总结」 */
export function NewPageButton({ disabled, actions }: { disabled: boolean; actions?: NewPageActions }) {
  const { t } = useTranslation('map');
  return (
    <button type="button" disabled={disabled || !actions} className={HOME_ACTION} onClick={actions?.onNewSummary}>
      <FilePlus aria-hidden="true" className="size-3" />{t('drawer.newSummary')}
    </button>
  );
}
