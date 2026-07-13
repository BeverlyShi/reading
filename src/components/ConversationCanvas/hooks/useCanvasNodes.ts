/**
 * useCanvasNodes —— 数据 → React Flow 节点（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * 三种渲染模式：① 群岛概览（软轮廓区 + 簇 pill/结论卡）② 钻入聚焦（F 大框 + 内容节点 + 子簇 pill）
 * ③ 恒有的游离节点 + 待成簇框。**顺序契约**：group 父节点必须排在 child 之前，否则 React Flow 报
 * "parent node not found"——故末尾统一 `[...pills, ...groups, ...pendingBoxNodes, ...children, ...freeNodes]`
 * 在组装处集中保证，切勿在各分支内改动拼接次序。
 *
 * clusters/nodes/合并动作/落位态内部自取；其余派生数据/视图态/回调经 opts 显式传入以保 useMemo 闭包身份稳定。
 * 依赖数组与原实现一致（剔除原本就未使用的 allBooks/clusterForest/isTreeScope/scopeTitle；补入经参数传入的稳定 setSelectedNodeId）。
 */
import { useMemo, type Dispatch, type SetStateAction } from 'react';
import type { Node } from '@xyflow/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { type CanvasRFNode } from '../CanvasNode';
import { sourceKeyOf, cluNodeId, isCardStack, TREE_SIZE } from '../canvasTree';
import { estimateCollapsedSize, estimateCanvasNodeSize, CLUSTER_PADDING, type ClusterBox } from '../canvasLayout';
import { UNASSIGNED_ISLAND } from '../constants';
import { foldMergeGroups } from '../canvasMergeView';
import { type ConclusionCardData } from '../ConclusionCardNode';
import type { buildIslandLayout } from '../canvasIslands';
import { buildStationNodes } from '../canvasSpineAssembly';
import type { CanvasCluster, CanvasNode, CanvasScope, NodeDetail, NodeSubCard } from '@/services/canvasService';

type FoldResult = ReturnType<typeof foldMergeGroups>;

/**
 * BEV-333 白屏根修：节点初始尺寸兜底表（按 type）。
 * React Flow 对「无尺寸信息」的节点渲染为 visibility:hidden，等 ResizeObserver 测量后才显形；
 * 我们受控模式下每轮重建节点对象都会清掉内部测量值 → 全画布反复经历「隐身→补测→显形」，
 * 一旦补测通知丢失（真机已复现：ResizeObserver loop 报错同帧），全部节点永久卡在隐身态=画布空白。
 * 给每个节点填 initialWidth/initialHeight 后 nodeHasDimensions 恒为真，隐身态从机制上消失；
 * 估算值只影响未测量的首帧，真实尺寸测量后自动覆盖。优先取节点已声明的 style 数值尺寸。
 */
const INITIAL_DIM_FALLBACK: Record<string, { w: number; h: number }> = {
  canvasNode: { w: 240, h: 72 },
  conclusionCard: { w: 300, h: 160 },
  clusterTitleNode: { w: 200, h: 40 },
  treeStation: { w: 16, h: 16 },
  clusterGroup: { w: 320, h: 200 },
  islandRegion: { w: 400, h: 280 },
  pendingClusterBox: { w: 320, h: 200 },
  emptyCluster: { w: 340, h: 56 },
};

/** 给一批装配完的节点补 initialWidth/initialHeight（已带的不动） */
function withInitialDims(list: Node[]): Node[] {
  return list.map(n => {
    if (n.initialWidth != null && n.initialHeight != null) return n;
    const fb = INITIAL_DIM_FALLBACK[n.type ?? ''] ?? { w: 220, h: 64 };
    return {
      ...n,
      initialWidth: typeof n.style?.width === 'number' ? n.style.width : fb.w,
      initialHeight: typeof n.style?.height === 'number' ? n.style.height : fb.h,
    };
  });
}
type FocusLayout = {
  box: { x: number; y: number; w: number; h: number };
  childIds: string[];
  childPos: Map<string, { x: number; y: number }>;
} | null;

export function useCanvasNodes(opts: {
  foldedNodes: CanvasNode[];
  metaByPrimary: FoldResult['metaByPrimary'];
  clusterBoxes: Map<string, ClusterBox>;
  clusterById: Map<string, CanvasCluster>;
  islandLayout: ReturnType<typeof buildIslandLayout> | null;
  topCountByIsland: Map<string, number>;
  /** BEV-305：岛 → 成员卡总数（含子簇/折叠簇；useIslandLayout 按岛归属预聚合） */
  cardCountByIsland: Map<string, number>;
  /** 岛 → 全部簇总数（含子簇）；单簇岛底板隐形化用 */
  totalClusterCountByIsland: Map<string, number>;
  islandById: Map<string, { positionLocked: boolean }>;
  focusLayout: FocusLayout;
  focusClusterId: string | null;
  inFocus: boolean;
  islandMode: boolean;
  curateMode: boolean;
  scope: CanvasScope;
  onReadSource?: (bookId: string, seekMs?: number) => void;
  selectedClusterId: string | null;
  selectedNodeId: string | null;
  selectedFreeIds: Set<string>;
  highlightClusterId: string | null;
  lineageIds?: Set<string> | null; // BEV-305：血缘高亮
  recentClusterId: string | null;
  dismissedNewId: string | null;
  autoFocusNodeId: string | null;
  autoEditClusterId: string | null;
  expandedIds: Set<string>;
  setSelectedNodeId: Dispatch<SetStateAction<string | null>>;
  sourceColor: (key: string) => string;
  dimOpacity: (sourceKey: string) => number;
  handleSaveIslandTitle: (islandId: string, title: string) => void;
  handleTogglePin: (islandId: string) => void;
  /** BEV-333：解散岛（全层级拍平） */
  handleDisband: (islandId: string) => void;
  /** BEV-333 右键新建簇：空簇（0 卡岛）删除 */
  handleDeleteEmptyIsland: (islandId: string) => void;
  /** BEV-333 右键新建簇：新建瞬间岛名自动进入编辑 */
  autoEditIslandId: string | null;
  handleToggleCardExpand: (clusterId: string) => void;
  /** 进出进回归：卡头 chevron / 子簇胶囊 / 遗留子簇胶囊点击 → 打开详情页（setDetailClusterId） */
  handleOpenDetail: (clusterId: string) => void;
  handleCardReadOrigin: (clusterId: string) => void;
  handleAskFollowup: (nodeId: string) => void;
  handleEditSaveText: (nodeId: string, label: string) => void;
  handleEditSaveSubCard: (nodeId: string, sub: NodeSubCard | null) => void;
  handleEditSaveHeadline: (clusterId: string, headline: string) => void;
  handleEditSaveTitle: (clusterId: string, title: string) => void;
  handleAddSection: (clusterId: string, afterNodeId: string | null, label: string) => void;
  /** BEV-333 右键新建簇：空簇 CTA 建首个成员节点并进入命名 */
  handleAddFirstNode: (clusterId: string) => void;
  handleDeleteNodeById: (id: string) => void;
  requestDeleteCluster: (id: string) => void;
  handleDeleteNodeRow: (clusterId: string) => void;
  handleSaveClusterTitle: (clusterId: string, title: string) => void;
  handleExitFocus: (cid: string) => void;
  handleToggleExpand: (nodeId: string) => void;
  handleJumpToSource: (nodeId: string) => void;
  handleReadOrigin: (nodeId: string) => void | Promise<void>;
  handleSaveNodeInline: (id: string, label: string, detail: NodeDetail) => void;
  handleEnsureExpanded: (id: string) => void;
  /** BEV-333：卡片拖动 pointerdown 回调（卡头/胶囊上接） */
  onCardDragPointerDown?: (clusterId: string, isSoloIsland: boolean, islandId: string | undefined, e: React.PointerEvent) => void;
  /** BEV-333：拖动中的源子树 id 集（包括自身）；用于视觉半透明 */
  dragSrcSubtreeIds?: Set<string>;
  /** BEV-333：拖动中的目标卡 id；用于视觉高亮 */
  droptargetClusterId?: string | null;
  /** BEV-333：拖动中的目标岛 id；用于岛显形高亮 */
  droptargetIslandId?: string | null;
}) {
  const {
    foldedNodes, metaByPrimary, clusterBoxes, clusterById,
    islandLayout, topCountByIsland, cardCountByIsland, totalClusterCountByIsland, islandById,
    focusLayout, focusClusterId, inFocus, islandMode, curateMode, scope, onReadSource,
    selectedClusterId, selectedNodeId, selectedFreeIds, highlightClusterId, lineageIds, recentClusterId,
    dismissedNewId, autoFocusNodeId, autoEditClusterId, expandedIds, setSelectedNodeId,
    sourceColor, dimOpacity,
    handleSaveIslandTitle, handleTogglePin, handleDisband, handleDeleteEmptyIsland, autoEditIslandId, handleToggleCardExpand, handleOpenDetail, handleCardReadOrigin,
    handleAskFollowup, handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle,
    handleAddSection, handleAddFirstNode, handleDeleteNodeById, requestDeleteCluster, handleDeleteNodeRow, handleSaveClusterTitle, handleExitFocus,
    handleToggleExpand, handleJumpToSource, handleReadOrigin, handleSaveNodeInline, handleEnsureExpanded,
    onCardDragPointerDown,
    dragSrcSubtreeIds = new Set(),
    droptargetClusterId,
    droptargetIslandId,
  } = opts;
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const pendingPlacementIds = useCanvasStore(s => s.pendingPlacementIds);
  const flashClusterIds = useCanvasStore(s => s.flashClusterIds);
  const unmergeMember = useCanvasStore(s => s.unmergeMember);
  const setMergePrimary = useCanvasStore(s => s.setMergePrimary);

  // 第一层 useMemo：稳定的结构装配（clusters/nodes/foldedNodes → 基础节点数组）
  // 仅依赖结构数据，不依赖易变的选中/高亮状态；避免每次选择都重算布局
  const baseNodes: Node[] = useMemo(() => {
    const groups: Node[] = [];
    const children: CanvasRFNode[] = [];
    const pills: Node[] = [];

    if (islandMode && !inFocus && islandLayout) {
      // ── 群岛概览：软轮廓区 + 簇 pill（无中心主题节点、无放射边；主题降为 header chip）──
      for (const ib of islandLayout.islands) {
        const realIsland = ib.id !== UNASSIGNED_ISLAND;
        groups.push({
          // BEV-333 返工二轮：岛体恢复 RF 拖动（簇和节点一样可整体拖动，落点隐式固定）；
          // 卡片的结构改动（换簇/换岛）仍走 useCardDrag，两者作用对象不同（岛体 vs 卡）不冲突
          id: 'island:' + ib.id, type: 'islandRegion', draggable: realIsland, selectable: false,
          position: { x: ib.x, y: ib.y },
          // pill 在更高 z 层仍可点，岛外空白仍可平移
          style: { width: ib.w, height: ib.h }, zIndex: 0,
          data: {
            islandId: ib.id, title: ib.title,
            clusterCount: topCountByIsland.get(ib.id) ?? 0,
            cardCount: cardCountByIsland.get(ib.id) ?? 0,
            totalClusterCount: totalClusterCountByIsland.get(ib.id) ?? 0,
            editable: realIsland,
            pinned: islandById.get(ib.id)?.positionLocked ?? false,
            // BEV-333 右键新建簇：新建瞬间岛名自动进入编辑
            autoEditTitle: autoEditIslandId === ib.id,
            onSaveTitle: handleSaveIslandTitle,
            onTogglePin: handleTogglePin,
            onDisband: handleDisband,
            onDeleteEmpty: handleDeleteEmptyIsland,
          },
        });
      }
      for (const c of clusters) {
        const cr = islandLayout.pos.get(cluNodeId(c.id));
        if (!cr) continue;
        // BEV-297：统一卡片簇（哨兵 'card'）——成员节点直接渲 CanvasNode（结论即卡头，与原型 B 一致），
        // 竖排堆叠（整合保留的用户板块跟在主卡下方）；展开态走簇级 cardExpanded（与结论卡同一持久化开关）。
        // 子簇（子话题）折叠态不走本分支：落到下方遗留分支渲 BEV-295 胶囊，点击 → 详情面板下钻。
        if (isCardStack(c)) {
          const members = foldedNodes
            .filter(n => n.clusterId === c.id)
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
          // BEV-333 右键新建簇：0 成员空簇渲 EmptyClusterNode 底板（标题双击改名 + 虚线 CTA 建首节点）。
          // 空簇合法存在（新建逻辑定稿：回收只在删除动作后触发），不渲会导致刚建的簇凭空消失。
          if (members.length === 0) {
            pills.push({
              id: cluNodeId(c.id), type: 'emptyCluster', draggable: false, selectable: false,
              position: { x: cr.x, y: cr.y },
              style: { width: cr.w, height: cr.h, opacity: dimOpacity(sourceKeyOf(c)) }, zIndex: 3,
              data: {
                clusterId: c.id,
                onAddFirstNode: handleAddFirstNode,
              },
            });
            continue;
          }
          // 进出进回归：就地展开退役——卡恒折叠（阅读/编辑进详情页），存量 cardExpanded=true 不再生效
          const expanded = false;
          let dy = 0;
          for (const n of members) {
            // 卡头（orderIndex 最小成员）渲话题标题；多成员卡的非卡头（整合保留的用户板块）维持旧渲染
            const isHead = n === members[0];
            const headTitle = c.title ?? ''; // title 为空也走话题模式（显占位提示命名，不回退结论）
            pills.push({
              id: n.id, type: 'canvasNode', draggable: false, selectable: false,
              position: { x: cr.x, y: cr.y + dy },
              // 展开卡抬到 1000（与聚焦/游离分支同约定）：岛间重叠时邻岛胶囊不得盖在展开内容上
              style: { opacity: dimOpacity(sourceKeyOf(c)) }, zIndex: expanded ? 1000 : 3,
              // BEV-333：解散脉冲（仅卡头节点）
              className: isHead && flashClusterIds.has(c.id) ? 'canvas-orphan-flash' : undefined,
              data: {
                label: n.label, detail: n.detail, expanded,
                // BEV-297+：卡头渲话题标题(cluster.title)而非结论；改标题落到簇 title（不写结论 label）
                // BEV-305：折叠簇的隐藏后代数（卡头「+N」徽章）只装给卡头
                // BEV-333：卡头删除按钮删整簇（单节点卡）或单节点（多节点卡保留板块）；卡头 pointerdown 触发拖动
                ...(isHead ? {
                  cardTitle: headTitle,
                  onSaveCardTitle: (t: string) => handleEditSaveTitle(c.id, t),
                  hiddenDescendants: islandLayout?.hiddenCounts?.get(cluNodeId(c.id)) ?? 0,
                  onDeleteNodeRow: members.length === 1 ? handleDeleteNodeRow : undefined,
                  onDragPointerDown: (e: React.PointerEvent) => {
                    const isSoloIsland = (totalClusterCountByIsland.get(c.islandId || '') ?? 0) === 1;
                    onCardDragPointerDown?.(c.id, isSoloIsland, c.islandId || undefined, e);
                  },
                } : {}),
                hasSource: !!c.sourceMessageId,
                clusterId: c.id, // 供第二层 memo 做「选簇 → 成员联动亮」比对
                selected: false, // 由第二层 memo 根据状态覆盖
                editable: !curateMode,
                // BEV-333 公民统一：新建笔记卡（单卡簇）挂载即聚焦卡头命名（命名写簇 title）
                autoFocusTitle: autoFocusNodeId === n.id,
                // 进出进回归：折叠卡点 chevron → 打开详情页阅读（就地展开退役）
                onToggleExpand: () => handleOpenDetail(c.id),
                onJumpToSource: handleJumpToSource,
                onAskFollowup: handleAskFollowup,
                onReadOrigin: handleReadOrigin,
                onSaveNode: handleSaveNodeInline,
                // 单节点卡删节点 = 删卡（走删簇确认）；多节点（整合保留板块）只删该节点
                onDeleteNode: members.length === 1
                  ? () => requestDeleteCluster(c.id)
                  : handleDeleteNodeById,
                onSelect: setSelectedNodeId,
                merge: metaByPrimary.get(n.id),
                onUnmergeMember: unmergeMember, onSetMergePrimary: setMergePrimary,
              } as unknown as Record<string, unknown>,
            });
            dy += estimateCanvasNodeSize(n, expanded, isHead ? headTitle : undefined).h + 12;
          }
          continue;
        }
        if (c.archetype) {
          // BEV-285 阶段2：卡簇渲成「结论卡」（替代折叠 pill）；要点按 orderIndex 排序
          const cardItems = foldedNodes
            .filter(n => n.clusterId === c.id)
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
            .map(n => ({ id: n.id, label: n.label, slot: n.slot ?? null, subCard: n.detail?.subCard ?? null }));
          const isChild = c.parentClusterId != null;
          const hiddenDescendants = islandLayout?.hiddenCounts?.get(cluNodeId(c.id)) ?? 0; // BEV-305
          const cardData: ConclusionCardData = {
            clusterId: c.id, title: c.title, headline: c.headline ?? null, archetype: c.archetype,
            loopNote: c.loopNote ?? null,
            // BEV-295：子簇 = 「子话题」旁挂卡；折叠态渲成胶囊（只出徽章+主题），点击逐层下钻
            isChild,
            parentTitle: isChild ? (clusterById.get(c.parentClusterId!)?.title ?? null) : null,
            capsule: isChild, // 进出进回归：子簇恒胶囊（点击进详情页），不再因 cardExpanded 变完整卡
            items: cardItems, isSelected: false, // 由第二层 memo 根据状态覆盖
            isPlacing: pendingPlacementIds.has(c.id),
            // 子簇胶囊点击 → 详情页下钻（进出进回归）；遗留顶层完整卡保留自身收展（存量不折腾）
            expanded: !!c.cardExpanded, onToggleExpand: isChild ? handleOpenDetail : handleToggleCardExpand,
            onReadOrigin: handleCardReadOrigin,
            onAskFollowup: handleAskFollowup, // BEV-294 / PR4：复用 BEV-132 锚点追问（要点级 + 卡级）
            hiddenDescendants, // BEV-305：折叠簇的隐藏后代数（用于「+N」徽章）
            // BEV-294 / PR6：编辑模式（策展模式下关闭，避免与合并/审阅操作打架）
            onDeleteNodeRow: handleDeleteNodeRow,
            // BEV-333：胶囊点击拖动（判断是否单簇岛）
            onDragPointerDown: (e: React.PointerEvent) => {
              const isSoloIsland = (totalClusterCountByIsland.get(c.islandId || '') ?? 0) === 1;
              onCardDragPointerDown?.(c.id, isSoloIsland, c.islandId || undefined, e);
            },
            ...(curateMode ? {} : {
              onEditSaveText: handleEditSaveText, onEditSaveSubCard: handleEditSaveSubCard,
              onEditSaveHeadline: handleEditSaveHeadline, onEditSaveTitle: handleEditSaveTitle,
              onAddSection: handleAddSection, onDeleteSection: handleDeleteNodeById,
            }),
          };
          pills.push({
            id: cluNodeId(c.id), type: 'conclusionCard', draggable: false, selectable: false,
            position: { x: cr.x, y: cr.y },
            // 胶囊态用布局给的 pill 定高（h-full 撑满）；完整卡高度由内容自撑
            style: { width: cr.w, ...(cardData.capsule ? { height: cr.h } : {}), opacity: dimOpacity(sourceKeyOf(c)) },
            // 展开的遗留结论卡同样抬 1000（与 card 卡堆/聚焦/游离分支同约定），防邻岛胶囊压脸
            zIndex: c.cardExpanded ? 1000 : 3,
            // BEV-333：解散脉冲
            className: flashClusterIds.has(c.id) ? 'canvas-orphan-flash' : undefined,
            data: cardData as unknown as Record<string, unknown>,
          });
          continue;
        }
        pills.push({
          // BEV-333：遗留版式 pill 不再 RF 拖动换岛（旧路径退役；遗留卡暂不参与新拖动，存量不迁移口径）
          id: cluNodeId(c.id), type: 'clusterTitleNode', draggable: false, selectable: false,
          position: { x: cr.x, y: cr.y }, style: { width: cr.w, height: cr.h, opacity: dimOpacity(sourceKeyOf(c)) }, zIndex: 3,
          // BEV-333：解散脉冲
          className: flashClusterIds.has(c.id) ? 'canvas-orphan-flash' : undefined,
          data: {
            label: c.title ?? '', color: sourceColor(sourceKeyOf(c)),
            collapsed: true,
            nodeCount: foldedNodes.filter(n => n.clusterId === c.id).length,
            clusterId: c.id, // 供第二层 memo 做选中比对
            selected: false, // 由第二层 memo 根据状态覆盖
            isPlacing: pendingPlacementIds.has(c.id),
            hiddenDescendants: islandLayout?.hiddenCounts?.get(cluNodeId(c.id)) ?? 0, // BEV-305：折叠簇的隐藏后代数（用于「+N」徽章）
          },
        });
      }
    } else if (inFocus && focusLayout && focusClusterId) {
      // ── 聚焦：F 大框 + F 内容节点 + F 直接子簇 pill ──
      const F = focusClusterId;
      const cluster = clusterById.get(F);
      const box = clusterBoxes.get(F);
      if (cluster && box) {
        groups.push({
          id: F, type: 'clusterGroup', draggable: false,
          position: { x: focusLayout.box.x, y: focusLayout.box.y },
          data: {
            onRequestDelete: requestDeleteCluster,
            isSelected: false, // 由第二层 memo 根据状态覆盖
            isHighlighted: false, // 由第二层 memo 根据状态覆盖
            isNew: recentClusterId === F && dismissedNewId !== F,
            title: cluster.title ?? '',
            onSaveTitle: handleSaveClusterTitle,
            autoEditTitle: autoEditClusterId === F,
            sourceBookId: scope.kind === 'project' ? cluster.bookId : null,
            onReadSource,
            onToggleCollapse: handleExitFocus,
          },
          zIndex: 0,
          style: { width: box.width, height: box.height },
        });
        for (const n of foldedNodes) {
          if (n.clusterId !== F) continue;
          const isExpanded = expandedIds.has(n.id);
          children.push({
            id: n.id, type: 'canvasNode', parentId: F,
            position: { x: n.positionX + box.offsetX, y: n.positionY + box.offsetY },
            data: {
              label: n.label, detail: n.detail, expanded: isExpanded,
              hasSource: !!cluster.sourceMessageId,
              selected: false, // 由第二层 memo 根据状态覆盖
              editable: true,
              autoFocusTitle: autoFocusNodeId === n.id,
              onToggleExpand: handleToggleExpand, onJumpToSource: handleJumpToSource,
              onAskFollowup: handleAskFollowup, onReadOrigin: handleReadOrigin,
              onSaveNode: handleSaveNodeInline, onDeleteNode: handleDeleteNodeById,
              onSelect: setSelectedNodeId, onEnsureExpanded: handleEnsureExpanded,
              merge: metaByPrimary.get(n.id), onUnmergeMember: unmergeMember,
              onSetMergePrimary: setMergePrimary
            },
            zIndex: isExpanded ? 1000 : 2,
            selectable: curateMode, deletable: false,
          });
        }
      }
      // F 的直接子簇 pill（右列，可继续钻入）
      for (const cid of focusLayout.childIds) {
        const cc = clusterById.get(cid);
        const p = focusLayout.childPos.get(cid);
        if (!cc || !p) continue;
        pills.push({
          id: cluNodeId(cid), type: 'clusterTitleNode', draggable: false, selectable: false,
          position: { x: p.x, y: p.y }, style: { width: TREE_SIZE.cluster.w, height: TREE_SIZE.cluster.h }, zIndex: 3,
          data: {
            label: cc.title ?? '', color: sourceColor(sourceKeyOf(cc)),
            collapsed: true,
            nodeCount: foldedNodes.filter(n => n.clusterId === cid).length,
            selected: false,
            hiddenDescendants: islandLayout?.hiddenCounts?.get(cluNodeId(cid)) ?? 0, // BEV-305：折叠簇的隐藏后代数
          },
        });
      }
    }


    // 书卡职责已并入顶部范围切换器（点卡进单书画布 / 悬停「阅读·并入画布」），
    // 画布不再渲染书的内容节点——主题画布只剩概念节点与连线（更干净，且书卡不参与连线）。

    // BEV-153：游离节点（不属任何簇）→ 顶层节点，按绝对坐标渲染
    const freeNodes: CanvasRFNode[] = [];
    for (const n of foldedNodes) {
      if (n.clusterId !== null || n.nodeType === 'content') continue;
      const isExpanded = expandedIds.has(n.id);
      freeNodes.push({
        id: n.id,
        type: 'canvasNode',
        position: { x: n.positionX, y: n.positionY },
        data: {
          label: n.label,
          detail: n.detail,
          expanded: isExpanded,
          // BEV-333 三态统一：游离节点渲同款白 pill（折叠单行标题，与卡头/解散产物无差别）
          freePill: true,
          hasSource: false,
          selected: false, // 由第二层 memo 根据状态覆盖
          editable: true,
          autoFocusTitle: autoFocusNodeId === n.id,
          onToggleExpand: handleToggleExpand,
          onJumpToSource: handleJumpToSource,
          onAskFollowup: handleAskFollowup,
          onSaveNode: handleSaveNodeInline,
          onDeleteNode: handleDeleteNodeById,
          onSelect: setSelectedNodeId,
          onEnsureExpanded: handleEnsureExpanded,
          merge: metaByPrimary.get(n.id),
          onUnmergeMember: unmergeMember,
          onSetMergePrimary: setMergePrimary
        },
        zIndex: isExpanded ? 1000 : 2, // 节点卡恒高于连线(1)，连线永不遮挡节点
        selectable: true, // 仅游离节点可被框选成簇（簇/簇内子节点保持 false）
        deletable: false,
      });
    }

    // BEV-178：框选 ≥2 个游离节点松手后，留一个「刚好包住选中节点」的待成簇框（呼吸态 + 按 ⏎ 提示）。
    // 纯展示节点：低层、不可选/不可拖、pointer-events:none（组件内），按 Enter 才成簇。
    const pendingBoxNodes: Node[] = [];
    if (selectedFreeIds.size >= 2) {
      const picked = nodes.filter(n => n.clusterId === null && selectedFreeIds.has(n.id));
      if (picked.length >= 2) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of picked) {
          const { w, h } = estimateCollapsedSize(n);
          minX = Math.min(minX, n.positionX);
          minY = Math.min(minY, n.positionY);
          maxX = Math.max(maxX, n.positionX + w);
          maxY = Math.max(maxY, n.positionY + h);
        }
        pendingBoxNodes.push({
          id: '__pending_cluster_box__',
          type: 'pendingClusterBox',
          position: { x: minX - CLUSTER_PADDING, y: minY - CLUSTER_PADDING },
          data: { count: picked.length },
          zIndex: 1, // 簇底(0) < 待成簇框(1) ≈ 连线，恒低于节点卡(2)，不遮挡节点内容
          // pointer-events:none 让框不拦截鼠标——下方节点照常可点、可框选
          style: { width: maxX - minX + CLUSTER_PADDING * 2, height: maxY - minY + CLUSTER_PADDING * 2, pointerEvents: 'none' },
          selectable: false,
          draggable: false,
          deletable: false,
          focusable: false,
        });
      }
    }

    // BEV-305：树形岛的站点节点
    const stationNodes = islandMode && islandLayout?.stations
      ? buildStationNodes(islandLayout, clusters, clusterById)
      : [];

    // group 父节点必须排在 child 之前，否则 React Flow 报 "parent node not found"
    return withInitialDims([...pills, ...stationNodes, ...groups, ...pendingBoxNodes, ...children, ...freeNodes]);
  }, [clusters, nodes, foldedNodes, metaByPrimary, unmergeMember, setMergePrimary, clusterBoxes, expandedIds, autoFocusNodeId, autoEditClusterId, curateMode, scope.kind, onReadSource, handleToggleExpand, handleJumpToSource, handleAskFollowup, handleReadOrigin, handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle, sourceColor, dimOpacity, clusterById, inFocus, focusLayout, focusClusterId, handleExitFocus, requestDeleteCluster, handleDeleteNodeRow, islandMode, islandLayout, topCountByIsland, cardCountByIsland, totalClusterCountByIsland, handleSaveIslandTitle, islandById, handleTogglePin, handleDisband, handleDeleteEmptyIsland, autoEditIslandId, pendingPlacementIds, flashClusterIds, recentClusterId, dismissedNewId, setSelectedNodeId, handleCardReadOrigin, handleToggleCardExpand, handleOpenDetail, handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection, handleAddFirstNode, selectedFreeIds, onCardDragPointerDown]);

  // 第二层 useMemo：仅应用选中/高亮状态到已装配节点
  // 只依赖易变状态，使用浅拷贝叠加外观字段——避免重复遍历结构
  const rfNodes: Node[] = useMemo(() => {
    const result: Node[] = [];
    for (const node of baseNodes) {
      const updated = { ...node, data: { ...node.data } };

      // 应用易变状态：selected / isSelected / isHighlighted / isLineage + BEV-333 拖动视觉
      // 「选簇 → 联动亮」只对第一层显式装配了 data.clusterId 的节点生效（card 簇成员、群岛簇 pill）；
      // 聚焦子节点/子簇 pill/游离节点不装配该字段（与拆分前语义一致，不因选簇而亮）。
      // clusterId 可能为 null（游离节点），必须判非空，否则 selectedClusterId 为 null 时 null === null 全亮。
      if (node.type === 'canvasNode') {
        const cid = (node.data as any).clusterId;
        (updated.data as any).selected = selectedNodeId === node.id || (cid != null && selectedClusterId === cid) || selectedFreeIds.has(node.id);
        (updated.data as any).isLineage = cid != null && lineageIds?.has(cid); // BEV-305
        // BEV-333：拖动视觉——drag-src 半透明 + drop-target 高亮
        if (dragSrcSubtreeIds.size > 0 && cid != null && dragSrcSubtreeIds.has(cid)) {
          const baseCls = (updated.className as string) || '';
          updated.className = (baseCls + ' canvas-drag-src').trim();
        }
        if (droptargetClusterId && cid === droptargetClusterId) {
          const baseCls = (updated.className as string) || '';
          updated.className = (baseCls + ' canvas-drop-target').trim();
        }
      } else if (node.type === 'conclusionCard') {
        const cid = (node.data as any).clusterId;
        (updated.data as any).isSelected = selectedClusterId === cid;
        (updated.data as any).isLineage = cid != null && lineageIds?.has(cid); // BEV-305
        // BEV-333：拖动视觉
        if (dragSrcSubtreeIds.size > 0 && dragSrcSubtreeIds.has(cid)) {
          const baseCls = (updated.className as string) || '';
          updated.className = (baseCls + ' canvas-drag-src').trim();
        }
        if (droptargetClusterId === cid) {
          const baseCls = (updated.className as string) || '';
          updated.className = (baseCls + ' canvas-drop-target').trim();
        }
      } else if (node.type === 'clusterTitleNode') {
        const cid = (node.data as any).clusterId;
        (updated.data as any).selected = cid != null && selectedClusterId === cid;
        (updated.data as any).isLineage = cid != null && lineageIds?.has(cid); // BEV-305
        // BEV-333：拖动视觉
        if (dragSrcSubtreeIds.size > 0 && cid != null && dragSrcSubtreeIds.has(cid)) {
          const baseCls = (updated.className as string) || '';
          updated.className = (baseCls + ' canvas-drag-src').trim();
        }
        if (droptargetClusterId && cid === droptargetClusterId) {
          const baseCls = (updated.className as string) || '';
          updated.className = (baseCls + ' canvas-drop-target').trim();
        }
      } else if (node.type === 'treeStation') {
        const cid = (node.data as any).clusterId;
        (updated.data as any).isLineage = cid != null && lineageIds?.has(cid); // BEV-305
      } else if (node.type === 'clusterGroup') {
        (updated.data as any).isSelected = selectedClusterId === node.id;
        (updated.data as any).isHighlighted = highlightClusterId === node.id;
      } else if (node.type === 'islandRegion') {
        // BEV-333：隐形岛显形高亮
        // 岛节点 id 带 'island:' 前缀，落点给的是裸岛 id——比对必须补前缀，否则高亮/隐形岛显形永不生效
        (updated.data as any).isDropTarget = droptargetIslandId != null && node.id === 'island:' + droptargetIslandId;
      }

      result.push(updated);
    }
    return result;
  }, [baseNodes, selectedClusterId, selectedNodeId, selectedFreeIds, highlightClusterId, lineageIds, dragSrcSubtreeIds, droptargetClusterId, droptargetIslandId]);

  return rfNodes;
}
