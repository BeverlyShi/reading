/**
 * useCanvasEdges —— 数据 → React Flow 边 + 锚点解析 + 翻边（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - nodeCenterById：节点/簇绝对中心表，给「空锚点」的边按当前位置实时算朝向（BEV-213）
 * - resolveHandles：空锚点边按两端中心算相邻边；有锚点忠实保留
 * - rfEdges：真实关系边（簇线/锚点线/关系线）+ 分析中临时边 + 群岛归属枝 + 聚焦归属枝
 * - flipEdgeAnchors：拖动后把背向对方的锚点翻到朝向边（供 onNodeDragStop 调用）
 *
 * edges/clusters 与 updateEdgeHandles 内部自取，getInternalNode 取自 useReactFlow；其余派生数据/flags 经 opts 传入。
 * 所有依赖数组与原实现逐字一致。
 */
import { useCallback, useMemo } from 'react';
import { MarkerType, useReactFlow, type Edge } from '@xyflow/react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { redirectEdgesToPrimary } from '../canvasMergeView';
import { estimateCollapsedSize, facingSide, staggerPosition, type ClusterBox } from '../canvasLayout';
import { cluNodeId, isCardStack } from '../canvasTree';
import { reanchor } from '../constants';
import { buildSpineEdges, applyLineageHighlightToEdge } from '../canvasSpineAssembly';
import type { buildIslandLayout } from '../canvasIslands';
import type { CanvasNode } from '@/services/canvasService';

type IslandLayout = ReturnType<typeof buildIslandLayout> | null;

export function resolveVisibleRelationEndpoint(
  kind: 'node' | 'cluster',
  id: string,
  clusterEndpointById: Map<string, string>,
  visibleNodeIds: Set<string>,
) {
  return kind === 'cluster'
    ? (clusterEndpointById.get(id) ?? null)
    : (visibleNodeIds.has(id) ? id : null);
}

export function useCanvasEdges(opts: {
  foldedNodes: CanvasNode[];
  clusterBoxes: Map<string, ClusterBox>;
  nodeById: Map<string, CanvasNode>;
  primaryByMember: Map<string, string>;
  isTreeScope: boolean;
  inFocus: boolean;
  focusLayout: { childIds: string[] } | null;
  focusClusterId: string | null;
  islandMode: boolean;
  islandLayout: IslandLayout;
  /** 研究主题的大纲镜头：子级/存量大纲簇同样渲染完整卡片。 */
  outlineMode?: boolean;
  pendingEdge: { source: string; target: string } | null;
  lineageIds?: Set<string> | null; // BEV-305：血缘高亮
}) {
  const {
    foldedNodes, clusterBoxes, nodeById, primaryByMember,
    isTreeScope, inFocus, focusLayout, focusClusterId,
    islandMode, islandLayout, outlineMode = false, pendingEdge, lineageIds,
  } = opts;
  const edges = useCanvasStore(s => s.edges);
  const clusters = useCanvasStore(s => s.clusters);
  const updateEdgeHandles = useCanvasStore(s => s.updateEdgeHandles);
  const { getInternalNode } = useReactFlow();

  // BEV-213：节点/簇的绝对中心表——给「空锚点」的边在渲染时按当前位置实时算朝向边
  //（提炼边/追问边/旧边都没显式锚点 → 自动贴相邻边；有锚点的手动/翻边边则忠实保留）。
  // 位置算法与 rfNodes 一致：簇内子节点绝对中心 = 簇原点 + 相对坐标 + 半尺寸。
  const nodeCenterById = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>();
    // 优化：先建 clusterId → nodes[] 索引，避免 O(N×C) 平方复杂度
    const nodesByCluster = new Map<string, typeof foldedNodes>();
    for (const n of foldedNodes) {
      if (n.clusterId === null) continue;
      if (!nodesByCluster.has(n.clusterId)) {
        nodesByCluster.set(n.clusterId, []);
      }
      nodesByCluster.get(n.clusterId)!.push(n);
    }

    clusters.forEach((cluster, i) => {
      const members = nodesByCluster.get(cluster.id) ?? [];
      if (members.length === 0) return;
      const box = clusterBoxes.get(cluster.id)!;
      const origin = staggerPosition(cluster, i);
      m.set(cluster.id, { x: origin.x - box.offsetX + box.width / 2, y: origin.y - box.offsetY + box.height / 2 });
      for (const n of members) {
        const { w, h } = estimateCollapsedSize(n);
        m.set(n.id, { x: origin.x + n.positionX + w / 2, y: origin.y + n.positionY + h / 2 });
      }
    });
    for (const n of foldedNodes) {
      if (n.clusterId !== null || n.nodeType === 'content') continue;
      const { w, h } = estimateCollapsedSize(n);
      m.set(n.id, { x: n.positionX + w / 2, y: n.positionY + h / 2 });
    }
    return m;
  }, [clusters, foldedNodes, clusterBoxes]);

  // 空锚点边 → 按两端当前中心算相邻边；有锚点 → 忠实保留
  const resolveHandles = useCallback((e: { sourceHandle: string | null; targetHandle: string | null }, source: string, target: string) => {
    // BEV-251 tree 概览镜头：端点可能被重定向成 pill，朝向无意义 → 交给 RF 默认路由。
    // 但聚焦态（inFocus）画的是真实「簇内节点关系边」，两端都是真节点（同簇、共享原点偏移，
    // 相对向量稳定）→ 仍按朝向贴相邻边，否则空锚点会落到默认把手（top）使连线绕到卡片顶部。
    // BEV-297：概览放行的 'card' 成员边保留拉线时的锚点（nodeCenterById 用的是旧自由布局
    // 坐标系，群岛模式下算朝向会错边，故有锚点忠实保留、无锚点交 RF 默认路由）。
    if (isTreeScope && !inFocus) {
      return { sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined };
    }
    const sc = nodeCenterById.get(source);
    const tc = nodeCenterById.get(target);
    const facing = sc && tc;
    return {
      sourceHandle: e.sourceHandle ?? (facing ? facingSide(sc!, tc!) : undefined),
      targetHandle: e.targetHandle ?? (facing ? facingSide(tc!, sc!) : undefined),
    };
  }, [nodeCenterById, isTreeScope, inFocus]);

  // BEV-297：'card' 簇在画布上没有 `clu:` 容器节点（只渲成员 CanvasNode），群岛树枝边
  // 若仍挂 cluNodeId 会被 RF 静默丢弃 → 这里把端点重定向到卡头节点（orderIndex 最小成员）。
  // CanvasNode 的把手 id 是 'right'/'left'（非 pill 的 's-right'/'t-left'），随端点一并换。
  const cardHeadByCluKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of clusters) {
      // 仅渲成「卡片堆」的 'card' 簇才重定向；子簇折叠态渲胶囊（有 clu: 节点），端点保持原样
      if (!isCardStack(c, outlineMode)) continue;
      const head = foldedNodes
        .filter(n => n.clusterId === c.id)
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))[0];
      if (head) m.set(cluNodeId(c.id), head.id);
    }
    return m;
  }, [clusters, foldedNodes, outlineMode]);

  // BEV-297：概览里真实渲出的节点集合——'card' 簇成员节点直接以自身 id 上画布，
  // 两端都可见的关系边在概览应照常渲染（否则用户拉线成功却「看不见线」）。
  const cardMemberIds = useMemo(() => {
    // 子簇折叠态（胶囊）的成员没上画布，端点不可见 → 不放行其关系边
    const cardClusters = new Set(clusters.filter(c => isCardStack(c, outlineMode)).map(c => c.id));
    return new Set(foldedNodes.filter(n => n.clusterId && cardClusters.has(n.clusterId)).map(n => n.id));
  }, [clusters, foldedNodes, outlineMode]);

  // 遗留版式簇与折叠的 card 子簇在群岛概览中渲成 `clu:` 胶囊；
  // 数据库边保存原始簇 id，渲染前必须映射回当前可见的 RF 节点 id。
  const clusterEndpointById = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of clusters) {
      if (c.archetype && !isCardStack(c, outlineMode)) m.set(c.id, cluNodeId(c.id));
    }
    return m;
  }, [clusters, outlineMode]);

  const rfEdges: Edge[] = useMemo(() => {
    // BEV-224：连线随合并走——指向已折叠副卡的边重定向到主卡 + 去自环/去重复线 + 合并标签
    let redirected = redirectEdgesToPrimary(edges, primaryByMember);
    // BEV-260：概览不画关系/跨簇连线（端点藏在 pill/旧式卡内无处可挂）；
    // BEV-297 例外：两端都是 'card' 簇成员节点（概览真实可见）的边放行。
    // 聚焦只画 F 簇内（两端都在 F）的节点关系边（真实节点 id）。
    if (isTreeScope) {
      if (!inFocus) {
        redirected = redirected.filter(({ edge, source, target }) =>
          resolveVisibleRelationEndpoint(edge.sourceKind, source, clusterEndpointById, cardMemberIds) != null &&
          resolveVisibleRelationEndpoint(edge.targetKind, target, clusterEndpointById, cardMemberIds) != null);
      } else {
        redirected = redirected.filter(r =>
          nodeById.get(r.source)?.clusterId === focusClusterId &&
          nodeById.get(r.target)?.clusterId === focusClusterId);
      }
    }
    const list: Edge[] = redirected.map(({ edge: e, source, target, showLabel }) => {
      const visibleSource = resolveVisibleRelationEndpoint(e.sourceKind, source, clusterEndpointById, cardMemberIds) ?? source;
      const visibleTarget = resolveVisibleRelationEndpoint(e.targetKind, target, clusterEndpointById, cardMemberIds) ?? target;
      // BEV-154：簇连线（任一端 kind=cluster）→ 中性「朴素线」：虚线、无箭头、无关系色，
      // label 仅在用户手填后显示。须先于 anchor 判定（簇线 relationshipType 也为 null）。
      if (e.sourceKind === 'cluster' || e.targetKind === 'cluster') {
        return {
          id: e.id,
          source: visibleSource,
          target: visibleTarget,
          // BEV-213：有锚点忠实贴该边；空锚点（提炼/追问/旧边）按当前位置实时算相邻边
          ...resolveHandles(e, visibleSource, visibleTarget),
          label: showLabel ? (e.relationshipLabel?.trim() || undefined) : undefined,
          labelStyle: { fontSize: 10, fill: 'var(--canvas-edge)' },
          // 标签底用卡片底色（node）+ 卡片描边：缩小后仍与画布底分得开（原画布同色底看不清）
          labelBgStyle: { fill: 'var(--canvas-node)', stroke: 'var(--canvas-node-bd)' },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 8,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.5, strokeDasharray: '5 4', opacity: 0.75 },
          // 1.5px 线肉眼可见但极难点中：扩宽不可见命中区（hover/点击都吃这个宽度）
          interactionWidth: 14,
          zIndex: 1,
        };
      }
      // S5 BEV-132：追问/锚点边（relationshipType=null 唯一标识）→ 靛蓝虚线，与真实关系边区分
      const isAnchor = e.relationshipType === null;
      const color = isAnchor ? 'var(--anchor)' : 'var(--canvas-edge)';
      return {
        id: e.id,
        source: visibleSource,
        target: visibleTarget,
        ...resolveHandles(e, visibleSource, visibleTarget),
        label: showLabel ? (e.relationshipLabel ?? undefined) : undefined,
        labelStyle: { fontSize: 10, fill: color },
        // 标签底用卡片底色（node）+ 卡片描边（token 深浅色都有值，暗色不残留白底块）
        labelBgStyle: { fill: 'var(--canvas-node)', stroke: 'var(--canvas-node-bd)' },
        labelBgPadding: [4, 2] as [number, number],
        labelBgBorderRadius: 8,
        markerEnd: e.relationshipType === 'contrasts_with'
          ? undefined
          : { type: MarkerType.ArrowClosed, width: 14, height: 14, color },
        style: isAnchor
          ? { stroke: color, strokeWidth: 1.6, strokeDasharray: '6 4' }
          : { stroke: color, strokeWidth: 1.5 },
        interactionWidth: 14,
        zIndex: 1,
      };
    });
    // C3：连线分析中的临时虚线边（不入库，仅作 loading 反馈）
    if (pendingEdge) {
      list.push({
        id: '__pending__',
        source: pendingEdge.source,
        target: pendingEdge.target,
        label: '分析中…',
        animated: true,
        selectable: false,
        labelStyle: { fontSize: 10, fill: 'var(--canvas-edge)' },
        style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.5, strokeDasharray: '4 4' },
        zIndex: 1,
      });
    }
    // BEV-274/305 群岛：簇→子簇归属枝（去主题放射边）。
    // BEV-305 树形岛用 spine 边替代旧的树枝边（target 改为子站点，不再需要 cardHeadByCluKey 重定向）
    if (islandMode && islandLayout && !inFocus) {
      if (islandLayout.stations) {
        // 树形岛：用 buildSpineEdges 生成，并应用血缘高亮
        const spineEdges = buildSpineEdges(islandLayout, clusters);
        list.push(...spineEdges.map(edge => applyLineageHighlightToEdge(edge, lineageIds)));
      } else {
        // 平铺岛：旧逻辑（BEV-295 轴向语义）
        for (const [from, to] of islandLayout.links) {
          const fb = islandLayout.pos.get(from), tb = islandLayout.pos.get(to);
          // BEV-297：端点是 'card' 簇 → 重定向到卡头节点 + 换 CanvasNode 把手 id
          const fHead = cardHeadByCluKey.get(from), tHead = cardHeadByCluKey.get(to);
          let sourceHandle = fHead ? 'right' : 's-right';
          let targetHandle = tHead ? 'left' : 't-left';
          if (fb && tb && tb.y > fb.y + fb.h) {
            // 子簇整体落在父卡下方 → 翻到下边出线（不翻左）
            sourceHandle = fHead ? 'bottom' : 's-bottom';
            targetHandle = tHead ? 'top' : 't-top';
          }
          list.push({
            id: 'island-tree:' + from + '>' + to,
            source: fHead ?? from, target: tHead ?? to,
            sourceHandle, targetHandle,
            selectable: false, focusable: false, deletable: false,
            style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.6, opacity: 0.6 },
            zIndex: 0,
          });
        }
      }
    }
    // BEV-260 聚焦：F 大框 → 其直接子簇 pill 的归属枝
    if (isTreeScope && inFocus && focusLayout && focusClusterId) {
      for (const cid of focusLayout.childIds) {
        list.push({
          id: 'focus:' + focusClusterId + '>' + cid,
          source: focusClusterId, target: cluNodeId(cid),
          sourceHandle: 'right', targetHandle: 'l',
          selectable: false, focusable: false, deletable: false,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.6, opacity: 0.6 },
          zIndex: 0,
        });
      }
    }
    return list;
  }, [edges, pendingEdge, primaryByMember, resolveHandles, isTreeScope, inFocus, focusLayout, focusClusterId, nodeById, islandMode, islandLayout, cardHeadByCluKey, cardMemberIds, clusterEndpointById, clusters, lineageIds]);

  // ── 拖拽落库翻边 ──
  // BEV-213 翻边：取节点/簇的绝对中心（含簇内子节点），把背向对方的连线锚点翻到朝向边。
  const flipEdgeAnchors = useCallback((movedId: string) => {
    const centerOf = (id: string) => {
      const n = getInternalNode(id);
      if (!n) return null;
      const w = n.measured?.width ?? 0;
      const h = n.measured?.height ?? 0;
      const p = n.internals.positionAbsolute;
      return { x: p.x + w / 2, y: p.y + h / 2 };
    };
    for (const e of edges) {
      if (e.sourceNodeId !== movedId && e.targetNodeId !== movedId) continue;
      const a = centerOf(e.sourceNodeId);
      const b = centerOf(e.targetNodeId);
      if (!a || !b) continue;
      const ns = reanchor(e.sourceHandle, facingSide(a, b));
      const nt = reanchor(e.targetHandle, facingSide(b, a));
      if (ns !== e.sourceHandle || nt !== e.targetHandle) {
        updateEdgeHandles(e.id, ns, nt).catch(err => {
          console.error('[canvas] 翻边写回失败:', err);
          toast.error('连线锚点保存失败，刷新后可能回档');
        });
      }
    }
  }, [edges, getInternalNode, updateEdgeHandles]);

  return { rfEdges, flipEdgeAnchors };
}
