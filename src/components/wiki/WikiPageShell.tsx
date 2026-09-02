/**
 * WikiPageShell — wiki 阅读态的外壳（局部关系图 · 单页 / 多栏两态）
 *
 * 宽屏两态，由「开了几栏」决定，切换是结构变化不是动画：
 * ① 单页模式（一栏没开）：主栏没有卡片外壳，完整页头 + 720 正文，就是今天读一页的观感；
 * ② 多栏模式（开了栏）：切进工作台形态，主栏与预览栏一律 COL_W 等宽、都套栏卡片，
 *    原页面不再有特权，正文填满栏宽。
 * 两态里局部关系图都钉在最右同一个位置——点节点那一刻，鼠标底下的东西不能搬家。
 *
 * 窄屏（<1024px）不启用多栏：退回今天的上下堆叠版面，节点点击照旧整页跳转。
 *
 * 输出页也走这只外壳（页头 meta / header 都给 null——标题与保存状态在它自己的顶栏里），
 * 正文位置换成输出编辑器，多栏并置因此与 wiki 页一模一样；右栏则由 sidebar 整个换成线索面板。
 */

import { type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { ColumnFrame } from './ColumnFrame';
import { PeekColumn } from './PeekColumn';
import { PeekContext, type OpenPeek } from './peekContext';
import { RelationGraph } from './RelationGraph';
import { COL_W, GAP, usePeekColumns } from './usePeekColumns';
import { typeDotClass } from './wikiVisuals';

export function WikiPageShell({ page, title, meta, header, body, aside, sidebar, index, names, onOpenPage, onOpenBook }: {
  page: WikiPage;
  /** 页面标题：多栏模式进主栏的栏头（栏头出了标题，正文里就不再来一个 h1） */
  title: string;
  /** 页头里除大标题之外的部分（时间、合并自、类型行这些）；多栏模式排在栏头下方 */
  meta?: ReactNode;
  /** 完整页头（含 h1）：单页模式与窄屏都不走栏头，页头整块渲染 */
  header: ReactNode;
  /**
   * 正文那一列（审查条、冲突条、正文本身）。给的是渲染函数不是节点：正文里的 wiki 链接
   * 宽屏要开预览栏、窄屏要整页跳转，处理器只有外壳知道。
   */
  body: (onOpenPage: OpenPeek) => ReactNode;
  /** 常驻右栏里关系图之外的内容；没有就不出 */
  aside?: ReactNode;
  /**
   * 整个换掉右栏（输出页的线索面板）：给了就不出关系图与 aside，三种版面一视同仁。
   * 与 body 同理是渲染函数——面板里点页面在多栏态要开预览栏，窄屏要整页跳转。
   */
  sidebar?: (openPage: OpenPeek, openRels: Set<string>) => ReactNode;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 正式跳转：只读栏的「在本页打开」与窄屏下的节点点击走它 */
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const peek = usePeekColumns();
  const openRels = new Set(peek.open);
  // 开了栏就进多栏模式：一栏都没开时主栏不套卡片，读一页还是读一页
  const multi = peek.open.length > 0;

  // 窄屏：一栏都不开，版面与多栏改造之前一致
  if (!peek.enabled) {
    return (
      <div className="h-full overflow-y-auto px-6 py-5">
        <div className="max-w-[1180px] mx-auto">
          {header}
          <div className={cn('flex flex-col lg:flex-row gap-8', header && 'mt-5')}>
            <div className="flex-1 min-w-0">{body(onOpenPage)}</div>
            <aside className="w-full lg:w-[400px] shrink-0 space-y-4">
              {sidebar ? sidebar(onOpenPage, new Set()) : (
                <>
                  <RelationGraph page={page} index={index} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
                  {aside}
                </>
              )}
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
          {multi && (
            <ColumnBar
              open={peek.open}
              index={index}
              onFocus={peek.focusColumn}
              onCloseAll={peek.closeAll}
            />
          )}
          <div ref={peek.stripRef} className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden">
            {/* 单页模式内边距归主栏自己（跟着正文一起滚），多栏模式才由栏区统一留边 */}
            <div className={cn('h-full flex', multi && 'px-6 py-5')} style={{ gap: GAP }}>
              {/*
                两态共用这一棵子树，只换类名与出不出栏头：主栏正文里的常驻编辑器
                位置不变，开第一栏时才不会被卸载重建（见 ColumnFrame 的说明）。
                单页模式出完整页头（含 h1）、正文守 720；多栏模式标题归栏头，正文填满栏宽。
              */}
              <ColumnFrame
                bare={!multi}
                width={COL_W}
                dot={typeDotClass(page.type)}
                title={title}
                titleHint={page.rel}
                bodyClassName={multi ? 'px-6 pt-4 pb-6' : 'px-6 py-5'}
                actions={<span className="shrink-0 text-[11px] text-muted-foreground">可编辑</span>}
              >
                {/* 页头整块可以不要（输出页的标题与状态在它自己的顶栏里）：那就连留白一起省掉 */}
                {multi ? meta : header}
                <div className={cn(!multi && 'max-w-[720px]', (multi ? meta : header) && 'mt-5')}>
                  {body(peek.openPeek)}
                </div>
              </ColumnFrame>
              {peek.open.map(rel => (
                <PeekColumn
                  key={rel}
                  rel={rel}
                  page={index.byRel.get(rel)}
                  names={names}
                  pinned={peek.pinned.has(rel)}
                  // 出处角标点「打开来源」：这一栏开出来后滚到那一段并高亮
                  locate={peek.anchor?.rel === rel
                    ? { blockId: peek.anchor.blockId, seq: peek.anchor.seq }
                    : undefined}
                  onLocated={peek.clearAnchor}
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
        {sidebar ? sidebar(peek.openPeek, openRels) : (
          <>
            <RelationGraph
              page={page}
              index={index}
              openRels={openRels}
              onOpenPage={peek.openPeek}
              onOpenBook={onOpenBook}
            />
            {aside}
          </>
        )}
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
