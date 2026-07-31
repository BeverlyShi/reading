/** canvasStore/nodes.ts — 节点位置/内容/删除 + fork/exclude 撤销（落库 + 同步内存/重读）。 */
import * as svc from '@/services/canvasService';
import type { CanvasSlice, CanvasStore } from './types';

type NodesSlice = Pick<CanvasStore,
  | 'updateNodePosition' | 'updateNodeContent' | 'patchNodeSections' | 'removeNode' | 'unforkNode' | 'restoreExcluded'>;

export const createNodesSlice: CanvasSlice<NodesSlice> = (set, get) => ({
  updateNodePosition: async (nodeId, x, y, locked = true) => {
    // 难点2 写侧：project 镜头坐标写 canvas_layout（绝对），book 镜头写列（相对簇）；内存更新两镜头一致
    const scope = get().scope;
    if (scope?.kind === 'project') await svc.upsertLayout(scope, 'node', nodeId, x, y, locked);
    else await svc.updateNodePosition(nodeId, x, y, locked);
    set(state => {
      // BEV-174：簇自动摆放走的是 updateClusterPosition，不经过此函数 → 这里命中必是用户拖节点 → 清「新」标
      const node = state.nodes.find(n => n.id === nodeId);
      const clearRecent = !!state.recentClusterId && node?.clusterId === state.recentClusterId;
      return {
        nodes: state.nodes.map(n =>
          n.id === nodeId ? { ...n, positionX: x, positionY: y, positionLocked: locked } : n),
        ...(clearRecent ? { recentClusterId: null } : {}),
      };
    });
  },

  // 旧 addNode（BEV-153 建游离节点）已随公民统一退役——新建一律走 createNoteIsland。

  updateNodeContent: async (nodeId, label, detail) => {
    const scope = get().scope;
    const node = get().nodes.find(n => n.id === nodeId);
    // BEV-294 / PR6：结论卡板块（所属簇 archetype 非空）不走 fork——卡是一个整体，
    // 项目全景里编辑它就是改这张卡本身；fork 出的副本 clusterId=null 会让板块从卡上消失。
    // 'card' 哨兵簇同样豁免（详情页空白页修复）：BEV-297 原先让 card 节点照走 fork，
    // 但 card 卡的渲染（画布卡堆/详情页）全按「簇成员」过滤——副本无簇 = 整卡内容凭空消失，
    // 且已落库、重启不愈。故凡有簇归属的卡类节点一律就地编辑（主题镜头改它 = 改原书那张卡）。
    const sectionArch = node?.clusterId ? get().clusters.find(c => c.id === node.clusterId)?.archetype : null;
    const isCardSection = sectionArch != null;
    // 议题1 派生（BEV-172）：项目镜头下编辑「引用节点」(book 锚) 的瞬间 = fork 为项目副本，编辑落到副本。
    // 书镜头、或已是项目副本/归纳节点(project 锚)，走常规改内容。
    if (scope?.kind === 'project' && node && node.bookId != null && !isCardSection) {
      const copy = await svc.forkReferenceNode(scope.id, nodeId, label, detail);
      set(state => ({
        // 原引用节点在项目里被副本替换（原位）
        nodes: state.nodes.map(n => (n.id === nodeId ? copy : n)),
        // 内存里指向原节点的 project 研究边改连到副本（与 Rust 改库一致；book 锚边不动）
        edges: state.edges.map(e => {
          if (e.projectId == null) return e;
          let ne = e;
          if (e.sourceKind === 'node' && e.sourceNodeId === nodeId) ne = { ...ne, sourceNodeId: copy.id };
          if (e.targetKind === 'node' && e.targetNodeId === nodeId) ne = { ...ne, targetNodeId: copy.id };
          return ne;
        }),
      }));
      return;
    }
    await svc.updateNode(nodeId, label, detail);
    set(state => {
      const node = state.nodes.find(n => n.id === nodeId);
      const clearRecent = !!state.recentClusterId && node?.clusterId === state.recentClusterId;
      return {
        nodes: state.nodes.map(n =>
          n.id === nodeId ? { ...n, label, detail, nodeSource: 'user' } : n),
        ...(clearRecent ? { recentClusterId: null } : {}),
      };
    });
  },

  // 第二段·卡片分支补积木：只写 detail_json，不碰 label/node_source/recentClusterId，不走 project fork
  //（AI 补全不是用户编辑，不应在项目镜头下派生副本；已落地节点就地补内容）。
  patchNodeSections: async (nodeId, sections) => {
    const node = get().nodes.find(n => n.id === nodeId);
    if (!node) { console.debug('[canvas] patchNodeSections：节点不存在，跳过', nodeId); return; }
    if (node.nodeSource === 'user') { console.debug('[canvas] patchNodeSections：节点已被用户编辑，跳过', nodeId); return; }
    if (node.detail?.sections?.length) { console.debug('[canvas] patchNodeSections：节点已有 sections，跳过', nodeId); return; }
    const nextDetail = { ...node.detail, role: 'concept' as const, sections, summary: node.detail?.summary ?? '' };
    // 先落库、再改内存：落位判定的 reload() 会全量重读覆盖内存，顺序不可颠倒
    await svc.updateNodeDetailAuto(nodeId, nextDetail);
    set(state => ({
      nodes: state.nodes.map(n => (n.id === nodeId ? { ...n, detail: nextDetail } : n)),
    }));
  },

  removeNode: async (nodeId) => {
    const scope = get().scope;
    const node = get().nodes.find(n => n.id === nodeId);
    // BEV-294 / PR6：结论卡板块不走 exclude（同 updateNodeContent 的 fork 豁免）——直接物理删
    // BEV-297：'card' 哨兵簇除外——注意与 updateNodeContent 口径「有意不同」：
    // 编辑已改为就地落原书（fork 副本无簇会掏空整卡），但删除保留 exclude（项目内隐藏、
    // 原书不动、可撤销）——删除若也穿透到原书破坏性更大，且多成员卡隐藏单成员语义自洽。
    const removeArch = node?.clusterId ? get().clusters.find(c => c.id === node.clusterId)?.archetype : null;
    const isCardSection = removeArch != null && removeArch !== 'card';
    // 项目镜头删「引用节点」(book 锚) = exclude 项目内隐藏（原书不动、可撤销）；否则物理删节点+端点边
    if (scope?.kind === 'project' && node && node.bookId != null && !isCardSection) {
      await svc.excludeReferenceNode(scope.id, nodeId);
    } else {
      await svc.deleteNode(nodeId);
    }
    set(state => {
      // BEV-174：删的若是「新」标簇里的节点，视为已动过 → 清「新」标
      const clearRecent = !!state.recentClusterId && node?.clusterId === state.recentClusterId;
      return {
        nodes: state.nodes.filter(n => n.id !== nodeId),
        // 端点命中即删：删/隐藏节点后，内存里它身上的边一并撤下（与读侧 assembleCanvas 端点失活降级一致）
        edges: state.edges.filter(e =>
          !(e.sourceKind === 'node' && e.sourceNodeId === nodeId) &&
          !(e.targetKind === 'node' && e.targetNodeId === nodeId)),
        ...(clearRecent ? { recentClusterId: null } : {}),
      };
    });
  },

  unforkNode: async (originalNodeId) => {
    const scope = get().scope;
    if (scope?.kind !== 'project') return;
    await svc.unforkReferenceNode(scope.id, originalNodeId);
    await get().loadScope(scope); // 重读对齐：副本删除、引用节点回归、研究边还原
  },

  restoreExcluded: async (nodeId) => {
    const scope = get().scope;
    if (scope?.kind !== 'project') return;
    await svc.restoreExcludedNode(scope.id, nodeId);
    await get().loadScope(scope); // 重读对齐：被隐藏的引用节点重新出现
  },

});
