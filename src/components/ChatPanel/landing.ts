import { useCanvasStore } from '@/stores/canvasStore';
import { type ExtractedCard, type ExtractedDimension } from '@/services/cardExtractService';
import { setNodeSources } from '@/services/canvasService';
import type { CanvasCluster, CanvasNode, CanvasEdge, CanvasScope } from '@/services/canvasService';
import type { AIChatMessage } from '@/services/aiChatService';
import type { ClusterSnapshot } from '@/services/canvas/clusterSnapshot';
import type { Anchor } from './types';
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

/**
 * 覆盖前处理同源消息的旧簇：**单次** getState 读取，同一份 stale 清单既构撤销快照、
 * 也做删除——消除「快照与删除两次读取之间集合变化 → 撤销恢复错误集合」的窗口。
 * 口径沿袭旧实现：快照只取第一个旧簇（连节点与端点边），删除则清掉全部同源旧簇；
 * 不做跨调用事务（plugin-sql 连接池下不可靠），单簇删除失败 catch 住继续不中断。
 */
async function snapshotAndRemoveStale(messageId: string): Promise<ClusterSnapshot | null> {
  const st = useCanvasStore.getState();
  const stale = st.clusters.filter(c => c.sourceMessageId === messageId);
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
  for (const c of stale) {
    try {
      await st.removeCluster(c.id);
    } catch (err) {
      console.error('[canvas] 删除旧簇失败:', err);
      // 继续，不中断整个落卡流程
    }
  }
  return replaced;
}

// BEV-297 统一卡片模型：把结论卡落地为「簇（纯容器）+ 单节点（一卡一行）」。
// cluster.archetype 恒写哨兵 'card'（渲染层据此把成员节点渲成 CanvasNode）；
// headline/loopNote/slot/orderIndex 停止写入（废弃不删列）。
export async function landCard(
  message: AIChatMessage, card: ExtractedCard, anchor: Anchor | null, ctx: LandContext,
): Promise<{ clusterId: string; nodeId: string; replaced: ClusterSnapshot | null }> {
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
    // 空主题（无锚点书）落卡：来源书写 null 而非空串——canvasTree 的分组键走 ?? 链，
    // 空串不是 nullish，会分出一个 id 为空的幽灵来源组，而不是回落综合区。
    sourceBookId: bookId || null,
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
  const nodeId = crypto.randomUUID();
  const nodes: CanvasNode[] = [{
    id: nodeId, ...anchorIds, clusterId,
    label: card.conclusion,
    detail: { role: card.sections.length ? 'concept' : 'point', summary: card.summary, sections: card.sections, origin: 'ai' },
    nodeSource: 'ai',
    derivedFromNodeId: null,
    positionX: 0, positionY: 0, positionLocked: false,
    createdAt: now,
  }];
  // 结论卡不产簇内边
  const edges: CanvasEdge[] = [];

  // 覆盖前先删旧簇（单次读取内快照 + 删除），再写新簇
  const replaced = await snapshotAndRemoveStale(message.id);
  await st.addCluster(cluster, nodes, edges);

  // 引用来源挂载：回答级共享，每个节点记同一组来源
  const citationSources = (message.citations ?? [])
    .filter(c => c.quote || c.text)
    .map(c => {
      const a = c.jumpCfi && (c.jumpCfi.startsWith('epubcfi(') || c.jumpCfi.startsWith('t:')) ? c.jumpCfi : null;
      return { bookId, quote: c.quote || c.text, cfi: a };
    });
  if (bookId && citationSources.length > 0) {
    await Promise.all(nodes.map(n => setNodeSources(n.id, citationSources)));
  }

  // S5（逻辑图退役时从旧 landGraph 移植）：带锚点 → 连一条「锚点 → 卡片节点」的追问边
  if (placeNear) {
    await st.addEdge({
      id: crypto.randomUUID(), ...anchorIds,
      sourceNodeId: anchor!.nodeId, targetNodeId: nodeId,
      sourceKind: 'node', targetKind: 'node',
      sourceHandle: null, targetHandle: null,
      relationshipLabel: '追问', relationshipType: null,
      evidenceQuote: null, edgeSource: 'user', createdAt: now,
    });
  }

  return { clusterId, nodeId, replaced };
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
      sourceBookId: bookId || null, sourceMessageId: lastAiId, sourceQuote: null,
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

/**
 * 框架型第二段落盘：在框架头簇下建 N 个维度子簇（空簇，无节点）。
 * 三条守卫（任一命中即静默返回 []）：父簇仍存在 / 父簇下尚无子簇（用户已手动加过维度则放弃，
 * 用户编辑优先）/ 父簇 userEdited 为假。单个簇写入失败 catch 住继续，不中断整批
 *（沿袭 snapshotAndRemoveStale 里删簇失败的口径）。
 */
export async function landFrameworkDimensions(
  parentClusterId: string,
  dims: ExtractedDimension[],
): Promise<string[]> {
  const st = useCanvasStore.getState();
  const parent = st.clusters.find(c => c.id === parentClusterId);
  if (!parent) return [];
  if (st.clusters.some(c => c.parentClusterId === parentClusterId)) return [];
  if (parent.userEdited) return [];

  const now = Date.now();
  const anchorIds = { bookId: parent.bookId, projectId: parent.projectId };
  const newIds: string[] = [];
  // addCluster 无条件把 pendingFocusClusterId 指向新簇（canvasStore.ts:77，不受 markRecent 管），
  // 整批落完焦点会停在「最后一个维度」上——右栏当场跳去一个空维度，而用户看的是框架头。
  // 故批前存、批后还原：维度是后台补进来的，不该抢焦点。
  const focusBefore = st.pendingFocusClusterId;
  for (let i = 0; i < dims.length; i++) {
    const dim = dims[i];
    const cluster: CanvasCluster = {
      id: crypto.randomUUID(),
      ...anchorIds,
      sourceBookId: parent.sourceBookId,
      sourceMessageId: parent.sourceMessageId,
      sourceQuote: null,
      title: dim.title,
      outline: dim.items.length ? dim.items : null,
      headline: null, // 本期不写：刚建出的维度下面什么都没讨论过，写任何「总判断」都是臆造
      archetype: 'card',
      loopNote: null,
      clusterSource: 'ai',
      parentClusterId,
      islandId: null,
      sortKey: i, // 顺序锁定：框架是一条认知路径，顺序本身有含义
      positionX: 0, positionY: 0, positionLocked: false,
      createdAt: now,
    };
    try {
      // markRecent:false —— 「新」标属于框架头，不属于维度；且 recentClusterId 每变一次
      // 都会让 useCanvasExtract 把 extractUndo 置空（:71-73），整批落完撤销令牌就没了。
      await useCanvasStore.getState().addCluster(cluster, [], [], { markRecent: false });
      newIds.push(cluster.id);
    } catch (err) {
      console.error('[canvas] 维度簇写入失败:', err);
      // 继续，不中断整批
    }
  }
  useCanvasStore.setState({ pendingFocusClusterId: focusBefore });
  return newIds;
}
