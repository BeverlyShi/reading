/**
 * viewportWindow — 大页面的编辑器视窗化：只让视野附近的顶层块参与排版
 *
 * 为什么：200 节的页面有一千多个顶层块。content-visibility:auto 只省掉块**里面**的排版与绘制，
 * 每个顶层块自己的盒子还在——每打一个字，浏览器都要把这一千多个盒子重新排一遍位置、命中测试走一遍、
 * content-visibility 的可见性观察也要逐个算一遍（实测 4 核云端机器每键约 7ms，只留视野附近的块后降到 2ms 上下）。
 * 根上的办法是让离视野远的块干脆不生成盒子（display:none），它们的高度用量过的值（没量过的按同类块的均值）
 * 拼成一段外边距占着，滚动条长度与滚动位置因此基本不变。
 *
 * 怎么做：
 * - DOM 一个不少：ProseMirror 的文档、DOM、选区、复制粘贴都和平时一样，只是远处的块在样式上 display:none。
 *   不动块元素本身的属性（ProseMirror 会把块上的属性改动当成用户改了正文去重读），而是每只编辑器一张
 *   样式表，按「第几个子元素」写规则：窗口外的隐藏，每段可见区前面那块用 margin-top 补上被藏掉的高度，
 *   最后一段之后的用根上的 padding-bottom 补。
 * - 窗口 = 视野上下各一屏半（MARGIN_SCREENS）。滚到离窗口边缘不足半屏才重算（rAF 合并）；打字不重算。
 * - 选区两端所在的块永远可见（光标落在隐藏块里浏览器就没法画光标、也没法往里输入）：选区挪到窗口外时
 *   当场（ProseMirror 滚到选区之前）把那一块加进来，随后滚动再把窗口挪过去。
 * - 顶层块数一变（回车、粘贴、分帧续装正文）按块元素的身份把可见段挪到新下标，新进来的块默认是藏着的，
 *   所以大页面分帧装正文时，视野外的那些段只花建 DOM 的钱，不花样式和排版。
 * - 要看远处某一块的位置或滚过去的地方（目录高亮与跳转、定位到某段）用 viewportWindowOf(el) 拿句柄：
 *   virtualTop 给出估算的位置，reveal 先把那一块放进窗口再滚。页内查找（FindInPage）开着时整体暂停视窗化，
 *   否则藏起来的字搜不到。
 *
 * 顶层块少于 MIN_BLOCKS、正文里有靠左/靠右浮动的模块、批注态（ReviewMargin 要量每一处改动的位置）、
 * 没有布局的环境（jsdom）一律不启用，一切照旧。
 */

import { Extension } from '@tiptap/react';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { liveReviewKey } from './reviewLive';

/** 顶层块少于这么多不启用：小页面排版本来就便宜 */
export const MIN_BLOCKS = 150;
/** 视野上下各留几屏 */
const MARGIN_SCREENS = 1.5;
/** 视野离窗口边缘不足这么多屏才重算 */
const SLACK_SCREENS = 0.5;
/** 没量过、也没有同类块可参照时，一个块按多高估 */
const DEFAULT_STEP = 48;
/** 第一次装正文、还什么都没量过时，先放出前面这么多屏 */
const FIRST_SCREENS = 2.5;

/** 闭区间 [起, 止]，按块下标 */
export type Run = [number, number];

/** 合并重叠或相邻的段，按起点排好 */
export function mergeRuns(runs: Run[]): Run[] {
  const sorted = runs.filter(([a, b]) => b >= a).sort((x, y) => x[0] - y[0]);
  const out: Run[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function inRuns(runs: readonly Run[], index: number): boolean {
  return runs.some(([a, b]) => index >= a && index <= b);
}

/**
 * 按块高（heights[i] = 第 i 块顶端到下一块顶端的距离）算出与 [from, to] 相交的块的下标范围；
 * 位置以第 0 块顶端为 0。找不到（文档为空）返回 null
 */
export function blocksInRange(heights: readonly number[], from: number, to: number): Run | null {
  if (!heights.length) return null;
  let y = 0;
  let lo = -1;
  let hi = -1;
  for (let i = 0; i < heights.length; i++) {
    const bottom = y + heights[i];
    if (lo === -1 && bottom >= from) lo = i;
    if (y <= to) hi = i;
    else break;
    y = bottom;
  }
  if (lo === -1) lo = heights.length - 1;
  if (hi < lo) hi = lo;
  return [lo, hi];
}

/**
 * 样式表正文。domIndex[i] 是第 i 块在根元素子元素里排第几（从 1 数，挂件也算在里面）；
 * gaps[k] 是第 k 段前面被藏掉的总高；tail 是最后一段之后被藏掉的总高
 */
export function windowCss(scope: string, runs: readonly Run[], domIndex: readonly number[], gaps: readonly number[], tail: number): string {
  if (!runs.length) return '';
  const keep = runs.map(([a, b]) => (a === b ? `:nth-child(${domIndex[a]})` : `:nth-child(n+${domIndex[a]}):nth-child(-n+${domIndex[b]})`));
  const rules = [`${scope} > :not(.ProseMirror-widget):not(${keep.join(', ')}) { display: none !important; }`];
  runs.forEach(([a], k) => {
    if (gaps[k] > 0) rules.push(`${scope} > :nth-child(${domIndex[a]}) { margin-top: ${Math.round(gaps[k])}px !important; }`);
  });
  if (tail > 0) rules.push(`${scope} { padding-bottom: ${Math.round(tail)}px !important; }`);
  return rules.join('\n');
}

// ── 全局：页内查找时整体暂停 ─────────────────────────────────────────────

const instances = new Set<ViewportWindow>();
let suspended = 0;

/** 暂停所有编辑器的视窗化（全部块都显示出来），返回恢复函数。页内查找开着时用 */
export function suspendViewportWindows(): () => void {
  suspended += 1;
  for (const instance of instances) instance.refresh();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    suspended -= 1;
    for (const instance of instances) instance.refresh();
  };
}

const byRoot = new WeakMap<Element, ViewportWindow>();

export interface ViewportWindowHandle {
  /** el（某个顶层块或它里面的元素）顶端在视口里的位置；块被藏着时是估算值 */
  virtualTop: (el: Element) => number;
  /** 把 el 所在的块（连同前后几块）放进窗口，之后量它的位置、往它滚都是准的 */
  reveal: (el: Element) => void;
}

/** el 所在编辑器的视窗句柄；没启用视窗化就是 null（照常用 getBoundingClientRect / scrollIntoView） */
export function viewportWindowOf(el: Element | null | undefined): ViewportWindowHandle | null {
  const root = el?.closest('.ProseMirror');
  const instance = root ? byRoot.get(root) : undefined;
  return instance && instance.active ? instance : null;
}

let layoutChecked: boolean | null = null;
/** 没有布局的环境（jsdom）量不出东西，视窗化不启用（只判一次） */
function layoutAvailable(): boolean {
  if (layoutChecked !== null) return layoutChecked;
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || /jsdom/i.test(navigator.userAgent)) layoutChecked = false;
  else layoutChecked = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:not(:nth-child(1), :nth-child(2)))');
  return layoutChecked;
}

let nextId = 1;

function findScroller(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

/** 选区两端落在第几个顶层块（文末那一侧夹到最后一块） */
function selectionBlocks(state: EditorState): number[] {
  const { $anchor, $head } = state.selection;
  const last = state.doc.childCount - 1;
  return [...new Set([$anchor.index(0), $head.index(0)].map(i => Math.max(0, Math.min(last, i))))];
}

class ViewportWindow implements ViewportWindowHandle {
  private readonly id = String(nextId++);
  private readonly scope: string;
  private style: HTMLStyleElement | null = null;
  private css = '';
  /** 顶层块元素（不含挂件），与文档顶层节点一一对应 */
  private blocks: HTMLElement[] = [];
  /** 第 i 块在根的子元素里排第几（从 1 数） */
  private domIndex: number[] = [];
  /** 当前可见段（块下标） */
  private runs: Run[] = [];
  /** 每段首尾块的元素：顶层块数变了按身份把段挪到新下标 */
  private runEls: Array<[HTMLElement, HTMLElement]> = [];
  /** 量过的块高（到下一块顶端的距离，含折叠后的外边距）；宽度一变全部作废 */
  private steps = new WeakMap<Element, number>();
  /** 同类块（按标签名）的平均高度，给没量过的块估 */
  private typeAvg = new Map<string, { sum: number; n: number }>();
  private scroller: HTMLElement | null = null;
  private scrollerWidth = 0;
  private resizeObserver: ResizeObserver | null = null;
  private frame = 0;
  private childCount = -1;
  active = false;

  /** 挂着它的插件视图数（见 release） */
  private holds = 1;

  constructor(readonly view: EditorView) {
    this.scope = `.ProseMirror[data-vwin="${this.id}"]`;
    instances.add(this);
    byRoot.set(view.dom, this);
    this.refresh();
  }

  /**
   * 插件组一变（注册 / 注销插件，比如气泡菜单挂上），ProseMirror 会拆掉全部插件视图、当场重建。
   * 拆的时候先不撤窗口，同一个 view 的新插件视图接着用这一份：撤了再重建等于整篇先全显示、再量一遍，
   * 200 节的页面要两次整页样式计算加排版（100ms 以上）。没人接手（编辑器真销毁了）才在微任务里收摊。
   */
  adopt(): this {
    this.holds += 1;
    const { state } = this.view;
    if (!this.active || !this.shouldRun(state)) this.refresh();
    else {
      // 重建所在的那次更新里文档可能也变了：照 update 的路子补一遍
      if (state.doc.childCount !== this.childCount) this.remap();
      this.keepSelectionVisible();
      this.schedule();
    }
    return this;
  }

  release(): void {
    this.holds -= 1;
    queueMicrotask(() => { if (this.holds === 0) this.destroy(); });
  }

  destroy(): void {
    instances.delete(this);
    byRoot.delete(this.view.dom);
    window.cancelAnimationFrame(this.frame);
    this.detachScroller();
    this.deactivate();
  }

  /** ProseMirror 更新完 DOM、滚到选区之前调（插件视图的 update） */
  update(prev: EditorState): void {
    const { state } = this.view;
    if (!this.shouldRun(state)) { this.deactivate(); return; }
    const structureChanged = state.doc.childCount !== this.childCount;
    if (!this.active) {
      this.activate();
      this.schedule();
      return;
    }
    if (structureChanged) {
      this.remap();
      this.schedule();
    }
    if (state.selection !== prev.selection || structureChanged) this.keepSelectionVisible();
  }

  /** 启停条件变了（查找框开合、批注态开合）：照现在的状态重来 */
  refresh(): void {
    if (!this.shouldRun(this.view.state)) { this.deactivate(); return; }
    if (this.active) { this.schedule(); return; }
    // 从「全部显示」（查找框刚关、批注态刚收）回来：整篇都排着版，直接按视野现算窗口，
    // 以视野顶上那一块为锚，切完视野里还是同一处
    this.refreshBlocks();
    if (this.blocks.length !== this.view.state.doc.childCount) return;
    this.active = true;
    this.view.dom.setAttribute('data-vwin', this.id);
    this.recompute(true);
    if (!this.runs.length) this.activate();
  }

  private shouldRun(state: EditorState): boolean {
    if (suspended > 0 || !layoutAvailable() || state.doc.childCount < MIN_BLOCKS) return false;
    // 批注态要量每一处改动的位置；浮动模块的绕排依赖前后的块
    if (liveReviewKey.getState(state)?.config) return false;
    if (this.view.dom.hasAttribute('data-floats')) return false;
    return true;
  }

  private activate(): void {
    this.active = true;
    this.refreshBlocks();
    if (this.blocks.length !== this.view.state.doc.childCount) { this.active = false; return; }
    this.view.dom.setAttribute('data-vwin', this.id);
    // 第一次：什么都没量过，按估算放出前面几屏（不读任何布局，免得逼浏览器把整篇先排一遍）
    const screen = window.innerHeight || 800;
    const heights = this.blocks.map(el => this.estimate(el));
    const first = blocksInRange(heights, 0, screen * FIRST_SCREENS) ?? [0, 0];
    this.setRuns([first]);
    this.keepSelectionVisible();
  }

  private deactivate(): void {
    if (!this.active && !this.style) return;
    this.active = false;
    this.runs = [];
    this.runEls = [];
    this.view.dom.removeAttribute('data-vwin');
    this.style?.remove();
    this.style = null;
    this.css = '';
  }

  private refreshBlocks(): void {
    const blocks: HTMLElement[] = [];
    const domIndex: number[] = [];
    const children = this.view.dom.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as HTMLElement;
      if (child.classList.contains('ProseMirror-widget')) continue;
      blocks.push(child);
      domIndex.push(i + 1);
    }
    this.blocks = blocks;
    this.domIndex = domIndex;
    this.childCount = this.view.state.doc.childCount;
  }

  private estimate(el: Element): number {
    const measured = this.steps.get(el);
    if (measured !== undefined) return measured;
    const avg = this.typeAvg.get(el.tagName);
    return avg && avg.n > 0 ? avg.sum / avg.n : DEFAULT_STEP;
  }

  private heights(): number[] {
    return this.blocks.map(el => this.estimate(el));
  }

  /** 顶层块数变了：按段首尾块的身份找新下标；首尾块没了就按原下标夹住 */
  private remap(): void {
    const old = this.runs;
    const oldEls = this.runEls;
    this.refreshBlocks();
    const at = new Map<Element, number>();
    this.blocks.forEach((el, i) => at.set(el, i));
    const last = this.blocks.length - 1;
    const runs = old.map(([a, b], k): Run => {
      const [first, end] = oldEls[k] ?? [];
      const na = (first && at.get(first)) ?? Math.min(a, last);
      const nb = (end && at.get(end)) ?? Math.min(b, last);
      return [Math.max(0, Math.min(na, last)), Math.max(0, Math.min(Math.max(na, nb), last))];
    });
    this.setRuns(runs);
  }

  /** 选区两端的块不在窗口里：当场加进来（光标得画得出来、字得输得进去） */
  private keepSelectionVisible(): void {
    if (!this.blocks.length) return;
    const missing = selectionBlocks(this.view.state).filter(i => !inRuns(this.runs, i));
    if (!missing.length) return;
    const last = this.blocks.length - 1;
    this.setRuns([...this.runs, ...missing.map((i): Run => [Math.max(0, i - 1), Math.min(last, i + 1)])]);
    this.schedule();
  }

  /** 写样式表：段前缺口与尾部都按块高（量过的或估的）补上 */
  private setRuns(runs: Run[]): void {
    const merged = mergeRuns(runs.map(([a, b]): Run => [Math.max(0, a), Math.min(this.blocks.length - 1, b)]));
    this.runs = merged;
    this.runEls = merged.map(([a, b]) => [this.blocks[a], this.blocks[b]]);
    const heights = this.heights();
    const gaps: number[] = [];
    let prevEnd = -1;
    for (const [a, b] of merged) {
      let gap = 0;
      for (let i = prevEnd + 1; i < a; i++) gap += heights[i];
      // 不是第一段：前一块自己的那份间距（含外边距）已经算在它的块高里，被换掉的是这一块本来的上边距，
      // 量不到就按 0 算，差个十几像素，滚过去时浏览器的滚动锚定会兜住
      gaps.push(gap);
      prevEnd = b;
    }
    let tail = 0;
    for (let i = prevEnd + 1; i < heights.length; i++) tail += heights[i];
    this.writeCss(windowCss(this.scope, merged, this.domIndex, gaps, tail));
  }

  private writeCss(css: string): void {
    if (css === this.css) return;
    this.css = css;
    if (!this.style) {
      this.style = document.createElement('style');
      this.style.dataset.viewportWindow = this.id;
      document.head.appendChild(this.style);
    }
    this.style.textContent = css;
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      this.recompute();
    });
  }

  private attachScroller(): HTMLElement | null {
    if (this.scroller?.isConnected && this.scroller.contains(this.view.dom)) return this.scroller;
    this.detachScroller();
    const scroller = findScroller(this.view.dom);
    if (!scroller) return null;
    this.scroller = scroller;
    this.scrollerWidth = scroller.clientWidth;
    scroller.addEventListener('scroll', this.onScroll, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.schedule());
      this.resizeObserver.observe(scroller);
    }
    return scroller;
  }

  private detachScroller(): void {
    this.scroller?.removeEventListener('scroll', this.onScroll);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.scroller = null;
  }

  private onScroll = () => {
    if (this.active) this.schedule();
  };

  /** 视野（视口坐标）；滚动容器被藏着（不是当前标签）时为 null */
  private viewport(): { top: number; bottom: number; height: number } | null {
    const scroller = this.attachScroller();
    if (!scroller) return null;
    // 藏在后面的标签（content-visibility: hidden，见 WikiPageShell）：一量尺寸就逼浏览器把整个藏着的标签排一遍版
    if (typeof scroller.checkVisibility === 'function' && !scroller.checkVisibility()) return null;
    const height = scroller.clientHeight;
    if (height === 0) return null;
    const top = scroller.getBoundingClientRect().top + scroller.clientTop;
    return { top, bottom: top + height, height };
  }

  /** 量视野附近（上下各半屏，content-visibility 在这个范围里已经按真实内容排过）的可见块 */
  private measure(top: number, bottom: number): void {
    for (const [a, b] of this.runs) {
      let prevTop: number | null = null;
      for (let i = a; i <= b; i++) {
        const t = this.blocks[i].getBoundingClientRect().top;
        if (prevTop !== null && t >= top && prevTop <= bottom) this.record(this.blocks[i - 1], t - prevTop);
        prevTop = t;
      }
    }
  }

  private record(el: HTMLElement, step: number): void {
    if (!(step >= 0)) return;
    const old = this.steps.get(el);
    this.steps.set(el, step);
    const avg = this.typeAvg.get(el.tagName) ?? { sum: 0, n: 0 };
    if (old === undefined) { avg.sum += step; avg.n += 1; } else avg.sum += step - old;
    this.typeAvg.set(el.tagName, avg);
  }

  /** 某一块顶端在视口里的位置：可见就量，藏着就从最近的可见块按块高推 */
  private blockTop(index: number, heights?: number[]): number {
    if (inRuns(this.runs, index)) return this.blocks[index].getBoundingClientRect().top;
    const hs = heights ?? this.heights();
    // 参照块：离它最近的那一段的端点
    let ref = this.runs[0][0];
    let best = Infinity;
    for (const [a, b] of this.runs) {
      for (const candidate of [a, b]) {
        const d = Math.abs(candidate - index);
        if (d < best) { best = d; ref = candidate; }
      }
    }
    let y = this.blocks[ref].getBoundingClientRect().top;
    if (index > ref) for (let i = ref; i < index; i++) y += hs[i];
    else for (let i = index; i < ref; i++) y -= hs[i];
    return y;
  }

  /**
   * 视野顶上那一块（正在显示的块里第一个底边越过视野上沿的）与它顶端离视野上沿多远。
   * 窗口挪动以它为锚：先在它上下按块高铺窗口，写完样式再把它挪回原来的位置——估的块高再不准，视野里也不跳
   */
  private findAnchor(vp: { top: number; bottom: number }): { index: number; offset: number } | null {
    const shown: number[] = [];
    if (this.runs.length) for (const [a, b] of this.runs) for (let i = a; i <= b; i++) shown.push(i);
    let lo = 0;
    let hi = (this.runs.length ? shown.length : this.blocks.length) - 1;
    const at = (k: number) => (this.runs.length ? shown[k] : k);
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.blocks[at(mid)].getBoundingClientRect().bottom > vp.top) { found = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (found === -1) return null;
    const index = at(found);
    const top = this.blocks[index].getBoundingClientRect().top;
    // 视野落在两段之间的空当里（拖滚动条一下跳远了）：这块不在视野里，不算锚
    if (top > vp.bottom) return null;
    return { index, offset: top - vp.top };
  }

  /** all = 现在整篇都在排版（刚从全部显示回来）：一定按视野重算，不看滞后 */
  private recompute(all = false): void {
    if (!this.active) return;
    if (this.blocks.length !== this.view.state.doc.childCount || !this.blocks[0]?.isConnected) this.refreshBlocks();
    if (this.blocks.length !== this.view.state.doc.childCount) { this.deactivate(); return; }
    const vp = this.viewport();
    if (!vp) return;
    if (this.scroller && this.scroller.clientWidth !== this.scrollerWidth) {
      // 宽度变了，量过的高度全部作废
      this.scrollerWidth = this.scroller.clientWidth;
      this.steps = new WeakMap();
      this.typeAvg.clear();
    }
    if (!all) this.measure(vp.top - vp.height * SLACK_SCREENS, vp.bottom + vp.height * SLACK_SCREENS);
    const heights = this.heights();
    // 视野还在主段里、离两头都超过半屏：不用挪
    const main = all ? null : this.mainRun(vp, heights);
    if (main && this.runs.length === 1) {
      const [a, b] = main;
      const winTop = this.blocks[a].getBoundingClientRect().top;
      const winBottom = this.blocks[b].getBoundingClientRect().top + heights[b];
      const slack = vp.height * SLACK_SCREENS;
      const atStart = a === 0 && winTop <= vp.top;
      const atEnd = b === this.blocks.length - 1 && winBottom >= vp.bottom;
      if ((atStart || winTop <= vp.top - slack) && (atEnd || winBottom >= vp.bottom + slack)) return;
    }
    const margin = vp.height * MARGIN_SCREENS;
    const last = this.blocks.length - 1;
    const anchor = this.findAnchor(vp);
    let range: Run;
    if (anchor) {
      // 从锚往上、往下按块高各铺出一屏半
      let lo = anchor.index;
      let y = anchor.offset;
      while (lo > 0 && y > -margin) { lo -= 1; y -= heights[lo]; }
      let hi = anchor.index;
      let bottom = anchor.offset + heights[anchor.index];
      while (hi < last && bottom < vp.height + margin) { hi += 1; bottom += heights[hi]; }
      range = [lo, hi];
    } else {
      // 视野里一块正在显示的都没有：以一块可见块的真实位置推出第 0 块顶端，再按块高找
      const ref = this.runs[0]?.[0] ?? 0;
      let origin = this.blocks[ref].getBoundingClientRect().top;
      for (let i = 0; i < ref; i++) origin -= heights[i];
      const found = blocksInRange(heights, vp.top - margin - origin, vp.bottom + margin - origin);
      if (!found) return;
      range = found;
    }
    const keep = selectionBlocks(this.view.state).map((i): Run => [Math.max(0, i - 1), Math.min(last, i + 1)]);
    this.setRuns([range, ...keep]);
    if (anchor && this.scroller) {
      const drift = this.blocks[anchor.index].getBoundingClientRect().top - (vp.top + anchor.offset);
      if (Math.abs(drift) > 0.5) this.scroller.scrollTop += drift;
    }
  }

  /** 与视野相交的那一段（没有就 null） */
  private mainRun(vp: { top: number; bottom: number }, heights: number[]): Run | null {
    for (const run of this.runs) {
      const top = this.blocks[run[0]].getBoundingClientRect().top;
      const bottom = this.blocks[run[1]].getBoundingClientRect().top + heights[run[1]];
      if (bottom >= vp.top && top <= vp.bottom) return run;
    }
    return null;
  }

  private indexOf(el: Element): number {
    let node: Element | null = el;
    while (node && node.parentElement !== this.view.dom) node = node.parentElement;
    return node ? this.blocks.indexOf(node as HTMLElement) : -1;
  }

  virtualTop = (el: Element): number => {
    const index = this.active ? this.indexOf(el) : -1;
    if (index === -1 || inRuns(this.runs, index)) return el.getBoundingClientRect().top;
    return this.blockTop(index);
  };

  reveal = (el: Element): void => {
    if (!this.active) return;
    const index = this.indexOf(el);
    if (index === -1 || inRuns(this.runs, index)) return;
    const last = this.blocks.length - 1;
    // 往下多放几块：滚过去之后视野里马上有东西，不等下一帧重算
    this.setRuns([...this.runs, [Math.max(0, index - 2), Math.min(last, index + 12)]]);
    this.schedule();
  };
}

const viewportWindowKey = new PluginKey('viewportWindow');

/** 文首 / 文末：块被藏着时浏览器自己的「移到文档开头 / 结尾」只会落到窗口边上，这里按文档来 */
function jumpTo(view: EditorView, end: boolean, extend: boolean): boolean {
  const instance = byRoot.get(view.dom);
  if (!instance?.active) return false;
  const { state } = view;
  const target = end ? Selection.atEnd(state.doc) : Selection.atStart(state.doc);
  const selection = extend ? TextSelection.between(state.selection.$anchor, target.$head) : target;
  view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  return true;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export const ViewportWindowExtension = Extension.create({
  name: 'viewportWindow',
  addKeyboardShortcuts() {
    const view = () => this.editor.view;
    const keys: Record<string, () => boolean> = {
      'Mod-Home': () => jumpTo(view(), false, false),
      'Mod-End': () => jumpTo(view(), true, false),
      'Shift-Mod-Home': () => jumpTo(view(), false, true),
      'Shift-Mod-End': () => jumpTo(view(), true, true),
    };
    if (isMac) {
      keys['Mod-ArrowUp'] = () => jumpTo(view(), false, false);
      keys['Mod-ArrowDown'] = () => jumpTo(view(), true, false);
      keys['Shift-Mod-ArrowUp'] = () => jumpTo(view(), false, true);
      keys['Shift-Mod-ArrowDown'] = () => jumpTo(view(), true, true);
    }
    return keys;
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: viewportWindowKey,
      view: view => {
        const parked = byRoot.get(view.dom);
        const instance = parked && parked.view === view ? parked.adopt() : new ViewportWindow(view);
        return {
          update: (_view, prev) => instance.update(prev),
          destroy: () => instance.release(),
        };
      },
    })];
  },
});
