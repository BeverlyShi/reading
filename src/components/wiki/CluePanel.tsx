/**
 * CluePanel — 输出页右侧的线索面板 · 星图（输出 tab · 批 4）
 *
 * 写作时不断浮现「与我已经引用的内容相关、但还没引用」的页面：本篇在圆心，已引用的页面围一圈，
 * 点其中一个，它的邻居再围一圈——一次只展开一条支线。选中谁，下面那张「回忆卡」就讲谁：
 * 类型、引没引、摘要、被引的那一段原话、关系列表，不打开页面也想得起里面有什么。
 *
 * 「以它为中心」把某页推进面包屑，圆心换人，图接着长；面包屑点回去就退回上一级。
 * 图数据与坐标全在 cluePanelGraph（纯函数）算，这里只摆节点、接点击。
 *
 * 焦点跟着光标走：光标所在段落引用了谁就选中谁，移到没有引用的段落则保持不动——写着写着面板
 * 不会突然空掉。手动点过之后光标得先挪窝才重新接管，不然刚点开的线索会被光标一把拽回去；
 * 嫌它动来动去就把「跟随光标」关掉。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Maximize2 } from 'lucide-react';
import {
  buildStarGraph,
  citedRels,
  clipTitle,
  parseCitedBlocks,
  recallData,
  LABEL_R_OFFSET,
  STAR_KIND_LABEL,
  NODE_R,
  STAR_H,
  type StarNode,
  type StarRecall,
} from '@/services/wiki/cluePanelGraph';
import { findBlockText } from '@/services/wiki/blockIds';
import { type RelationKind } from '@/services/wiki/localGraph';
import { buildNameIndex } from '@/services/wiki/pageView';
import { readFile } from '@/services/wiki/wikiService';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { RelationMapNode } from '@/services/wiki/relationMapTypes';
import { useWikiStore } from '@/stores/wikiStore';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { OpenPeek } from './peekContext';
import { cn } from '@/lib/utils';
import { EDGE_STYLE, TYPE_META } from './wikiVisuals';
import { GraphNodeGlyph } from './GraphNodeGlyph';

/** 量不出宽度时的兜底（jsdom 与首帧）：面板 400 减掉外壳与卡片的内边距 */
const GRAPH_W_FALLBACK = 300;
/** 节点标签的盒子宽度，横向居中挂在节点外侧 */
const LABEL_W = 76;
/** 回忆卡关系 chip 最多铺几个，再多就成一堵墙 */
const REL_CHIP_MAX = 8;

const RAD = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

const BTN = 'inline-flex items-center justify-center h-6 px-2.5 rounded-md border border-border bg-card text-[11px] text-foreground/85 hover:bg-muted transition-colors';
const BTN_PRI = 'inline-flex items-center justify-center h-6 px-2.5 rounded-md bg-primary/10 text-[11px] text-primary hover:bg-primary/20 transition-colors';

/** 类型色点：面板里要比别处大一号（节点内核就是它），所以不走 typeDotClass */
function dotClass(page: WikiPage, size: string): string {
  const meta = TYPE_META[page.type];
  return cn(size, 'shrink-0', meta.dot, meta.square ? 'rounded-[2px]' : 'rounded-full');
}

function mapNode(page: WikiPage): RelationMapNode {
  return { id: `page:${page.rel}`, type: page.type, title: page.title, summary: page.summary, page, available: true, outputCitations: 0 };
}

/** rel → markdown 的短缓存：回忆卡换来换去只读一次盘（口径同编辑器里的出处浮层） */
const MARKDOWN_TTL = 30_000;
const markdownCache = new Map<string, { at: number; text: Promise<string> }>();

function readPageMarkdown(root: string, rel: string, stamp: number): Promise<string> {
  const key = `${root}::${rel}::${stamp}`;
  const hit = markdownCache.get(key);
  if (hit && Date.now() - hit.at < MARKDOWN_TTL) return hit.text;
  const text = readFile(root, rel);
  // 读失败不留在缓存里，下次再试
  text.catch(() => { markdownCache.delete(key); });
  markdownCache.set(key, { at: Date.now(), text });
  return text;
}

/** 面板自己的状态：星图那部分交给 StarState，再加溢出位与手动点击时的光标快照 */
interface PanelState {
  stack: string[];
  active: string | null;
  sel: string | null;
  /** 正被选中的「+N」在哪一圈；null = 回忆卡讲的是 sel 那一页 */
  overflow: 1 | 2 | null;
  cursorKey: string | null;
}

const initState = (outputRel: string): PanelState =>
  ({ stack: [outputRel], active: null, sel: null, overflow: null, cursorKey: null });

export function CluePanel({ outputRel, index, openRels, onOpenPage, onCite, onBrowse, cursorRels, onOpenMap }: {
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
  onOpenMap?: () => void;
}) {
  const root = useWikiStore(s => s.root);
  const [follow, setFollow] = useState(true);
  const [state, setState] = useState<PanelState>(() => initState(outputRel));
  // 换一篇文档 = 换一套线索，走过的路不该跟过去
  useEffect(() => { setState(initState(outputRel)); }, [outputRel]);

  const cited = useMemo(() => citedRels(index, outputRel), [index, outputRel]);
  const citedSet = useMemo(() => new Set(cited), [cited]);
  // 索引晚一步到位也要落上焦点：第一条引用出现时点亮内圈第一位
  useEffect(() => {
    setState(s => (s.sel === null && s.stack.length === 1 && cited.length > 0
      ? { ...s, active: cited[0], sel: cited[0] }
      : s));
  }, [cited]);

  // ── 跟随光标 ──────────────────────────────────────────────────────────
  const cursorKey = (cursorRels ?? []).join(',');
  const cursorHit = follow ? (cursorRels ?? []).find(rel => citedSet.has(rel)) ?? null : null;
  useEffect(() => {
    setState(s => {
      // cursorKey 是手动点击那一刻的光标快照：光标没挪窝之前不让它抢走选中
      if (s.cursorKey === cursorKey) return s;
      // 挪到了没有引用的段落：快照作废（下一段就重新接管），但选中不动，面板不会突然空掉
      if (!cursorHit) return s.cursorKey === null ? s : { ...s, cursorKey: null };
      return { stack: [outputRel], active: cursorHit, sel: cursorHit, overflow: null, cursorKey: null };
    });
  }, [cursorKey, cursorHit, outputRel]);

  // ── 图区宽度：圆心跟着容器走 ──────────────────────────────────────────
  const graphRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(GRAPH_W_FALLBACK);
  const measure = useCallback(() => {
    const w = graphRef.current?.getBoundingClientRect().width ?? 0;
    if (w > 0) setWidth(w);
  }, []);
  useLayoutEffect(() => { measure(); }, [measure]);
  useEffect(() => {
    const el = graphRef.current;
    // jsdom 没有 ResizeObserver；测试环境只吃 layout effect 那一次测量
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const graph = useMemo(
    () => buildStarGraph(
      index,
      outputRel,
      { stack: state.stack, active: state.active, sel: state.sel },
      { w: width, h: STAR_H },
    ),
    [index, outputRel, state.stack, state.active, state.sel, width],
  );

  // ── 本篇引用了谁的哪一段：索引里没有，现读正文抽一遍 ──────────────────
  const names = useMemo(() => buildNameIndex(index), [index]);
  const outputStamp = index.byRel.get(outputRel)?.mtimeMs ?? 0;
  const [outputMarkdown, setOutputMarkdown] = useState('');
  useEffect(() => {
    if (!root) return;
    let alive = true;
    readPageMarkdown(root, outputRel, outputStamp)
      .then(markdown => { if (alive) setOutputMarkdown(markdown); })
      .catch(() => {});
    return () => { alive = false; };
  }, [root, outputRel, outputStamp]);
  const citedBlocks = useMemo(() => parseCitedBlocks(outputMarkdown, names), [outputMarkdown, names]);

  const recall = useMemo(
    () => recallData(index, outputRel, state.sel, citedBlocks),
    [index, outputRel, state.sel, citedBlocks],
  );
  const quote = useQuote(root, recall, index);

  // 悬停浮层一次只开一个，邻居数只在真的要看的时候算
  const [hover, setHover] = useState<{ key: string; rel: string } | null>(null);
  const hoverRecall = useMemo(
    () => recallData(index, outputRel, hover?.rel ?? null, citedBlocks),
    [index, outputRel, hover, citedBlocks],
  );

  // ── 点击 ──────────────────────────────────────────────────────────────
  const centerRel = state.stack[state.stack.length - 1];
  const pick = (node: StarNode) => setState(s => {
    if (node.overflow !== undefined) return { ...s, overflow: node.ring === 2 ? 2 : 1, cursorKey };
    const rel = node.page.rel;
    return {
      ...s,
      active: node.ring === 1 ? rel : s.active,
      sel: rel,
      overflow: null,
      cursorKey,
    };
  });
  const drill = (rel: string) => setState(s => ({
    stack: [...s.stack, rel], active: null, sel: rel, overflow: null, cursorKey,
  }));
  const goCrumb = (i: number) => setState(s => ({
    stack: s.stack.slice(0, i + 1), active: null, sel: s.stack[i], overflow: null, cursorKey,
  }));
  const cite = (page: WikiPage) => {
    onCite(page);
    toast('已插入正文', { duration: 1500 });
  };

  const cursorRing = new Set(follow ? cursorRels ?? [] : []);
  const center = graph.nodes.find(n => n.ring === 0);
  // 回忆卡上的小三角对着选中的那个节点；选中的是溢出位就退回圆心
  const selNode = state.overflow === null
    ? graph.nodes.find(n => n.overflow === undefined && n.page.rel === state.sel)
    : undefined;
  const caretX = clamp((selNode ?? center)?.x ?? width / 2, 18, width - 20);
  const overflowPages = state.overflow === 1 ? graph.overflowRing1 : graph.overflowRing2;

  if (cited.length === 0) {
    return (
      <div className="w-full max-w-[400px] rounded-xl border border-border bg-card p-3.5">
        <PanelHead follow={follow} onToggle={() => setFollow(f => !f)} onOpenMap={onOpenMap} />
        <EmptyState onBrowse={onBrowse} />
      </div>
    );
  }

  return (
    <div className="w-full max-w-[400px] flex flex-col gap-2.5">
      <PanelHead follow={follow} onToggle={() => setFollow(f => !f)} onOpenMap={onOpenMap} />

      <div className="flex flex-wrap items-center gap-1 min-h-5 text-[11px] text-muted-foreground">
        {state.stack.map((rel, i) => {
          const page = index.byRel.get(rel);
          if (!page) return null;
          return (
            <span key={rel} className="flex items-center gap-1">
              {i > 0 && <span className="text-border">›</span>}
              <button
                data-clue-crumb={rel}
                onClick={() => goCrumb(i)}
                title={page.title}
                className={cn(
                  'inline-flex items-center gap-1 h-5 max-w-[170px] px-2 rounded-full transition-colors',
                  i === state.stack.length - 1 ? 'bg-primary/10 text-primary' : 'bg-muted hover:bg-muted/70',
                )}
              >
                <span className={dotClass(page, 'w-1.5 h-1.5')} />
                <span className="truncate">{clipTitle(page.title, 9)}</span>
              </button>
            </span>
          );
        })}
      </div>

      <div className="rounded-xl border border-border bg-card p-3">
        <Legend />
        <div ref={graphRef} data-testid="clue-graph" className="relative" style={{ height: STAR_H }}>
          <svg
            width={width}
            height={STAR_H}
            className="absolute inset-0 pointer-events-none"
            aria-hidden="true"
            data-testid="clue-graph-edges"
          >
            {graph.edges.map(edge => {
              const style = EDGE_STYLE[edge.kind ?? 'link'];
              return (
                <g key={`${edge.from}->${edge.to}`}>
                  {/* 走过的路径垫一层主色光晕，线型本身照旧 */}
                  {edge.halo && (
                    <line
                      x1={edge.x1} y1={edge.y1} x2={edge.x2} y2={edge.y2}
                      stroke="var(--primary)" strokeOpacity={0.18} strokeWidth={7} strokeLinecap="round"
                    />
                  )}
                  <line
                    x1={edge.x1} y1={edge.y1} x2={edge.x2} y2={edge.y2}
                    stroke={style.stroke} strokeWidth={style.width} strokeDasharray={style.dash}
                  />
                </g>
              );
            })}
          </svg>

          {center && (
            <button
              data-clue-node={center.page.rel}
              data-clue-ring={0}
              onClick={() => pick(center)}
              title={center.page.title}
              style={{ left: center.x - 48, top: center.y - 12, width: 96, height: 40 }}
              className="absolute z-[3] text-[12px] font-medium"
            >
              <svg width={96} height={40} className="overflow-visible" aria-hidden="true">
                <GraphNodeGlyph node={mapNode(center.page)} x={48} y={20} focused cited previewed={openRels?.has(center.page.rel)} />
              </svg>
            </button>
          )}

          {/* 同一页可能既在内圈又在外圈（它是圆心的邻居，也是 active 的邻居），key 得带上圈号 */}
          {graph.nodes.filter(n => n.ring !== 0).map(node => {
            const key = node.overflow === undefined
              ? `${node.ring}:${node.page.rel}`
              : `overflow-${node.ring}`;
            return (
              <StarDot
                key={key}
                node={node}
                selected={node.overflow === undefined
                  ? state.sel === node.page.rel && state.overflow === null
                  : state.overflow === node.ring}
                onCursor={node.overflow === undefined && cursorRing.has(node.page.rel)}
                detail={hover?.key === key ? hoverRecall : null}
                open={hover?.key === key}
                onOpenChange={next => setHover(next ? { key, rel: node.page.rel } : null)}
                onPick={() => pick(node)}
                onCite={cite}
                onOpenPage={onOpenPage}
                previewed={openRels?.has(node.page.rel)}
              />
            );
          })}

          {graph.nodes.filter(n => n.ring === 1 && n.label !== null).map(node => (
            <div
              key={`label-${node.page.rel}`}
              className={cn(
                'absolute text-[10px] leading-[13px] text-center truncate pointer-events-none',
                state.sel === node.page.rel || cursorRing.has(node.page.rel)
                  ? 'text-foreground font-medium'
                  : 'text-muted-foreground',
              )}
              style={{
                left: clamp(node.x + LABEL_R_OFFSET * Math.cos(node.angle * RAD) - LABEL_W / 2, 0, Math.max(0, width - LABEL_W)),
                top: node.y + LABEL_R_OFFSET * Math.sin(node.angle * RAD) - 6,
                width: LABEL_W,
              }}
            >
              {node.label}
            </div>
          ))}
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
          点内圈节点＝换一条支线的邻居上外圈；点外圈节点＝弹它的回忆卡。
        </p>
      </div>

      <div
        data-testid="clue-recall"
        className="relative flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3"
      >
        <span
          className="absolute -top-1.5 w-[11px] h-[11px] rotate-45 border-l border-t border-border bg-card"
          style={{ left: caretX }}
        />
        {state.overflow !== null ? (
          <OverflowList pages={overflowPages} onDrill={drill} />
        ) : recall ? (
          <RecallCard
            recall={recall}
            quote={quote}
            opened={openRels?.has(recall.page.rel) ?? false}
            canDrill={recall.page.rel !== centerRel}
            onCite={cite}
            onOpenPage={onOpenPage}
            onDrill={() => drill(recall.page.rel)}
          />
        ) : null}
      </div>
    </div>
  );
}

/** 被引的那一段原话：只有「本篇带出处引过它」才读盘，别的情况回忆卡不出这一段 */
function useQuote(root: string | null, recall: StarRecall | null, index: WikiIndex): string | null {
  const [quote, setQuote] = useState<string | null>(null);
  const rel = recall?.cited ? recall.page.rel : null;
  const blockId = recall?.blockId ?? null;
  const stamp = (rel ? index.byRel.get(rel)?.mtimeMs : null) ?? 0;

  useEffect(() => {
    setQuote(null);
    if (!root || !rel || !blockId) return;
    let alive = true;
    readPageMarkdown(root, rel, stamp)
      .then(markdown => { if (alive) setQuote(findBlockText(markdown, blockId)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [root, rel, blockId, stamp]);

  return quote;
}

function PanelHead({ follow, onToggle, onOpenMap }: { follow: boolean; onToggle: () => void; onOpenMap?: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="flex-1 text-[13px] font-semibold">线索</span>
      {onOpenMap && (
        <button onClick={onOpenMap} title="打开知识库地图" aria-label="打开知识库地图" className="h-6 w-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted">
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        onClick={onToggle}
        aria-pressed={follow}
        className={cn(
          'inline-flex items-center gap-1.5 h-[22px] pl-2 pr-1 rounded-full text-[11px] transition-colors',
          follow ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        )}
      >
        跟随光标
        <span className={cn('relative w-[22px] h-[13px] rounded-full transition-colors', follow ? 'bg-primary' : 'bg-border')}>
          <span
            className={cn(
              'absolute top-0.5 w-[9px] h-[9px] rounded-full bg-card transition-all',
              follow ? 'right-0.5' : 'right-[11px]',
            )}
          />
        </span>
      </button>
    </div>
  );
}

function Legend() {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <i className="w-2.5 h-2.5 rounded-[3px] border border-primary bg-primary/10" />已引用
      </span>
      <span className="flex items-center gap-1.5">
        <i className="w-2.5 h-2.5 rounded-[3px] border border-dashed border-border bg-card" />未引用
      </span>
      <span className="flex items-center gap-1.5">
        <i className="w-3.5 h-[5px] rounded-[3px] bg-primary/20" />走过的路径
      </span>
    </div>
  );
}

/** 一页都还没引用：说清楚线索从哪来，再给一个起步的去处 */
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

// ── 图上的节点 ────────────────────────────────────────────────────────────

function StarDot({ node, selected, onCursor, detail, open, onOpenChange, onPick, onCite, onOpenPage, previewed }: {
  node: StarNode;
  selected: boolean;
  /** 光标所在段落引用了它 */
  onCursor: boolean;
  /** 浮层要的那一页；没悬停就是 null，邻居数不白算 */
  detail: StarRecall | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: () => void;
  onCite: (page: WikiPage) => void;
  onOpenPage: OpenPeek;
  previewed?: boolean;
}) {
  const overflow = node.overflow !== undefined;
  const meta = TYPE_META[node.page.type];

  return (
    <Popover open={open && !overflow} onOpenChange={onOpenChange}>
      <PopoverTrigger
        openOnHover
        delay={200}
        data-clue-node={overflow ? `overflow-${node.ring}` : node.page.rel}
        data-clue-ring={node.ring}
        onClick={onPick}
        title={overflow ? `还有 ${node.overflow} 个` : node.page.title}
        aria-label={overflow ? `还有 ${node.overflow} 个` : node.page.title}
        style={{ left: node.x - NODE_R, top: node.y - NODE_R, width: NODE_R * 2, height: NODE_R * 2 }}
        className={cn(
          'absolute flex items-center justify-center rounded-full transition-shadow',
          overflow
            ? 'bg-muted text-[9px] tabular-nums text-muted-foreground'
            : 'bg-card',
          node.conflict && 'border-solid border-danger',
          (selected || onCursor) && (node.conflict ? 'z-[9] ring-4 ring-danger/15' : 'z-[9] ring-4 ring-primary/15'),
        )}
      >
        {overflow ? `+${node.overflow}` : (
          <svg width={24} height={24} className="overflow-visible shrink-0 pointer-events-none" aria-hidden="true">
            <GraphNodeGlyph node={mapNode(node.page)} x={12} y={20} cited={node.cited} focused={selected || onCursor} previewed={previewed} labelVisible={false} />
          </svg>
        )}
      </PopoverTrigger>
      {detail && !overflow && (
        <PopoverContent align="center" side="bottom" className="w-[212px] flex flex-col gap-1.5 p-2.5">
          <div className="flex items-center gap-1.5">
            <span className={dotClass(node.page, 'w-1.5 h-1.5')} />
            <b className="min-w-0 truncate text-[12px] font-semibold leading-snug">{node.page.title}</b>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">{meta.label}</span>
            {node.kind && <KindChip kind={node.kind} />}
            <span className="text-[11px] text-muted-foreground">{detail.neighbors.length} 个邻居</span>
          </div>
          {node.page.summary && (
            <p className="text-[11px] leading-relaxed text-muted-foreground">{node.page.summary}</p>
          )}
          <div className="flex gap-1.5">
            <button className={BTN_PRI} onClick={() => onCite(node.page)}>引用</button>
            <button className={BTN} onClick={() => onOpenPage(node.page.rel)}>打开</button>
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

// ── 回忆卡 ────────────────────────────────────────────────────────────────

function RecallCard({ recall, quote, opened, canDrill, onCite, onOpenPage, onDrill }: {
  recall: StarRecall;
  quote: string | null;
  opened: boolean;
  canDrill: boolean;
  onCite: (page: WikiPage) => void;
  onOpenPage: OpenPeek;
  onDrill: () => void;
}) {
  const { page, neighbors } = recall;

  return (
    <>
      <div className="flex items-center gap-1.5">
        <span className={dotClass(page, 'w-1.5 h-1.5')} />
        <b className={cn('min-w-0 truncate text-[12.5px] font-semibold leading-snug', opened && 'text-primary')}>
          {page.title}
        </b>
      </div>
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span>{TYPE_META[page.type].label}</span>
        <span>·</span>
        <span>{recall.cited ? '已引用' : '未引用 · 一跳外'}</span>
        <span className="flex-1" />
        <span>{neighbors.length} 个邻居</span>
      </div>
      {page.summary && <p className="text-[11.5px] leading-relaxed text-muted-foreground">{page.summary}</p>}
      {quote && (
        <blockquote className="border-l-2 border-border pl-2.5 font-serif italic text-[11.5px] leading-relaxed text-foreground/70 whitespace-pre-wrap">
          {quote}
        </blockquote>
      )}
      {neighbors.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {neighbors.slice(0, REL_CHIP_MAX).map(n => (
            <KindChip key={n.page.rel} kind={n.kind} label={`${STAR_KIND_LABEL[n.kind]} · ${n.page.title}`} />
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        <button className={BTN_PRI} onClick={() => onCite(page)}>引用进正文</button>
        <button className={BTN} onClick={() => onOpenPage(page.rel)}>打开页面</button>
        {canDrill && <button className={BTN} onClick={onDrill}>以它为中心</button>}
      </div>
    </>
  );
}

/** 内圈铺不下的那些页：回忆卡换成一张清单，每一项都能接着往下钻 */
function OverflowList({ pages, onDrill }: { pages: WikiPage[]; onDrill: (rel: string) => void }) {
  return (
    <>
      <div className="text-[11px] text-muted-foreground">图上没铺下的 {pages.length} 个</div>
      {pages.map(page => (
        <div key={page.rel} className="flex items-center gap-1.5">
          <span className={dotClass(page, 'w-1.5 h-1.5')} />
          <span className="min-w-0 flex-1 truncate text-[12px]" title={page.title}>{page.title}</span>
          <button className={BTN} onClick={() => onDrill(page.rel)}>以它为中心</button>
        </div>
      ))}
    </>
  );
}

/** 关系 chip：只有冲突上色，别的都是灰字——一堆 chip 里唯一的色块才抓得住眼睛 */
function KindChip({ kind, label }: { kind: RelationKind; label?: string }) {
  return (
    <span
      className={cn(
        'shrink-0 max-w-full truncate rounded-full px-1.5 text-[10px] leading-4',
        kind === 'conflict' ? 'bg-danger/10 text-danger' : 'bg-muted text-muted-foreground',
      )}
    >
      {label ?? STAR_KIND_LABEL[kind]}
    </span>
  );
}
