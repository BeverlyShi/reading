/**
 * transcriptExtractService.ts — BEV-218/① 把转写「时间块」提炼成画布概念节点。
 * 来源视频 + 时间点记在节点引用积木里（红线②：用时间不套 CFI）；不画边——内容节点无 Handle、按设计「不连线」。
 * 复用 canvasService.insertNode + canvasStore.loadScope（提炼后刷新画布）。
 */
import { isTauri } from './env';
import { insertCluster, createIslandForCluster, setNodeSources, type CanvasScope, type CanvasNode, type CanvasCluster } from './canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { formatTimecode, type TranscriptBlock } from './transcriptReadService';

function snippet(text: string, n = 24): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length <= n ? t : t.slice(0, n) + '…';
}

/**
 * 纯函数：把一个时间块构造成「提炼」概念节点。来源视频 + 时间点记在 detail 引用积木里
 * （红线②：用时间，不用 CFI）。不连边——内容节点无 Handle、按设计不参与连线。可单测。
 */
export function buildExtractNode(
  sourceBookId: string,
  videoTitle: string,
  block: TranscriptBlock,
  now: number = Date.now(),
  id: string = crypto.randomUUID(),
): CanvasNode {
  // BEV-229：转写提炼的概念节点锚「来源视频书」——节点属于书（视频本身就是一本 books 记录）。
  const tc = formatTimecode(block.startMs);
  return {
    id,
    bookId: sourceBookId,
    projectId: null,
    nodeType: 'concept',
    contentBookId: null,
    clusterId: null,
    label: snippet(block.text),
    detail: {
      role: 'concept',
      summary: snippet(block.text, 60),
      sections: [{ type: 'quote', title: `源视频 ${tc}`, body: block.text, source: videoTitle }],
    },
    nodeSource: 'user',
    derivedFromNodeId: null,
    birthBatchId: null,
    // 轻微错位摆放，避免多次提炼完全叠在一起；用户可拖动持久化
    positionX: 60 + (block.segIdxStart % 5) * 26,
    positionY: 60 + (block.segIdxStart % 7) * 26,
    positionLocked: false,
    createdAt: now,
  };
}

/** 把时间块落到画布：建概念卡（BEV-333 公民统一：单卡簇+隐形单簇岛，游离节点退役）→ 按当前 scope 刷新画布。 */
export async function extractBlockToCanvas(
  scope: CanvasScope,
  sourceBookId: string,
  videoTitle: string,
  block: TranscriptBlock,
): Promise<void> {
  if (!isTauri()) return;
  const base = buildExtractNode(sourceBookId, videoTitle, block);
  const cluster: CanvasCluster = {
    id: crypto.randomUUID(),
    bookId: sourceBookId, projectId: null,
    sourceBookId, sourceMessageId: null, sourceQuote: null,
    title: base.label, headline: null, archetype: 'card', clusterSource: 'user',
    parentClusterId: null, islandId: null, // 由 createIslandForCluster 回填
    positionX: 0, positionY: 0, positionLocked: false,
    createdAt: base.createdAt,
  };
  // 卡位随岛走：岛坐标取 buildExtractNode 的错位摆放坐标，卡自身归零
  const node: CanvasNode = { ...base, clusterId: cluster.id, orderIndex: 0, positionX: 0, positionY: 0 };
  await insertCluster(cluster, [node], []);
  await createIslandForCluster(scope, cluster.id, cluster.title || '未命名', {
    x: base.positionX, y: base.positionY, positionLocked: false,
  });
  // BEV-250：落「看原文·进原书这一处」来源——转写无 CFI，用时间码哨兵 t:<ms>（与 AI 引用同一套跳转桥）。
  await setNodeSources(node.id, [
    { bookId: sourceBookId, quote: block.text, cfi: `t:${Math.round(block.startMs)}` },
  ]).catch(() => {});
  await useCanvasStore.getState().loadScope(scope);
}
