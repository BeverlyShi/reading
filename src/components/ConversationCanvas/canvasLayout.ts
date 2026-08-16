/**
 * canvasLayout.ts — 对话驱动画布（C2-S1 BEV-122）布局工具
 *
 * 簇 = React Flow group 父节点（浅色背景包围盒）；
 * 簇内节点 = child 节点，position 为相对簇原点的偏移。
 * 本文件负责：① 由子节点 bbox 算 group 的尺寸/原点偏移；② 多簇兜底错位；
 *   ③ 折叠态尺寸估算（S3）；④ dagre 簇内分层布局（S4 BEV-131）。
 */

import dagre from '@dagrejs/dagre';
import type { CanvasCluster, CanvasNode, NodeDetail, RelationshipType } from '@/services/canvasService';

/** 旧（迁移前）小标签节点的固定尺寸（CanvasNode 回退渲染：w-28 + 单行高度估值） */
export const NODE_W = 112; // tailwind w-28 = 7rem = 112px
export const NODE_H = 34;
/** 包围盒内边距 */
export const CLUSTER_PADDING = 24;

/** 连线锚定的边（BEV-213）：连线贴在节点的哪条边 */
export type HandleSide = 'top' | 'right' | 'bottom' | 'left';
/**
 * 从 from 中心朝 to 中心看，连线该贴在 from 的哪条边（取主轴方向）。
 * 用于：手动拖出建点的朝向锚点、节点移动后的翻边避让、提炼落地时按布局定连线方向。
 */
export function facingSide(from: { x: number; y: number }, to: { x: number; y: number }): HandleSide {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'bottom' : 'top');
}

// 富卡片折叠态尺寸常量（与 CanvasNode 折叠态实际宽对齐：w-[248px]，point/concept 同宽）
const CARD_W_CONCEPT = 248;
const CARD_W_POINT = 248;
const CARD_HEAD = 38;      // 结论标题行（单行）高度：py-2 + 一行 13px + 分隔线
const CARD_HEAD_LINE = 20; // BEV-297 修：结论标题每多换一行的增高（13px semibold leading-snug，略高留缝）
export const CARD_HEAD_PILL = 40; // BEV-305：子簇胶囊单行定高（h-10 含边框；ConclusionCardNode 胶囊与槽位估算同口径），兼作卡头高度下限
export const EMPTY_CLUSTER_H = 56; // BEV-333：0 成员空簇的虚线 CTA 占位定高（标题/计数在岛头，EmptyClusterNode 同口径）
const CARD_LINE = 18;      // 摘要每行高度
const CARD_PAD = 16;       // 卡片上下留白
const CARD_CHAR_PX = 13;   // 中文字宽估值
const MAX_SUMMARY_LINES = 3;
const MAX_HEAD_LINES = 6;  // 结论标题保守封顶（一句话结论 realistically ≤6 行；防病态长文本把槽位估爆）
/** 多簇兜底竖向错位步长（仅对未摆放的新簇生效，过渡用） */
export const STAGGER_STEP_Y = 220;
/** 自动摆放时簇与簇之间的竖向间距 */
export const CLUSTER_GAP_Y = 40;

export interface ClusterBox {
  /** group 节点尺寸 */
  width: number;
  height: number;
  /**
   * 子节点相对 group 的偏移修正：C1 写的相对坐标可能含负值或从非 0 起，
   * 这里把最小角归一到 padding，保证节点不溢出包围盒左/上边。
   */
  offsetX: number;
  offsetY: number;
}

/**
 * 折叠态尺寸估算（决策 A）：富节点按 role + summary 文本长度估算折叠卡片宽高；
 * 旧（detail===null）节点回退小标签固定尺寸。布局只吃折叠态尺寸——展开后实测高度
 * 由 RF 自行测量、与本估算无关（保住「浮起不挤位」）。本函数是 S4（BEV-131）布局输入契约。
 *
 * BEV-297 修（簇撑出岛外 / 竖排两卡重叠）：卡头渲染的是「结论标题」(node.label)，中文长结论
 * 常换三四行；此前只按 summary 估换行、把标题恒当单行(CARD_HEAD)算，估高显著偏低 → 岛为卡
 * 预留的槽位包不住真卡（撑出下/右边界），或竖排下一张卡起点被顶上去压重叠。现按标题字数估其
 * 换行数、计入卡头高度（仍纯估算、不测量；宁高留缝，符合「浮起不挤位」原则）。
 * label 缺省（如簇内分层 layoutCluster 的 LayoutNode 不传）→ 单行，行为与旧版一致。
 */
export function estimateCollapsedSize(node: { detail: NodeDetail | null; label?: string }): { w: number; h: number } {
  if (!node.detail) return { w: NODE_W, h: NODE_H };
  const w = node.detail.role === 'concept' ? CARD_W_CONCEPT : CARD_W_POINT;
  const summary = node.detail.summary ?? '';
  const charsPerLine = Math.max(1, Math.floor((w - 26) / CARD_CHAR_PX));
  const lines = Math.min(MAX_SUMMARY_LINES, Math.max(1, Math.ceil(summary.length / charsPerLine)));
  // 卡头文字可用宽比正文更窄：减掉左右内边距(24) + 圆点及间距(16) + 展开箭头富余 ≈ 44px。
  const headChars = Math.max(1, Math.floor((w - 44) / CARD_CHAR_PX));
  const headLines = Math.min(MAX_HEAD_LINES, Math.max(1, Math.ceil((node.label?.length ?? 0) / headChars)));
  const h = CARD_HEAD + (headLines - 1) * CARD_HEAD_LINE + lines * CARD_LINE + CARD_PAD;
  return { w, h };
}

/** CanvasNode 展开态实际宽（w-[272px]），供群岛布局给存量/非卡头节点预留槽位。 */
export const CANVAS_NODE_W_EXPANDED = 272;
/** 'card' 母簇卡宽（方案A：较 248 明显加宽，折叠/展开同宽避免展开跳宽）。与 CanvasNode `w-[340px]` 对齐。 */
export const CARD_NODE_W = 340;

/** 展开态积木逐块保守估高（宁高留隙，不偏低致重叠；纯估算不测量）。 */
function sectionsHeight(sections: NodeDetail['sections']): number {
  let extra = 0;
  for (const s of sections) {
    extra += 40; // 块头（小标题 + 类型标签）+ 分隔留白
    switch (s.type) {
      case 'text':     extra += Math.max(1, Math.ceil(s.body.length / 18)) * 20; break;
      case 'list':     extra += s.items.length * 26; break;
      case 'table':    extra += 32 + s.rows.length * 30; break;
      case 'timeline': extra += s.items.length * 42 + (s.loop ? 26 : 0); break;
      case 'quote':    extra += Math.max(1, Math.ceil(s.body.length / 16)) * 20 + 28 + (s.source ? 18 : 0); break;
    }
  }
  return extra;
}

/** 卡底入口行（「N 条材料」+「N 条关系」同一行，上下留白）高度。 */
const CARD_ENTRY_ROW_H = 26;
/** 展开态每条材料的行高与块间留白（正文 12px/1.55，同 CanvasNode 的材料列表）。 */
const CARD_MATERIAL_LINE = 19;
const CARD_MATERIAL_ITEM_PAD = 8;

/**
 * 卡底区估高（大纲 2.0 · 阶段 3b / 大纲 2.0 卡片）：入口行恒占位（有材料或有关系才画，
 * 两个入口共用一行），材料展开态再按条数/长度累加。
 * 材料两条内容源（canvas_materials 行 / 旧卡节点详情回退）在调用方已归一成同一个数组，
 * 故本函数只认「条数 + 正文长度」，不区分来源。
 */
function bottomEntriesHeight(
  materials: ReadonlyArray<{ content: string }>,
  expanded: boolean,
  relations: number,
  w: number,
): number {
  if (materials.length === 0 && relations <= 0) return 0;
  let h = CARD_ENTRY_ROW_H;
  if (!expanded || materials.length === 0) return h;
  const cpl = Math.max(1, Math.floor((w - 42) / CARD_CHAR_PX)); // 减内边距 + 左侧竖线缩进
  for (const m of materials) {
    h += Math.max(1, Math.ceil(m.content.length / cpl)) * CARD_MATERIAL_LINE + CARD_MATERIAL_ITEM_PAD;
  }
  return h;
}

// ── 大纲 2.0 卡片：完整陈述句卡头的按内容估高（PRD 12.4 / 12.7）────────────────
/** 卡片正文字号（PRD 12.7：12px / 1.55）。 */
const CARD_BODY_PX = 12;
/** 正文行高：12 × 1.55 = 18.6，向上取整留缝（估高宁高勿低）。 */
const CARD_BODY_LINE = 19;
/** 卡头上下内边距 + 上下边框：py-2.5(10+10) + 1px×2。 */
const CARD_HEAD_PAD = 22;
/** 卡头文字左右占用：px-3(12+12) + 徽章（×N /「另N处」/「+N」）与折行余量 20。 */
const CARD_HEAD_INSET = 44;
/** 中日韩表意文字、全角标点：按 1em 算宽；其余（拉丁 / 数字 / 半角）按 0.55em。 */
const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFF60\u3000-\u303F]/;

/** 文本渲染宽度近似：CJK = 1em，拉丁 ≈ 0.55em（纯估算，供折行数计算）。 */
function textWidthPx(text: string, fontPx: number): number {
  let w = 0;
  for (const ch of text) w += CJK_RE.test(ch) ? fontPx : fontPx * 0.55;
  return w;
}

/**
 * 卡头（观点 / 问题陈述）折叠态高度：陈述句完整多行渲染，不截断 → 高度按行数长。
 * 不设行数封顶：渲染层也不截断，估算封顶会让长陈述的卡戳出岛外（宁高留缝）。
 * @param width 卡片实际宽度（布局按深度收窄后的值，见 canvasSpine.layoutSpineTree）
 */
export function estimateCardHeadHeight(text: string, width: number = CARD_NODE_W): number {
  const avail = Math.max(CARD_BODY_PX * 4, width - CARD_HEAD_INSET);
  const lines = Math.max(1, Math.ceil(textWidthPx(text ?? '', CARD_BODY_PX) / avail));
  return Math.max(CARD_HEAD_PILL, CARD_HEAD_PAD + lines * CARD_BODY_LINE);
}

/**
 * CanvasNode 尺寸估算（群岛模式 'card' 簇布局槽位输入）。两种口径：
 * - title 缺省（存量节点 / 多成员卡的非卡头）：旧口径——结论标题(label)多行 + 常驻摘要 + 展开积木。
 * - title 非空（'card' 卡头，BEV-297+）：折叠态只渲陈述句(title)、无摘要 → 高度只按陈述句行数；
 *   展开态再加「摘要(不截断) + 逐块积木」。结论不再上卡（仅详情面板可见）。
 * 大纲 2.0：陈述句完整多行上卡（不再单行截断），故卡头高度按内容算——公式见
 * estimateCardHeadHeight；卡底另带材料 / 关系入口行（材料展开还要铺正文），由 opts 传入——
 * 渲染层与布局槽位必须吃同一份材料与卡宽，否则卡会撑出岛外或岛内相邻卡重叠。
 * 均为纯估算不测量，宁高留缝。
 */
export function estimateCanvasNodeSize(
  node: { detail: NodeDetail | null; label?: string },
  expanded: boolean,
  title?: string,
  opts?: {
    materials?: ReadonlyArray<{ content: string }>;
    materialsExpanded?: boolean;
    /** 语义关系条数（卡底「N 条关系」入口，与材料共用一行） */
    relations?: number;
    /** 卡片实际宽度（布局按深度收窄后的值）；缺省 = CARD_NODE_W */
    width?: number;
  },
): { w: number; h: number } {
  const materials = opts?.materials ?? [];
  const relations = opts?.relations ?? 0;
  const bottomExtra = (w: number) => bottomEntriesHeight(materials, !!opts?.materialsExpanded, relations, w);
  if (title == null) {
    // 旧口径：折叠复用 estimateCollapsedSize（结论标题 + 摘要）；展开加积木。
    const base = estimateCollapsedSize(node);
    if (!expanded || !node.detail || node.detail.sections.length === 0) return base;
    return { w: CANVAS_NODE_W_EXPANDED, h: base.h + sectionsHeight(node.detail.sections) + 24 /* 加块入口/卡底留白 */ };
  }
  const w = opts?.width ?? CARD_NODE_W;
  const headH = estimateCardHeadHeight(title, w);
  // 'card' 卡头折叠态：陈述句多行高 + 卡底入口区。
  if (!expanded || !node.detail) {
    return { w, h: headH + bottomExtra(w) };
  }
  // 'card' 卡头展开态：陈述句 + 摘要（展开才显示，不截断）+ 积木 + 卡底入口区。
  let h = headH;
  const summary = node.detail.summary ?? '';
  if (summary) {
    const cpl = Math.max(1, Math.floor((w - 26) / CARD_CHAR_PX));
    h += Math.ceil(summary.length / cpl) * CARD_LINE + 16; // 摘要区 pt-2 pb-2
  }
  return {
    w,
    h: h + sectionsHeight(node.detail.sections) + (node.detail.sections.length ? 24 : 0) + bottomExtra(w),
  };
}

/**
 * 由簇内节点（相对坐标）计算 group 的包围盒尺寸与归一偏移。
 * 节点尺寸按折叠态估算（estimateCollapsedSize），富卡片远大于旧小标签。
 * 空簇返回一个最小盒。
 */
export function computeClusterBox(nodes: CanvasNode[]): ClusterBox {
  if (nodes.length === 0) {
    return { width: NODE_W + CLUSTER_PADDING * 2, height: NODE_H + CLUSTER_PADDING * 2, offsetX: 0, offsetY: 0 };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const { w, h } = estimateCollapsedSize(n);
    minX = Math.min(minX, n.positionX);
    minY = Math.min(minY, n.positionY);
    maxX = Math.max(maxX, n.positionX + w);
    maxY = Math.max(maxY, n.positionY + h);
  }
  return {
    width: maxX - minX + CLUSTER_PADDING * 2,
    height: maxY - minY + CLUSTER_PADDING * 2,
    // 把最小角平移到 (padding, padding)
    offsetX: CLUSTER_PADDING - minX,
    offsetY: CLUSTER_PADDING - minY,
  };
}

/**
 * 兜底错位（过渡用）：自动摆放（computeAutoPlacement）落库前的那一帧，
 * 对仍在原点且未锁定的新簇按序号竖向错开，避免多簇全叠在 (0,0)。
 * 已摆放（locked 或非原点）的簇保持其落库位置。
 */
export function staggerPosition(
  cluster: { positionX: number; positionY: number; positionLocked: boolean },
  index: number,
): { x: number; y: number } {
  if (cluster.positionLocked || cluster.positionX !== 0 || cluster.positionY !== 0) {
    return { x: cluster.positionX, y: cluster.positionY };
  }
  return { x: 0, y: index * STAGGER_STEP_Y };
}

/**
 * 自动摆放：对仍在原点 (0,0) 且未锁定的新簇，竖向堆叠到已落位簇的下方，
 * 互不重叠。返回需落库的 clusterId → 位置（簇原点坐标）。
 * 真实落库由调用方用 updateClusterPosition(locked=true) 完成。
 */
export function computeAutoPlacement(
  clusters: CanvasCluster[],
  nodesByCluster: Map<string, CanvasNode[]>,
): Map<string, { x: number; y: number }> {
  const isUnplaced = (c: CanvasCluster) => !c.positionLocked && c.positionX === 0 && c.positionY === 0;

  // 已落位簇决定当前竖向占用的最低边
  let cursorY = 0;
  for (const c of clusters) {
    if (isUnplaced(c)) continue;
    const box = computeClusterBox(nodesByCluster.get(c.id) ?? []);
    cursorY = Math.max(cursorY, c.positionY + box.height + CLUSTER_GAP_Y);
  }

  const result = new Map<string, { x: number; y: number }>();
  const unplaced = clusters.filter(isUnplaced).sort((a, b) => a.createdAt - b.createdAt);
  for (const c of unplaced) {
    const box = computeClusterBox(nodesByCluster.get(c.id) ?? []);
    result.set(c.id, { x: 0, y: cursorY });
    cursorY += box.height + CLUSTER_GAP_Y;
  }
  return result;
}

// ── 簇内分层布局（S4 BEV-131）──────────────────────────────────────────────

/** dagre 同层水平间距 / 层间垂直间距（富卡片较宽，留足空间） */
const DAGRE_NODE_SEP = 40;
const DAGRE_RANK_SEP = 60;
/** 参与上下分层的有向关系；contrasts_with（对比，无向）排除在外 → 对比概念并排同层（决策 5） */
const DIRECTIONAL_REL: ReadonlySet<RelationshipType> = new Set(['caused_by', 'composed_of', 'supports']);

type LayoutNode = { id: string; detail: NodeDetail | null };
type LayoutEdge = { sourceNodeId: string; targetNodeId: string; relationshipType: RelationshipType | null };

/**
 * 用 dagre 对「一个簇内部」做自上而下分层布局（rankdir=TB：源居顶、汇居底、同层居中）。
 * - 节点尺寸喂折叠态估算（estimateCollapsedSize），避免重叠（决策 6）。
 * - 只用有向边分层；contrasts_with / 无类型边不参与（决策 5），但仍由渲染层画连线。
 * - dagre 返回节点中心点，这里转成左上角（React Flow 约定）作为簇内相对坐标返回。
 * 返回 Record<id,{x,y}>，与旧网格 layout 同形，方便预览/入库两处直接替换。
 *
 * opts.locked 为 S5（增量挂接）预留：固定已有节点、只排其余。S4 不实现，仅占位。
 */
export function layoutCluster(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  _opts?: { locked?: Record<string, { x: number; y: number }> },
): Record<string, { x: number; y: number }> {
  if (nodes.length === 0) return {};

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: DAGRE_NODE_SEP, ranksep: DAGRE_RANK_SEP });
  g.setDefaultEdgeLabel(() => ({}));

  const ids = new Set(nodes.map(n => n.id));
  for (const n of nodes) {
    const { w, h } = estimateCollapsedSize(n);
    g.setNode(n.id, { width: w, height: h });
  }
  for (const e of edges) {
    if (!e.relationshipType || !DIRECTIONAL_REL.has(e.relationshipType)) continue;
    if (!ids.has(e.sourceNodeId) || !ids.has(e.targetNodeId)) continue;
    g.setEdge(e.sourceNodeId, e.targetNodeId);
  }

  dagre.layout(g);

  const pos: Record<string, { x: number; y: number }> = {};
  for (const n of nodes) {
    const dn = g.node(n.id);
    // dagre 给的是中心点 → 转左上角
    pos[n.id] = { x: dn.x - dn.width / 2, y: dn.y - dn.height / 2 };
  }
  return pos;
}
