/**
 * TopicTreeColumn — 主题工作区左边文件树那一列（从 WikiPageShell 拆出来的「岛」）
 *
 * 开合状态不放在外壳的 state 里，而是一份按主题 rel 记的小 store（useTopicTreeOpen）：
 * 点开合 / ⌘\ / 拖缝吸附收起，只有这一列和标签条最左的「展开」按钮重渲，外壳、编辑器、地图、
 * 树本身（作为 children 传进来，元素引用不变）都不动。
 *
 * 宽度：树宽 --tree-w 与白纸宽 --paper-w 都写在白纸（带 data-tree-paper 的祖先）上。外壳拿它们把右边内容区定成
 * 「树开着时的宽度」（见 WikiPageShell 的 TREE_CONTENT_STYLE）：收起只把内容区居中挪位置、宽度不变，
 * 正文不必每帧重排（2026-12-05 实测：200 节的页整段动画累计排版 85ms → 约 2ms）。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { usePanelResize } from '@/hooks/usePanelResize';
import { readTreeOpen, readTreeWidth, TREE_DEFAULT_WIDTH, TREE_MAX_WIDTH, TREE_MIN_WIDTH, writeTreeOpen, writeTreeWidth } from './topicTreeOpen';

// ── 开合 store：按主题 rel 记，首次读本机记录，之后以内存为准 ──

const openByRel = new Map<string, boolean>();
const listeners = new Set<() => void>();

export function getTopicTreeOpen(rel: string): boolean {
  let open = openByRel.get(rel);
  if (open === undefined) {
    open = readTreeOpen(rel);
    openByRel.set(rel, open);
  }
  return open;
}

export function setTopicTreeOpen(rel: string, open: boolean): void {
  if (getTopicTreeOpen(rel) === open) return;
  openByRel.set(rel, open);
  writeTreeOpen(rel, open);
  for (const listener of listeners) listener();
}

export function toggleTopicTreeOpen(rel: string): void {
  setTopicTreeOpen(rel, !getTopicTreeOpen(rel));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 订阅某个主题的树开合；rel 给 null（没有树）恒为 true */
export function useTopicTreeOpen(rel: string | null): boolean {
  return useSyncExternalStore(subscribe, () => (rel ? getTopicTreeOpen(rel) : true));
}

/** 测试用：清掉内存里的开合记录，下次重新读本机 */
export function resetTopicTreeOpenForTests(): void {
  openByRel.clear();
}

/** 白纸上那两个变量：右边内容区宽度 = 白纸宽 − 树宽（树开着时的宽度），收起时不变 */
export const TREE_CONTENT_WIDTH = 'calc(var(--paper-w, 100%) - var(--tree-w, 0px))';

/** 白纸（树与内容区共同的那一层）的标记：宽度变量写在它上面，拖缝时 data-resizing 也挂在它上面 */
export const TREE_PAPER_ATTR = 'data-tree-paper';

export const TopicTreeColumn = memo(function TopicTreeColumn({ rel, children }: {
  rel: string;
  /** 文件树本身：外壳建好的元素，开合时引用不变，树不跟着重渲 */
  children: ReactNode;
}) {
  const { t } = useTranslation('page');
  const open = useTopicTreeOpen(rel);
  const setOpen = useCallback((next: boolean) => setTopicTreeOpen(rel, next), [rel]);
  // 树宽：右边那条缝能拖（220–400），过窄吸附收起；所有主题共用一个宽度
  const [width, setWidth] = useState(readTreeWidth);
  // 白纸是祖先元素：父组件的 ref 在子组件的 layout effect 时还没挂上，所以从自己往上找
  const columnRef = useRef<HTMLDivElement | null>(null);
  const paperOf = () => columnRef.current?.closest<HTMLElement>(`[${TREE_PAPER_ATTR}]`) ?? null;

  // 宽度变量挂上白纸：首帧之前就要有，右边内容区才不会先按 0 排一次
  useLayoutEffect(() => {
    paperOf()?.style.setProperty('--tree-w', `${width}px`);
  }, [width]);
  useLayoutEffect(() => {
    const paper = paperOf();
    if (!paper) return;
    const apply = () => paper.style.setProperty('--paper-w', `${paper.clientWidth}px`);
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(apply);
    observer.observe(paper);
    return () => observer.disconnect();
  }, []);

  const seam = usePanelResize({
    open,
    width,
    min: TREE_MIN_WIDTH,
    // 白纸里给内容区至少留 380
    max: () => Math.min(TREE_MAX_WIDTH, (paperOf()?.clientWidth ?? Infinity) - 380),
    defaultWidth: TREE_DEFAULT_WIDTH,
    collapsedWidth: 0,
    onOpenChange: setOpen,
    onWidthChange: next => { setWidth(next); writeTreeWidth(next); },
    target: handle => paperOf() ?? handle.parentElement,
    apply: (el, px) => el.style.setProperty('--tree-w', `${px}px`),
  });

  // ⌘\ / Ctrl+\ 开合文件树（全局侧栏是 ⌘B）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key === '\\') {
        event.preventDefault();
        toggleTopicTreeOpen(rel);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rel]);

  return (
    <div ref={columnRef} className="relative flex shrink-0">
      {/* 树一直挂着，开合只动外层宽度（默认 264 = 托盘 248 + 左右各 8 ↔ 0），与全局侧栏同一个 200ms 缓出；
          宽度是白纸上的 --tree-w，拖那条缝时直接改它（拖动中白纸挂 data-resizing 关掉过渡）；收起后 inert，焦点和读屏都进不去。
          右边内容区宽度不随它变，这里动宽度只挪内容区的位置，不让正文重排 */}
      <div
        data-topic-tree=""
        inert={!open || undefined}
        className={cn(
          'flex min-h-0 shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none group-data-resizing/paper:transition-none',
          open ? 'w-(--tree-w)' : 'w-0',
        )}
      >
        <div className="flex min-h-0 w-(--tree-w) shrink-0 p-2">{children}</div>
      </div>
      {/* 树与内容之间那条缝：悬停出细线；拖动调宽、拖过头吸附收起，点一下收起 / 展开，双击回默认宽（键盘走树顶的按钮或 ⌘\）。
          放在树外面，收起后贴着白纸左边还能拖出来 */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        title={open ? t('tabs.resizeTreeHint') : t('tabs.expandTreeShortcut')}
        {...seam}
        className="absolute inset-y-2 -right-1 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:rounded-full after:transition-colors hover:after:bg-border active:after:bg-fg-4"
      />
    </div>
  );
});
