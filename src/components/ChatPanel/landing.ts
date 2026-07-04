import { useCanvasStore } from '@/stores/canvasStore';
import { layoutCluster } from '@/components/ConversationCanvas/canvasLayout';
import { pickClusterRoot, type ExtractedGraph } from '@/services/canvasExtractService';
import { type ExtractedCard } from '@/services/cardExtractService';
import { setNodeSources } from '@/services/canvasService';
import type { CanvasCluster, CanvasNode, CanvasEdge, CanvasScope } from '@/services/canvasService';
import type { AIChatMessage } from '@/services/aiChatService';
import type { Anchor, ClusterSnapshot } from './types';
import { ANCHOR_CHILD_GAP_Y } from './chatUtils';

/**
 * 落卡纯逻辑模块（从 ChatPanel 外提，行为零改动）。
 * builder 只负责「调 canvasStore + services、返回描述对象」，不碰 React state——
 * `setExtractedIds` / `setExtractUndo` 由调用方（useExtract）据返回值应用。
 */
export interface LandContext {
  /** 提炼恒锚来源书（BEV-229）；无书才退回 project 锚兜底 */
  bookId: string;
  canvasScope?: CanvasScope;
}

// ── BEV-174：提炼即落地（取消草图预览，直接进画布并聚焦高亮） ──────────────────
// 把抽取出的图直接落库成一个新簇：同源消息已有旧簇则先快照（供「撤销此次」复原）再覆盖。
export async function landGraph(
  message: AIChatMessage, final: ExtractedGraph, anchor: Anchor | null, ctx: LandContext,
): Promise<{ clusterId: string; replaced: ClusterSnapshot | null }> {
  const { bookId, canvasScope } = ctx;
  const now = Date.now();
  // BEV-229：概念提炼恒锚「来源书」——节点属于书（book 与 project 镜头都锚书），
  // 兑现 BEV-228「点书看书 / 移动书节点跟随」。源书缺失（极少见）才退回旧 project 锚兜底。
  const anchorIds = bookId
    ? { bookId, projectId: null as string | null }
    : { bookId: null as string | null, projectId: (canvasScope?.kind === 'project' ? canvasScope.id : null) as string | null };
  const clusterId = crypto.randomUUID();
  const st = useCanvasStore.getState();

  // S5：带锚点且锚点节点仍在画布上 → 新簇落在锚点节点正下方并锁定；否则退回默认 (0,0) 走自动竖向摆放
  const anchorNode = anchor ? st.nodes.find(n => n.id === anchor.nodeId) : undefined;
  const anchorCluster = anchorNode ? st.clusters.find(c => c.id === anchorNode.clusterId) : undefined;
  const placeNear = !!(anchorNode && anchorCluster);
  const cluster: CanvasCluster = {
    id: clusterId,
    ...anchorIds,
    // 来源固化（BEV-207）：无论锚书还是锚项目，这次提炼都来自当前正在读的书
    sourceBookId: bookId,
    sourceMessageId: message.id,
    sourceQuote: message.content.slice(0, 500),
    title: final.title?.trim() || null, // 簇主题：QA 对提炼所得（BEV-153）；空则未命名
    clusterSource: 'ai',     // 提炼簇恒为 AI 来源
    parentClusterId: null,   // BEV-260：乐观落地恒为一级簇，BEV-262 簇级去重判定后再 reparent
    islandId: null,          // BEV-272：新簇默认未分组，待分组 / 吸附（P5）后再挂岛
    positionX: placeNear ? anchorCluster!.positionX + anchorNode!.positionX : 0,
    positionY: placeNear ? anchorCluster!.positionY + anchorNode!.positionY + ANCHOR_CHILD_GAP_Y : 0,
    positionLocked: placeNear,
    createdAt: now,
  };
  // S4：dagre 簇内分层布局，入库时算好坐标持久化（与画布共用 layoutCluster → 所见即所存）
  const pos = layoutCluster(final.nodes, final.edges);
  const nodes: CanvasNode[] = final.nodes.map(n => ({
    id: n.id, ...anchorIds, clusterId, label: n.label, detail: n.detail,
    nodeSource: 'ai',        // 提炼节点恒为 AI 来源
    derivedFromNodeId: null, // 书内提炼节点非派生副本
    positionX: pos[n.id]?.x ?? 0, positionY: pos[n.id]?.y ?? 0, positionLocked: false,
    createdAt: now,
  }));
  // BEV-213：提炼边不存固定锚点——画布渲染时按两端节点当前位置实时算「相邻边」
  //（上下错开→上下接、左右错开→左右接），与追问边/旧边同一套规则；手动连线才存锚点。
  const edges: CanvasEdge[] = final.edges.map(e => ({
    id: e.id, ...anchorIds,
    sourceNodeId: e.sourceNodeId, targetNodeId: e.targetNodeId,
    sourceKind: 'node', targetKind: 'node',
    sourceHandle: null, targetHandle: null,
    relationshipLabel: e.relationshipLabel, relationshipType: e.relationshipType,
    evidenceQuote: null, edgeSource: 'batch', createdAt: now,
  }));

  // BEV-174「撤销此次」：覆盖前快照同源消息的旧簇（连节点与端点边），供撤销复原
  // 注意：重删前重取最新 clusters 重算 stale 清单，缩窄快照到删除的窗口
  let stale = st.clusters.filter(c => c.sourceMessageId === message.id);
  let replaced: ClusterSnapshot | null = null;
  if (stale[0]) {
    const old = stale[0];
    const oldNodes = st.nodes.filter(n => n.clusterId === old.id);
    const nodeIds = new Set(oldNodes.map(n => n.id));
    const hit = (kind: CanvasEdge['sourceKind'], idv: string) =>
      (kind === 'node' && nodeIds.has(idv)) || (kind === 'cluster' && idv === old.id);
    const oldEdges = st.edges.filter(e => hit(e.sourceKind, e.sourceNodeId) || hit(e.targetKind, e.targetNodeId));
    replaced = { cluster: old, nodes: oldNodes, edges: oldEdges };
  }

  // 先删旧簇，再写新簇（addCluster 收口点会自动聚焦 + 高亮 + 打「新」标）
  // 注意：不做跨调用事务（plugin-sql 连接池下不可靠）；单簇删除失败 catch 住继续不中断
  stale = useCanvasStore.getState().clusters.filter(c => c.sourceMessageId === message.id);
  for (const c of stale) {
    try {
      await st.removeCluster(c.id);
    } catch (err) {
      console.error('[canvas] 删除旧簇失败:', err);
      // 继续，不中断整个落卡流程
    }
  }
  await st.addCluster(cluster, nodes, edges);
  // BEV-244：把本回答引用的来源（引文 + 定位锚）落为节点来源，供「看原文·进原书这一处」。
  // 回答级共享（提炼不产出 per-node 映射）：该批每个节点记同一组来源。
  // 锚点保留两类：EPUB 的 epubcfi(...) 与转写的时间码哨兵 t:<ms>（BEV-250，否则转写节点看原文跳不动）；其余留 null。
  const citationSources = (message.citations ?? [])
    .filter(c => c.quote || c.text)
    .map(c => {
      const a = c.jumpCfi && (c.jumpCfi.startsWith('epubcfi(') || c.jumpCfi.startsWith('t:')) ? c.jumpCfi : null;
      return { bookId, quote: c.quote || c.text, cfi: a };
    });
  if (bookId && citationSources.length > 0) {
    await Promise.all(nodes.map(n => setNodeSources(n.id, citationSources)));
  }
  // S5：带锚点 → 连一条「锚点 → 新簇根节点」的追问边
  if (placeNear) {
    const root = pickClusterRoot(final);
    if (root) {
      await st.addEdge({
        id: crypto.randomUUID(), ...anchorIds,
        sourceNodeId: anchor!.nodeId, targetNodeId: root.id,
        sourceKind: 'node', targetKind: 'node',
        sourceHandle: null, targetHandle: null,
        relationshipLabel: '追问', relationshipType: null,
        evidenceQuote: null, edgeSource: 'user', createdAt: now,
      });
    }
  }
  return { clusterId, replaced };
}

// BEV-297 统一卡片模型：把结论卡落地为「簇（纯容器）+ 单节点（一卡一行）」。
// cluster.archetype 恒写哨兵 'card'（渲染层据此把成员节点渲成 CanvasNode）；
// headline/loopNote/slot/orderIndex 停止写入（废弃不删列）。
// 复用 landGraph 同款锚点 / 来源 / 引用挂载逻辑。
export async function landCard(
  message: AIChatMessage, card: ExtractedCard, anchor: Anchor | null, ctx: LandContext,
): Promise<{ clusterId: string; replaced: ClusterSnapshot | null }> {
  const { bookId, canvasScope } = ctx;
  const now = Date.now();
  const anchorIds = bookId
    ? { bookId, projectId: null as string | null }
    : { bookId: null as string | null, projectId: (canvasScope?.kind === 'project' ? canvasScope.id : null) as string | null };
  const clusterId = crypto.randomUUID();
  const st = useCanvasStore.getState();

  const anchorNode = anchor ? st.nodes.find(n => n.id === anchor.nodeId) : undefined;
  const anchorCluster = anchorNode ? st.clusters.find(c => c.id === anchorNode.clusterId) : undefined;
  const placeNear = !!(anchorNode && anchorCluster);
  const cluster: CanvasCluster = {
    id: clusterId,
    ...anchorIds,
    sourceBookId: bookId,
    sourceMessageId: message.id,
    sourceQuote: message.content.slice(0, 500),
    title: card.title.trim() || null,
    headline: null,       // BEV-297：停写（结论存 node.label）
    archetype: 'card',    // BEV-297：统一卡片哨兵（渲染层据此走 CanvasNode 单轨）
    loopNote: null,       // BEV-297：停写（回环存 timeline 积木的 loop）
    clusterSource: 'ai',
    parentClusterId: null,
    islandId: null,
    positionX: placeNear ? anchorCluster!.positionX + anchorNode!.positionX : 0,
    positionY: placeNear ? anchorCluster!.positionY + anchorNode!.positionY + ANCHOR_CHILD_GAP_Y : 0,
    positionLocked: placeNear,
    createdAt: now,
  };
  // 一卡一行：结论 → label；摘要 + 积木 → detail（块 id 由写入层 serializeNodeDetail 分配）
  const nodes: CanvasNode[] = [{
    id: crypto.randomUUID(), ...anchorIds, clusterId,
    label: card.conclusion,
    detail: { role: card.sections.length ? 'concept' : 'point', summary: card.summary, sections: card.sections, origin: 'ai' },
    nodeSource: 'ai',
    derivedFromNodeId: null,
    positionX: 0, positionY: 0, positionLocked: false,
    createdAt: now,
  }];
  // 结论卡不产簇内边
  const edges: CanvasEdge[] = [];

  // 覆盖前快照同源消息旧簇（连节点与端点边），供「撤销此次」复原（与 landGraph 同口径）
  // 注意：重删前重取最新 clusters 重算 stale 清单，缩窄快照到删除的窗口
  let stale = st.clusters.filter(c => c.sourceMessageId === message.id);
  let replaced: ClusterSnapshot | null = null;
  if (stale[0]) {
    const old = stale[0];
    const oldNodes = st.nodes.filter(n => n.clusterId === old.id);
    const nodeIds = new Set(oldNodes.map(n => n.id));
    const hit = (kind: CanvasEdge['sourceKind'], idv: string) =>
      (kind === 'node' && nodeIds.has(idv)) || (kind === 'cluster' && idv === old.id);
    const oldEdges = st.edges.filter(e => hit(e.sourceKind, e.sourceNodeId) || hit(e.targetKind, e.targetNodeId));
    replaced = { cluster: old, nodes: oldNodes, edges: oldEdges };
  }

  // 先删旧簇，再写新簇
  // 注意：不做跨调用事务（plugin-sql 连接池下不可靠）；单簇删除失败 catch 住继续不中断
  stale = useCanvasStore.getState().clusters.filter(c => c.sourceMessageId === message.id);
  for (const c of stale) {
    try {
      await st.removeCluster(c.id);
    } catch (err) {
      console.error('[canvas] 删除旧簇失败:', err);
      // 继续，不中断整个落卡流程
    }
  }
  await st.addCluster(cluster, nodes, edges);

  // 引用来源挂载（与 landGraph 同口径）：回答级共享，每个节点记同一组来源
  const citationSources = (message.citations ?? [])
    .filter(c => c.quote || c.text)
    .map(c => {
      const a = c.jumpCfi && (c.jumpCfi.startsWith('epubcfi(') || c.jumpCfi.startsWith('t:')) ? c.jumpCfi : null;
      return { bookId, quote: c.quote || c.text, cfi: a };
    });
  if (bookId && citationSources.length > 0) {
    await Promise.all(nodes.map(n => setNodeSources(n.id, citationSources)));
  }

  return { clusterId, replaced };
}

// BEV-285 阶段3：多张结论卡作为「新增」落地（不做 landCard 的按消息覆盖）；范围内 AI 消息标记已提炼，锚点前移。
export async function landCards(
  cards: ExtractedCard[], scope: AIChatMessage[], ctx: LandContext,
): Promise<string[]> {
  const { bookId, canvasScope } = ctx;
  const now = Date.now();
  const anchorIds = bookId
    ? { bookId, projectId: null as string | null }
    : { bookId: null as string | null, projectId: (canvasScope?.kind === 'project' ? canvasScope.id : null) as string | null };
  const st = useCanvasStore.getState();
  const lastAiId = [...scope].reverse().find(m => m.role === 'assistant')?.id ?? null;
  // v1 粗粒度：范围内所有回答的引用合并挂到各卡节点，保证「看原文」可用（精确到卡的归因留后）
  const citationSources = scope.flatMap(m => (m.citations ?? [])
    .filter(c => c.quote || c.text)
    .map(c => {
      const a = c.jumpCfi && (c.jumpCfi.startsWith('epubcfi(') || c.jumpCfi.startsWith('t:')) ? c.jumpCfi : null;
      return { bookId, quote: c.quote || c.text, cfi: a };
    }));
  const newIds: string[] = [];
  for (const card of cards) {
    const clusterId = crypto.randomUUID();
    const cluster: CanvasCluster = {
      id: clusterId, ...anchorIds,
      sourceBookId: bookId, sourceMessageId: lastAiId, sourceQuote: null,
      // BEV-297：headline/loopNote 停写、archetype 恒哨兵 'card'（同 landCard 口径）
      title: card.title.trim() || null, headline: null, archetype: 'card',
      loopNote: null,
      clusterSource: 'ai', parentClusterId: null, islandId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: now,
    };
    const nodes: CanvasNode[] = [{
      id: crypto.randomUUID(), ...anchorIds, clusterId,
      label: card.conclusion,
      detail: { role: card.sections.length ? 'concept' : 'point', summary: card.summary, sections: card.sections, origin: 'ai' as const },
      nodeSource: 'ai', derivedFromNodeId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: now,
    }];
    await st.addCluster(cluster, nodes, []);
    if (bookId && citationSources.length > 0) {
      await Promise.all(nodes.map(n => setNodeSources(n.id, citationSources)));
    }
    newIds.push(clusterId);
  }
  return newIds;
}
