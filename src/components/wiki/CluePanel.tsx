/**
 * CluePanel — 输出页右侧的线索面板（输出 tab · 批 3）
 *
 * 写作时不断浮现「与我已经引用的内容相关、但还没引用」的页面：上半是一张能生长的图，
 * 下半是聚焦节点的邻居列表。已引用的节点实心，候选空心；点候选就往右再长一跳，
 * 走过的路径垫一层主色光晕。图与列表都不自己算关系，数据全在 cluePanelGraph（纯函数）。
 *
 * 焦点跟着光标走：光标所在段落引用了谁就聚焦谁，移到没有引用的段落则保持上一次的焦点
 * ——写着写着面板不会突然空掉。手动点过之后光标得先动到别的段落才重新接管，不然刚点开的
 * 线索会被光标一把拽回去。这一批不接 AI，浮现的完全是索引里的结构关系。
 */

import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Quote } from 'lucide-react';
import {
  buildClueGraph,
  citedRels,
  focusList,
  COL,
  NODE_H,
  NODE_W,
  type ClueNode,
  type ClueState,
} from '@/services/wiki/cluePanelGraph';
import { RELATION_KIND_LABEL, type RelationKind } from '@/services/wiki/localGraph';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { OpenPeek } from './peekContext';
import { cn } from '@/lib/utils';
import { EDGE_STYLE, OUTPUT_EDGE_STYLE, TYPE_META } from './wikiVisuals';

/** 图区宽度：面板 400 减掉外壳与卡片的内边距，坐标按它算（超出仍可滚） */
const GRAPH_W = 340;
const GRAPH_MIN_H = 160;
const GRAPH_MAX_H = 360;
/** 列表一次最多铺多少条，其余折进「还有 N 个」 */
const LIST_MAX = 30;

/** 类型色点：面板里要比别处大一号（顶部那排小点就是节点本身），所以不走 typeDotClass */
function dotClass(page: WikiPage, size: string): string {
  const meta = TYPE_META[page.type];
  return cn(size, 'shrink-0', meta.dot, meta.square ? 'rounded-[2px]' : 'rounded-full');
}

/** 面板自己的状态：图那部分交给 ClueState，再加一个手动点击时的光标快照 */
interface PanelState extends ClueState {
  cursorKey: string | null;
}

export function CluePanel({ outputRel, index, openRels, onOpenPage, onCite, onBrowse, cursorRels }: {
  outputRel: string;
  index: WikiIndex;
  /** 已在右侧开着预览栏的页面：标题变主色，与关系图同一套提示 */
  openRels?: Set<string>;
  onOpenPage: OpenPeek;
  /** 「引用」：在正文光标处插一个 `[[页面]]`（不带出处） */
  onCite: (page: WikiPage) => void;
  /** 空态里的「浏览知识库」：切到问题 tab */
  onBrowse: () => void;
  /** 正文光标所在段落里引用到的页面；空数组＝那一段没有引用 */
  cursorRels?: string[];
}) {
  // cursorKey：手动点击那一刻的光标快照，光标变成别的值之前不让它抢走焦点
  const [state, setState] = useState<PanelState>({ focus: null, grown: [], cursorKey: null });
  // 换一篇文档 = 换一套线索，手动聚焦与生长都不该跟过去
  useEffect(() => { setState({ focus: null, grown: [], cursorKey: null }); }, [outputRel]);

  const cited = useMemo(() => citedRels(index, outputRel), [index, outputRel]);
  const citedSet = useMemo(() => new Set(cited), [cited]);

  const cursorKey = (cursorRels ?? []).join(',');
  // 光标一挪窝快照就作废：从此又轮到光标说了算
  useEffect(() => {
    setState(s => (s.cursorKey !== null && s.cursorKey !== cursorKey ? { ...s, cursorKey: null } : s));
  }, [cursorKey]);
  // 手动焦点被删/被取消引用了就退回第一个已引用页
  const manual = state.focus && citedSet.has(state.focus) ? state.focus : (cited[0] ?? null);
  // 光标只在「点击之后又挪过窝」时说了算；挪到没有引用的段落则维持原焦点，不清空
  const followed = state.cursorKey === cursorKey
    ? undefined
    : cursorRels?.find(rel => citedSet.has(rel));
  const focus = followed ?? manual;

  const graph = useMemo(
    () => buildClueGraph(index, cited, { focus, grown: state.grown }, { w: GRAPH_W }, outputRel),
    [index, cited, focus, state.grown, outputRel],
  );
  const list = useMemo(
    () => focusList(index, focus, citedSet, outputRel),
    [index, focus, citedSet, outputRel],
  );
  const focusPage = focus ? index.byRel.get(focus) : undefined;

  const setFocus = (rel: string) => setState({ focus: rel, grown: [], cursorKey });

  // 收起一个节点 = 连它长出来的那一支一起收：重算到没有掉出图的生长节点为止
  const toggleGrown = (rel: string) => setState(s => {
    if (!s.grown.includes(rel)) return { ...s, grown: [...s.grown, rel] };
    let grown = s.grown.filter(r => r !== rel);
    for (;;) {
      const placed = new Set(
        buildClueGraph(index, cited, { focus, grown }, { w: GRAPH_W }, outputRel)
          .nodes.map(n => n.page.rel),
      );
      const next = grown.filter(r => placed.has(r));
      if (next.length === grown.length) return { ...s, grown };
      grown = next;
    }
  });

  return (
    <div className="w-full max-w-[400px] rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold">线索</span>
        <span className="text-[11px] text-muted-foreground tabular-nums">已引用 {cited.length}</span>
      </div>

      {cited.length === 0 ? (
        <EmptyState onBrowse={onBrowse} />
      ) : (
        <>
          <CitedRow
            cited={cited}
            index={index}
            focus={focus}
            onSelect={setFocus}
          />
          <ClueCanvas
            graph={graph}
            openRels={openRels}
            onFocus={setFocus}
            onToggleGrown={toggleGrown}
            onOpenPage={onOpenPage}
            onCite={onCite}
          />
          <FocusList
            title={focusPage?.title ?? ''}
            items={list}
            openRels={openRels}
            onOpenPage={onOpenPage}
            onCite={onCite}
          />
        </>
      )}
    </div>
  );
}

/** 一篇都还没引用：说清楚线索从哪来，再给一个起步的去处 */
function EmptyState({ onBrowse }: { onBrowse: () => void }) {
  return (
    <div className="mt-3 flex flex-col items-center gap-2 px-3 py-8 text-center">
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        粘贴或链接一个页面后，这里会浮现与它相关的线索
      </p>
      <p className="text-[11px] leading-relaxed text-muted-foreground/70">
        在任意页面选中文字复制，粘贴到正文即可带出处
      </p>
      <button
        onClick={onBrowse}
        className="mt-1 h-7 px-3 rounded-lg border border-border text-[12px] text-foreground/80 hover:border-primary/40 hover:text-primary transition-colors"
      >
        浏览知识库
      </button>
    </div>
  );
}

/** 已引用的那一排：一页一个色点，点谁就聚焦谁。多了横向滚，不换行占高度 */
function CitedRow({ cited, index, focus, onSelect }: {
  cited: string[];
  index: WikiIndex;
  focus: string | null;
  onSelect: (rel: string) => void;
}) {
  return (
    <div className="mt-2.5 flex items-start gap-2.5 overflow-x-auto pb-1">
      {cited.map(rel => {
        const page = index.byRel.get(rel);
        if (!page) return null;
        return (
          <button
            key={rel}
            onClick={() => onSelect(rel)}
            title={page.title}
            className="shrink-0 w-[52px] flex flex-col items-center gap-1"
          >
            <span
              className={cn(
                dotClass(page, 'w-3.5 h-3.5'),
                focus === rel && 'ring-2 ring-primary/40 ring-offset-1 ring-offset-card',
              )}
            />
            <span className="w-full truncate text-center text-[10px] leading-none text-muted-foreground">
              {page.title.slice(0, 6)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ── 图区：绝对定位的节点 + SVG 连线 ───────────────────────────────────────

function ClueCanvas({ graph, openRels, onFocus, onToggleGrown, onOpenPage, onCite }: {
  graph: ReturnType<typeof buildClueGraph>;
  openRels?: Set<string>;
  onFocus: (rel: string) => void;
  onToggleGrown: (rel: string) => void;
  onOpenPage: OpenPeek;
  onCite: (page: WikiPage) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const byRel = useMemo(
    () => new Map(graph.nodes.map(n => [n.page.rel, n] as const)),
    [graph.nodes],
  );
  const height = Math.max(graph.height, GRAPH_MIN_H);

  return (
    <div
      data-testid="clue-graph"
      className="mt-2 overflow-auto"
      style={{ maxHeight: GRAPH_MAX_H }}
    >
      <div className="relative" style={{ height, minWidth: GRAPH_W }}>
        <svg
          width={GRAPH_W}
          height={height}
          className="absolute inset-0 pointer-events-none"
          aria-hidden="true"
          data-testid="clue-graph-edges"
        >
          {graph.edges.map(edge => {
            const from = byRel.get(edge.from);
            const to = byRel.get(edge.to);
            if (!from || !to) return null;
            const d = edgePath(from, to);
            const isOutput = from.page.type === 'output' || to.page.type === 'output';
            const style = isOutput ? OUTPUT_EDGE_STYLE : EDGE_STYLE[edge.kind];
            return (
              <g key={`${edge.from}->${edge.to}`}>
                {/* 走过的路径垫一层主色光晕，线型本身照旧 */}
                {edge.onPath && (
                  <path d={d} fill="none" style={{ stroke: 'var(--primary)', strokeWidth: 6, opacity: 0.18 }} />
                )}
                <path
                  d={d}
                  fill="none"
                  style={{ stroke: style.stroke, strokeWidth: style.width, strokeDasharray: style.dash }}
                />
              </g>
            );
          })}
        </svg>
        {graph.nodes.map(node => (
          <ClueNodeBox
            key={node.page.rel}
            node={node}
            opened={openRels?.has(node.page.rel) ?? false}
            hovered={hovered === node.page.rel}
            onHover={setHovered}
            onClick={() => (node.cited ? onFocus(node.page.rel) : onToggleGrown(node.page.rel))}
            onOpenPage={onOpenPage}
            onCite={onCite}
          />
        ))}
      </div>
    </div>
  );
}

/** 父节点右边缘 → 子节点左边缘的三次贝塞尔，控制点各偏半列，线才不打直角 */
function edgePath(from: ClueNode, to: ClueNode): string {
  const x0 = from.x + NODE_W;
  const y0 = from.y + NODE_H / 2;
  const x1 = to.x;
  const y1 = to.y + NODE_H / 2;
  const bow = COL / 2;
  return `M${x0},${y0} C${x0 + bow},${y0} ${x1 - bow},${y1} ${x1},${y1}`;
}

function ClueNodeBox({ node, opened, hovered, onHover, onClick, onOpenPage, onCite }: {
  node: ClueNode;
  opened: boolean;
  hovered: boolean;
  onHover: (rel: string | null) => void;
  onClick: () => void;
  onOpenPage: OpenPeek;
  onCite: (page: WikiPage) => void;
}) {
  return (
    // 悬停按钮是节点的兄弟不是子元素：button 里不能再套 button
    <div
      data-clue-node={node.page.rel}
      style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H }}
      className="absolute"
      onMouseEnter={() => onHover(node.page.rel)}
      onMouseLeave={() => onHover(null)}
    >
      <button
        onClick={onClick}
        onDoubleClick={() => onOpenPage(node.page.rel)}
        title={node.page.title}
        className={cn(
          'w-full h-full flex items-center gap-1.5 px-2 rounded-lg border text-[11px] transition-colors',
          node.cited
            ? 'border-border bg-card text-foreground/80'
            : 'border-dashed border-border/80 bg-transparent text-foreground/70',
          !node.cited && node.expanded && 'border-solid border-primary/40',
          node.focused && 'ring-2 ring-primary/40',
          opened && 'text-primary',
        )}
      >
        <span className={dotClass(node.page, 'w-1.5 h-1.5')} />
        <span className="flex-1 min-w-0 truncate text-left">{node.page.title}</span>
      </button>
      {hovered && (
        <span className="absolute -top-2 right-0 z-10 flex items-center gap-0.5">
          <IconAction label="引用" onClick={() => onCite(node.page)}>
            <Quote className="h-2.5 w-2.5" />
          </IconAction>
          <IconAction label="打开" onClick={() => onOpenPage(node.page.rel)}>
            <ExternalLink className="h-2.5 w-2.5" />
          </IconAction>
        </span>
      )}
    </div>
  );
}

function IconAction({ label, onClick, children }: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className="w-4 h-4 flex items-center justify-center rounded border border-border bg-card text-muted-foreground shadow-sm hover:text-primary hover:border-primary/40 transition-colors"
    >
      {children}
    </button>
  );
}

// ── 列表：聚焦节点的全部邻居 ─────────────────────────────────────────────

function FocusList({ title, items, openRels, onOpenPage, onCite }: {
  title: string;
  items: ReturnType<typeof focusList>;
  openRels?: Set<string>;
  onOpenPage: OpenPeek;
  onCite: (page: WikiPage) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // 换焦点就收回去：上一次展开的是别人的邻居
  useEffect(() => { setExpanded(false); }, [title]);
  const shown = expanded ? items : items.slice(0, LIST_MAX);
  const rest = items.length - shown.length;

  return (
    <div className="mt-3 border-t border-border pt-2.5">
      <div className="text-[11px] text-muted-foreground">{title} 的关联</div>
      {items.length === 0 ? (
        <div className="py-4 text-center text-[12px] text-muted-foreground/70">这一页还没有关联页面</div>
      ) : (
        <div className="mt-1.5 flex flex-col">
          {shown.map(item => (
            <div key={item.page.rel} className="group flex flex-col gap-0.5 rounded-lg px-1.5 py-1.5 hover:bg-muted/40">
              <div className="flex items-center gap-1.5">
                <span className={dotClass(item.page, 'w-1.5 h-1.5')} />
                <button
                  onClick={() => onOpenPage(item.page.rel)}
                  title={item.page.rel}
                  className={cn(
                    'min-w-0 flex-1 truncate text-left text-[12px] hover:underline',
                    openRels?.has(item.page.rel) ? 'text-primary' : 'text-foreground/85',
                  )}
                >
                  {item.page.title}
                </button>
                <KindChip kind={item.kind} />
                {item.cited && (
                  <span className="shrink-0 text-[10px] text-muted-foreground/70">已引用</span>
                )}
                <button
                  onClick={() => onCite(item.page)}
                  aria-label={`引用 ${item.page.title}`}
                  className="shrink-0 opacity-0 group-hover:opacity-100 h-4 px-1 rounded border border-border text-[10px] text-muted-foreground hover:text-primary hover:border-primary/40 transition-colors"
                >
                  引用
                </button>
              </div>
              {item.page.summary && (
                <div className="pl-3 truncate text-[11px] text-muted-foreground">{item.page.summary}</div>
              )}
            </div>
          ))}
          {rest > 0 && (
            <button
              onClick={() => setExpanded(true)}
              className="mt-1 h-6 rounded-lg border border-dashed border-border text-[11px] text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors"
            >
              还有 {rest} 个
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 关系 chip：只有冲突上色，别的都是灰字——列表里唯一的色块才抓得住眼睛 */
function KindChip({ kind }: { kind: RelationKind }) {
  return (
    <span
      className={cn(
        'shrink-0 text-[10px] leading-none',
        kind === 'conflict'
          ? 'rounded px-1 py-0.5 bg-danger/10 text-danger'
          : 'text-muted-foreground/70',
      )}
    >
      {RELATION_KIND_LABEL[kind]}
    </span>
  );
}
