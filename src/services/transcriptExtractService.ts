/**
 * transcriptExtractService.ts — BEV-218/① 把转写「时间块」提炼成画布节点，连回视频来源 + 时间范围。
 * 复用 canvasService 的 insertNode/insertEdge 与 canvasStore.loadScope（提炼后刷新画布）。
 */
import { isTauri } from './env';
import {
  insertNode,
  insertEdge,
  loadScope,
  type CanvasScope,
  type CanvasNode,
  type CanvasEdge,
} from './canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { formatTimecode, type TranscriptBlock } from './transcriptReadService';

function anchorOf(scope: CanvasScope): { bookId: string | null; projectId: string | null } {
  return scope.kind === 'book' ? { bookId: scope.id, projectId: null } : { bookId: null, projectId: scope.id };
}

function snippet(text: string, n = 24): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length <= n ? t : t.slice(0, n) + '…';
}

/**
 * 纯函数：把一个时间块构造成「提炼」概念节点（+可选连回视频 content 节点的边）。可单测。
 * 时间范围记在节点 detail 的引用积木标题与边 label 上（红线②：用时间，不用 CFI）。
 */
export function buildExtractNode(
  scope: CanvasScope,
  videoTitle: string,
  block: TranscriptBlock,
  contentNodeId: string | null,
  now: number = Date.now(),
  id: string = crypto.randomUUID(),
): { node: CanvasNode; edge: CanvasEdge | null } {
  const { bookId, projectId } = anchorOf(scope);
  const tc = formatTimecode(block.startMs);
  const node: CanvasNode = {
    id,
    bookId,
    projectId,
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
  const edge: CanvasEdge | null = contentNodeId
    ? {
        id: `${id}:edge`,
        bookId,
        projectId,
        sourceNodeId: id,
        targetNodeId: contentNodeId,
        sourceKind: 'node',
        targetKind: 'node',
        relationshipLabel: `提炼自 ${tc}`,
        relationshipType: null,
        evidenceQuote: snippet(block.text, 80),
        edgeSource: 'user',
        createdAt: now,
      }
    : null;
  return { node, edge };
}

/** 把时间块落到当前 scope 的画布：建节点（有视频 content 节点则连边）→ 刷新画布。 */
export async function extractBlockToCanvas(
  scope: CanvasScope,
  videoBookId: string,
  videoTitle: string,
  block: TranscriptBlock,
): Promise<void> {
  if (!isTauri()) return;
  // 找当前 scope 内该视频的 content 节点（有则连回；单书镜头可能没有 → 节点自带时间、不连边）
  const data = await loadScope(scope);
  const contentNode = data.nodes.find(n => n.nodeType === 'content' && n.contentBookId === videoBookId);
  const { node, edge } = buildExtractNode(scope, videoTitle, block, contentNode?.id ?? null);
  await insertNode(node);
  if (edge) await insertEdge(edge);
  await useCanvasStore.getState().loadScope(scope);
}
