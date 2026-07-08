/**
 * useSourceNavigation —— 节点/卡片的溯源与跳转回调（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - handleJumpToSource：富节点「来自对话」→ 请求左栏对话滚动定位到簇来源消息（S3 决策 E）
 * - handleAskFollowup：节点「深入追问」→ 携带锚点 id+label 发信号给左栏（S5 BEV-132）
 * - handleReadOrigin：节点「看原文」→ CFI/时间码召回阅读面板并跳转高亮，无来源退回开源书（BEV-248/250）
 * - handleCardReadOrigin：结论卡卡底「看原文」→ 取簇内首个非用户手加要点复用 handleReadOrigin（BEV-294/PR1）
 *
 * store 信号动作与书架内部自取；nodeById/clusterById/onReadSource 由 CanvasInner 传入。依赖数组逐字一致。
 */
import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { useBookStore } from '@/stores/bookStore';
import { getNodeSources, type CanvasCluster, type CanvasNode } from '@/services/canvasService';
import { findTranscriptMsByQuote } from '@/services/transcriptReadService';
import type { Citation } from '@/services/aiChatService';

export function useSourceNavigation(opts: {
  nodeById: Map<string, CanvasNode>;
  clusterById: Map<string, CanvasCluster>;
  onReadSource?: (bookId: string, seekMs?: number) => void;
}) {
  const { nodeById, clusterById, onReadSource } = opts;
  const allBooks = useBookStore(s => s.books);
  const requestScrollToMessage = useCanvasStore(s => s.requestScrollToMessage);
  const requestCitationJump = useCanvasStore(s => s.requestCitationJump);
  const requestFollowup = useCanvasStore(s => s.requestFollowup);

  // S3：富节点「来自对话」→ 经共享信号请求左栏对话滚动定位到簇来源消息（决策 E）
  const handleJumpToSource = useCallback((nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node?.clusterId) return;
    const sourceMessageId = clusterById.get(node.clusterId)?.sourceMessageId;
    if (sourceMessageId) requestScrollToMessage(sourceMessageId);
  }, [nodeById, clusterById, requestScrollToMessage]);

  // S5 BEV-132：从节点「深入追问」→ 携带锚点 id + label 发信号给左栏对话（ChatPanel 接入锚点态）
  const handleAskFollowup = useCallback((nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node) return;
    requestFollowup(nodeId, node.label);
  }, [nodeById, requestFollowup]);

  // BEV-248：节点「看原文」→ 进原书这一处。有捕获的来源（引文+CFI，BEV-244）→ 召回阅读面板 + 精确跳转高亮；
  // 无来源（旧节点）→ 退回打开来源书（book/章级）。来源书取节点锚书，缺则取所属簇的来源书。
  const handleReadOrigin = useCallback(async (nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node) return;
    const sources = await getNodeSources(nodeId).catch(() => []);
    const src = sources.find(s => s.cfi) ?? sources[0];
    const clusterBook = node.clusterId ? clusterById.get(node.clusterId)?.sourceBookId ?? null : null;
    const bookId = src?.bookId ?? node.bookId ?? clusterBook;
    if (!bookId) { toast('这个节点没有可追溯的原文出处'); return; }
    // BEV-250：转写来源用时间码哨兵 t:<ms> 定位（无 CFI）——交给父层把转写阅读器跳到这一刻。
    const tc = /^t:(\d+)/.exec(src?.cfi ?? '');
    if (tc) {
      onReadSource?.(bookId, Number(tc[1]));
      return;
    }
    // BEV-250 兜底：转写来源但来源行没存时间码哨兵（旧 AI 节点 cfi=null）→ 用引文回查 chunk 时间码。
    const isTranscript = allBooks.find(b => b.id === bookId)?.format === 'transcript';
    if (isTranscript && src?.quote) {
      const ms = await findTranscriptMsByQuote(bookId, src.quote).catch(() => null);
      if (ms != null) {
        onReadSource?.(bookId, ms);
        return;
      }
    }
    onReadSource?.(bookId); // 召回左侧阅读面板，切到来源书
    if (src?.cfi) {
      const citation: Citation = {
        no: 0, chunkIndex: 0, quote: src.quote, text: src.quote,
        jumpCfi: src.cfi, highlightCfis: [src.cfi],
        trust: 'trusted', // 来自画布卡的出处，暂作可信
      };
      requestCitationJump(citation); // ReaderPage ready 后消费 → displayToCfi + 高亮
    }
  }, [nodeById, clusterById, allBooks, onReadSource, requestCitationJump]);

  // BEV-294 / PR1：结论卡卡底「看原文」——卡级出处。取簇内 orderIndex 最小、且非用户手加
  //（origin ≠ 'user'，手加节点无原文出处，PR6 记账）的要点做跳转锚，
  // 复用节点级 handleReadOrigin 的完整跳转链路（sources → CFI/时间码 → 召回阅读面板；无来源退回开源书）。
  const handleCardReadOrigin = useCallback((clusterId: string) => {
    const st = useCanvasStore.getState();
    const first = st.nodes
      .filter(n => n.clusterId === clusterId && n.detail?.origin !== 'user')
      .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))[0];
    if (first) void handleReadOrigin(first.id);
  }, [handleReadOrigin]);

  return { handleJumpToSource, handleAskFollowup, handleReadOrigin, handleCardReadOrigin };
}
