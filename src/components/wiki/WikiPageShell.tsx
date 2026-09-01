/**
 * WikiPageShell — wiki 阅读态的外壳（局部关系图 · 多栏并置）
 *
 * 版面从「正文 + in-flow 右栏」改成三块：左边是横向滚动的栏区（主栏恒定 760，右侧按需追加
 * 只读预览栏），最右是常驻右栏（局部关系图 + 状态/编辑者/相关概念这些元信息）。
 * 点关系图节点不再整页跳转，而是在栏区追加一栏——主栏宽度不随开栏变化，正文不会跟着抖。
 *
 * 窄屏（<1024px）不启用多栏：退回今天的上下堆叠版面，节点点击照旧整页跳转。
 */

import { type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { ColumnFrame } from './ColumnFrame';
import { PeekColumn } from './PeekColumn';
import { PeekContext } from './peekContext';
import { RelationGraph } from './RelationGraph';
import { GAP, MAIN_W, usePeekColumns } from './usePeekColumns';
import { TYPE_META } from './wikiVisuals';

export function WikiPageShell({ page, title, meta, header, body, aside, index, names, onOpenPage, onOpenBook }: {
  page: WikiPage;
  /** 页面标题：宽屏进主栏的栏头（栏头出了标题，正文里就不再来一个 h1） */
  title: string;
  /** 页头里除大标题之外的部分（时间、合并自、类型行这些）；宽屏排在栏头下方 */
  meta?: ReactNode;
  /** 窄屏的完整页头（含 h1）；窄屏不走栏头，页头照旧整块渲染 */
  header: ReactNode;
  /**
   * 正文那一列（审查条、冲突条、正文本身）。给的是渲染函数不是节点：正文里的 wiki 链接
   * 宽屏要开预览栏、窄屏要整页跳转，处理器只有外壳知道。
   */
  body: (onOpenPage: (rel: string) => void) => ReactNode;
  /** 常驻右栏里关系图之外的内容；没有就不出 */
  aside?: ReactNode;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 正式跳转：只读栏的「在本页打开」与窄屏下的节点点击走它 */
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const peek = usePeekColumns();
  const openRels = new Set(peek.open);

  // 窄屏：一栏都不开，版面与多栏改造之前一致
  if (!peek.enabled) {
    return (
      <div className="h-full overflow-y-auto px-6 py-5">
        <div className="max-w-[1180px] mx-auto">
          {header}
          <div className="mt-5 flex flex-col lg:flex-row gap-8">
            <div className="flex-1 min-w-0">{body(onOpenPage)}</div>
            <aside className="w-full lg:w-[400px] shrink-0 space-y-4">
              <RelationGraph page={page} index={index} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
              {aside}
            </aside>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex">
      {/* 栏区子树都能拿到开栏函数：主栏正文里的常驻编辑器由 WikiPage 构造，只能靠 context 接 */}
      <PeekContext.Provider value={peek.openPeek}>
        <div className="flex-1 min-w-0 flex flex-col">
          {peek.open.length > 0 && (
            <ColumnBar
              open={peek.open}
              index={index}
              onFocus={peek.focusColumn}
              onCloseAll={peek.closeAll}
            />
          )}
          <div ref={peek.stripRef} className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden">
            <div className="h-full flex px-6 py-5" style={{ gap: GAP }}>
              {/* 主栏宽度恒定：开不开栏都不该让正文缩水。外壳与预览栏同构，一排卡片长一个样 */}
              <ColumnFrame
                width={MAIN_W}
                dot={TYPE_META[page.type].dot}
                title={title}
                titleHint={page.rel}
                bodyClassName="px-6 pt-4 pb-6"
                actions={<span className="shrink-0 text-[11px] text-muted-foreground">可编辑</span>}
              >
                {meta}
                <div className="mt-5 max-w-[720px]">{body(peek.openPeek)}</div>
              </ColumnFrame>
              {peek.open.map(rel => (
                <PeekColumn
                  key={rel}
                  rel={rel}
                  page={index.byRel.get(rel)}
                  names={names}
                  pinned={peek.pinned.has(rel)}
                  onClose={() => peek.closePeek(rel)}
                  onTogglePin={() => peek.togglePin(rel)}
                  onOpenPage={() => onOpenPage(rel)}
                  onOpenPeek={peek.openPeek}
                />
              ))}
            </div>
          </div>
        </div>
      </PeekContext.Provider>
      <aside className="w-[400px] shrink-0 h-full overflow-y-auto border-l border-border px-4 py-5 space-y-4">
        <RelationGraph
          page={page}
          index={index}
          openRels={openRels}
          onOpenPage={peek.openPeek}
          onOpenBook={onOpenBook}
        />
        {aside}
      </aside>
    </div>
  );
}

/** 栏区顶部的工具条：开了栏才出，左边是定位用的标题 chip，右边报栏数并一键收摊 */
function ColumnBar({ open, index, onFocus, onCloseAll }: {
  open: string[];
  index: WikiIndex;
  onFocus: (index: number) => void;
  onCloseAll: () => void;
}) {
  return (
    <div className="h-8 shrink-0 flex items-center gap-2 px-6 border-b border-border">
      <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto">
        {open.map((rel, i) => (
          <button
            key={rel}
            onClick={() => onFocus(i)}
            title={rel}
            className={cn(
              'h-5 shrink-0 max-w-[160px] truncate px-2 rounded-full bg-muted',
              'text-[11px] text-foreground/80 hover:bg-muted/70 transition-colors',
            )}
          >
            {index.byRel.get(rel)?.title ?? rel}
          </button>
        ))}
      </div>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{open.length} 栏</span>
      <button
        onClick={onCloseAll}
        title="关闭全部（固定的栏留下）"
        className="h-5 shrink-0 inline-flex items-center gap-1 px-2 rounded-md text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        <X className="h-3 w-3" />
        关闭全部
      </button>
    </div>
  );
}
