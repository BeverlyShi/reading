/**
 * ConclusionCard 数据契约（index.tsx 装配时填充）。
 * 从 ConclusionCardNode.tsx 拆出——纯类型，供渲染各层与外部（useCanvasNodes / SubtopicDetailPanel 等）共享。
 */
import type { CanvasArchetype, NodeSubCard } from '@/services/canvasService';

export interface CardItem {
  id: string;
  label: string;
  slot: string | null;
  /** BEV-285 阶段2：该要点下挂的内联子卡（方案B 嵌套）。仅 points/chain 的要点可能有。 */
  subCard?: NodeSubCard | null;
}

export interface ConclusionCardData {
  clusterId: string;
  title: string | null;
  headline: string | null;
  archetype: CanvasArchetype;
  items: CardItem[];
  isSelected?: boolean;
  isPlacing?: boolean;
  /** BEV-294：整卡 chain 的回环说明（循环因果），渲染在链条末尾。 */
  loopNote?: string | null;
  /** 折叠态：false=仅显示结论；true=原地展开全部要点。 */
  expanded: boolean;
  /** BEV-295：是否子簇（child_of 落位产物）。卡头出「子话题」徽章。 */
  isChild?: boolean;
  /** BEV-295：父簇标题（层级路径提示，徽章 title 提示用）。 */
  parentTitle?: string | null;
  /** 胶囊态（子簇折叠形态）：只显示主题，点击就地展开为完整卡片（cardExpanded → 渲成卡片堆，邻居不动）。 */
  capsule?: boolean;
  /** BEV-305：被折叠隐藏的后代簇数（用于「+N」徽章）。 */
  hiddenDescendants?: number;
  /** BEV-305：是否在血缘高亮链上（悬停祖先时亮）。 */
  isLineage?: boolean;
  /** 点头部箭头切换折叠/展开（落库 + 触发岛重排）。 */
  onToggleExpand: (clusterId: string) => void;
  /** BEV-294 / PR1：展开态卡底「看原文」——卡级出处（回到生成这张卡的书中位置 / AI 回复）。 */
  onReadOrigin?: (clusterId: string) => void;
  /** BEV-294 / PR4：追问（复用 BEV-132 锚点机制）。要点行 hover 按钮=要点级；卡头按钮=卡级（锚卡内首要点）。 */
  onAskFollowup?: (nodeId: string) => void;
  // ── BEV-294 / PR6 编辑模式回调（全部提供才出「✎」）──
  /** 就地改板块文字（落库并按 origin 记账：ai → user-edited）。 */
  onEditSaveText?: (nodeId: string, label: string) => void;
  /** 覆写板块的内联子卡（子级增删改都经此整体落库）；null = 删空子卡。 */
  onEditSaveSubCard?: (nodeId: string, sub: NodeSubCard | null) => void;
  /** 改一句话结论。 */
  onEditSaveHeadline?: (clusterId: string, headline: string) => void;
  /** 改卡主题标题。 */
  onEditSaveTitle?: (clusterId: string, title: string) => void;
  /** 插入板块：afterNodeId=null 追加到末尾（卡底「＋新板块」），否则插到该板块之后（＋同级）。 */
  onAddSection?: (clusterId: string, afterNodeId: string | null, label: string) => void;
  /** 删除板块（连其子卡）。 */
  onDeleteSection?: (nodeId: string) => void;
  /** 删除整个簇（节点行）——仅卡头与胶囊可触发。 */
  onDeleteNodeRow?: (clusterId: string) => void;
  /** BEV-333：卡片拖动 pointerdown（胶囊点击拖动触发）。 */
  onDragPointerDown?: (e: React.PointerEvent) => void;
}
