/**
 * transcriptExtractService.ts — BEV-218/① 把转写「时间块」提炼成画布概念节点。
 * 来源视频 + 时间点记在节点引用积木里（红线②：用时间不套 CFI）；不画边——内容节点无 Handle、按设计「不连线」。
 * 复用 canvasService.insertNode + canvasStore.loadScope（提炼后刷新画布）。
 */
import { isTauri } from './env';
import { insertNode, type CanvasScope, type CanvasNode } from './canvasService';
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
 * 纯函数：把一个时间块构造成「提炼」概念节点。来源视频 + 时间点记在 detail 引用积木里
 * （红线②：用时间，不用 CFI）。不连边——内容节点无 Handle、按设计不参与连线。可单测。
 */
export function buildExtractNode(
  scope: CanvasScope,
  videoTitle: string,
  block: TranscriptBlock,
  now: number = Date.now(),
  id: string = crypto.randomUUID(),
): CanvasNode {
  const { bookId, projectId } = anchorOf(scope);
  const tc = formatTimecode(block.startMs);
  return {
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
}

/** 把时间块落到当前 scope 的画布：建概念节点（来源/时间点已在节点内）→ 刷新画布。 */
export async function extractBlockToCanvas(
  scope: CanvasScope,
  videoTitle: string,
  block: TranscriptBlock,
): Promise<void> {
  if (!isTauri()) return;
  await insertNode(buildExtractNode(scope, videoTitle, block));
  await useCanvasStore.getState().loadScope(scope);
}
