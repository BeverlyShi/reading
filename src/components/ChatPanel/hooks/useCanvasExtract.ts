import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  extractCardLead, extractCardBlocks, extractFrameworkDimensions, extractCards,
  type ExtractedCard,
} from '@/services/cardExtractService';
import { embedQuery, getSiliconflowKey } from '@/services/embeddingService';
import { regroupIslands as regroupIslandsSvc } from '@/services/islandGroupingService';
import { messageClusterHasUserEdits, loadSummarizedMessageIds } from '@/services/canvasService';
import type { CanvasScope } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import type { AIChatMessage, BookContext } from '@/services/aiChatService';
import type { Anchor, ExtractUndo, SummarizeUndo } from '../types';
import { TOPIC_SHIFT_SIM, cosineSim, precedingQuestion } from '../chatUtils';
import { landCard as landCardSvc, landCards as landCardsSvc, landFrameworkDimensions } from '../landing';
import { placeCandidateCluster as placeCandidateClusterSvc, type PlaceOptions } from '../placement';
import { runTwoStageExtract, type TwoStageDeps } from '../extractFlow';

/**
 * 「对话 → 画布」落卡域（从 ChatPanel 外提，行为零改动）：提炼即落地、落位四态判定、
 * 多卡总结、撤销此次、话题切换建议。summarize 与 extract 共用 landCards/placeCandidateCluster/
 * landingMessageId，本是同一内聚域，故合并一个 hook。
 */
export function useCanvasExtract(deps: {
  /** 锚点书 id；空主题（无成员书）下为空串，此时镜头一律走 canvasScope（project） */
  bookId: string;
  bookCtx: BookContext;
  canvasScope?: CanvasScope;
  messagesRef: React.MutableRefObject<AIChatMessage[]>;
  anchorByMessageRef: React.MutableRefObject<Map<string, Anchor>>;
  runSummarizeRef: React.MutableRefObject<((m: 'since_last' | 'all') => Promise<{ count: number; titles: string[] }>) | null>;
}) {
  const { bookId, bookCtx, canvasScope, messagesRef, anchorByMessageRef, runSummarizeRef } = deps;

  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const loadScope = useCanvasStore(s => s.loadScope);
  const beginDedup = useCanvasStore(s => s.beginDedup);
  const endDedup = useCanvasStore(s => s.endDedup);
  const addCluster = useCanvasStore(s => s.addCluster);
  const removeCluster = useCanvasStore(s => s.removeCluster);
  const deleteIsland = useCanvasStore(s => s.deleteIsland);
  const markPlacing = useCanvasStore(s => s.markPlacing);
  const unmarkPlacing = useCanvasStore(s => s.unmarkPlacing);
  // BEV-174：画布「新」标随撤销令牌同生命周期；recentClusterId 由 store 在用户编辑新簇时清
  const recentClusterId = useCanvasStore(s => s.recentClusterId);

  // BEV-174：正在提炼落地的来源消息 id（同一时间只允许一条）
  const [landingMessageId, setLandingMessageId] = useState<string | null>(null);
  // BEV-174：最近一次提炼的「撤销此次」令牌（单槽）；本轮提炼过的消息 id（让来源回答显示「已添加到画布」）
  const [extractUndo, setExtractUndo] = useState<ExtractUndo | null>(null);
  // 多卡总结的「撤销此次」令牌（单槽，与 extractUndo 互斥——任何新落地清掉对方）
  const [summarizeUndo, setSummarizeUndo] = useState<SummarizeUndo | null>(null);
  const [extractedIds, setExtractedIds] = useState<Set<string>>(new Set());
  const [summarizing, setSummarizing] = useState(false); // BEV-285 阶段3：多轮总结进行中
  const [suggestSummary, setSuggestSummary] = useState(false); // BEV-285 阶段5：话题切换 → 建议提炼
  const prevUserEmbedRef = useRef<number[] | null>(null);
  // handleUndoSummarize 定义在 runSummarize 之后（依赖 summarizeUndo 闭包），但 runSummarize 的
  // toast action 需要在定义前引用它——用 ref 打破声明顺序，行为等同 runSummarizeRef 的既有用法。
  const handleUndoSummarizeRef = useRef<(() => Promise<void>) | null>(null);
  const [extractNotice, setExtractNotice] = useState<{ messageId: string; text: string } | null>(null);
  const [pendingReextract, setPendingReextract] = useState<AIChatMessage | null>(null);

  // 切书：清空提炼落地态、撤销令牌与本轮提炼标记
  useEffect(() => {
    setLandingMessageId(null);
    setExtractUndo(null);
    setSummarizeUndo(null);
    setExtractedIds(new Set());
    setExtractNotice(null);
    setPendingReextract(null);
  }, [bookId]);

  // BEV-174：撤销令牌与画布「新」标同生命周期——store 一旦清掉/改变 recentClusterId
  //（用户编辑了新簇 / 切书 / 下一次提炼覆盖），「撤销此次」随之失效，状态行回到常态。
  useEffect(() => {
    setExtractUndo(prev => (prev && prev.newClusterId !== recentClusterId ? null : prev));
  }, [recentClusterId]);

  // ── BEV-174：提炼即落地——落卡纯逻辑在 landing.ts；这里的适配器只负责应用 React state ──
  const landCard = useCallback(async (message: AIChatMessage, card: ExtractedCard, anchor: Anchor | null) => {
    const { clusterId, nodeId, replaced } = await landCardSvc(message, card, anchor, { bookId: bookCtx.bookId, canvasScope });
    setExtractedIds(prev => new Set(prev).add(message.id));
    setExtractUndo({ messageId: message.id, newClusterId: clusterId, replaced });
    setSummarizeUndo(null);
    return { clusterId, nodeId };
  }, [bookCtx.bookId, canvasScope]);

  const landCards = useCallback(async (cards: ExtractedCard[], scope: AIChatMessage[]) => {
    const newIds = await landCardsSvc(cards, scope, { bookId: bookCtx.bookId, canvasScope });
    setExtractedIds(prev => { const next = new Set(prev); for (const m of scope) if (m.role === 'assistant') next.add(m.id); return next; });
    return newIds;
  }, [bookCtx.bookId, canvasScope]);

  // BEV-277 落位判定：撤销令牌补丁经 patchUndo 回写（含 newClusterId/messageId 匹配守卫，与原地内联同口径）
  const patchUndo = useCallback((candidateId: string, messageId: string, patch: Partial<ExtractUndo>) => {
    setExtractUndo(prev => (prev && prev.newClusterId === candidateId && prev.messageId === messageId
      ? { ...prev, ...patch } : prev));
  }, []);

  const placeCandidateCluster = useCallback(
    (messageId: string, candidateId: string, siblingIds?: Set<string>, opts?: PlaceOptions) =>
      placeCandidateClusterSvc(messageId, candidateId, { bookId, canvasScope, patchUndo }, siblingIds, opts),
    [bookId, canvasScope, patchUndo],
  );

  const patchNodeSections = useCanvasStore(s => s.patchNodeSections);

  // 提炼入口：两段式（BEV-368 阶段 2b）——第一段（结论）落地即解除阻塞，第二段（积木/维度）
  // 在后台补内容。编排细节（含「落位判定必须晚于第二段」的时序纪律）在 extractFlow.ts，
  // 这里只做薄接线：把 hook 内既有的落卡/落位/store 动作包成 TwoStageDeps 注入。
  const handleExtract = useCallback(async (message: AIChatMessage) => {
    if (landingMessageId) return;
    setExtractNotice(null);
    setLandingMessageId(message.id);
    const anchor = anchorByMessageRef.current.get(message.id) ?? null;
    // 簇主题提炼：把「该回答的前一条用户提问 + 回答」一起喂模型，多产出一句 title
    const question = precedingQuestion(messagesRef.current, message.id);
    const deps: TwoStageDeps = {
      extractLead: (content, q) => extractCardLead(content, bookCtx, q),
      extractBlocks: (content, q, lead) => extractCardBlocks(content, bookCtx, q, lead),
      extractDims: (content, q, lead) => extractFrameworkDimensions(content, bookCtx, q, lead),
      landCard: (card) => landCard(message, card, anchor),
      patchNodeSections,
      landDimensions: landFrameworkDimensions,
      // 顶部「正在识别重复…」状态条由 beginDedup/endDedup 计数驱动——endDedup/unmarkPlacing
      // 挂在这里（落位判定真正跑完之后），而不是 onStage2End，因为落位判定本身也算在
      // 「识别中」这段时长里（见 onStage2Start 里的 begin/mark）。
      place: (clusterId, mode) =>
        placeCandidateCluster(message.id, clusterId, undefined, { mode })
          .catch(e => console.warn('[ChatPanel] 落位判定失败（不影响提炼）:', e))
          .finally(() => { endDedup(); unmarkPlacing(clusterId); })
          .then(() => {}),
      onLanded: () => {
        // 第一段落地成功：阻塞在此解除，不等第二段——本方案的核心收益。
        setLandingMessageId(null);
      },
      onEmpty: () => {
        setExtractNotice({ messageId: message.id, text: '本条回复未找到可提炼的内容' });
        setLandingMessageId(null); // onLanded 不会被调用，须在这里释放
      },
      // BEV-277：markPlacing 现在须覆盖「第二段 + 落位判定」整段（不只是落位那一小段）。
      onStage2Start: (clusterId) => {
        beginDedup();
        markPlacing(clusterId);
      },
      onStage2End: () => {}, // 骨架三态是阶段 3 的事，本期空实现
      onStage2Failed: (nodeId, err) => {
        console.warn('[ChatPanel] 第二段补全失败（不影响已落地的卡片主体）:', nodeId, err);
      },
    };
    try {
      await runTwoStageExtract(message.content, question, deps);
    } catch (err) {
      // 第一段（extractLead / landCard）失败：onLanded 未被调用，须在这里释放
      console.error('[ChatPanel] 提炼失败:', err);
      setExtractNotice({ messageId: message.id, text: `提炼失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` });
      setLandingMessageId(null);
    }
  }, [landingMessageId, bookCtx, landCard, patchNodeSections, beginDedup, endDedup, markPlacing, unmarkPlacing, placeCandidateCluster, anchorByMessageRef, messagesRef]);

  // BEV-285 阶段3/4：总结核心——按 mode 圈定 scope → 多卡 → 落地 + 逐张进岛。供头部按钮与 agent 工具共用。
  // 持久「已总结边界」：当前对话里已作为某簇来源的 AI 消息 id。直接查 DB（不读画布 store）——
  // store 异步加载，刚重进画布时为空，会让 since_last 误判全部未总结、再次总结整段。
  const summarizedMsgIds = useCallback(async (): Promise<Set<string>> => {
    const aiIds = messagesRef.current.filter(m => m.role === 'assistant').map(m => m.id);
    return loadSummarizedMessageIds(aiIds);
  }, [messagesRef]);

  const runSummarize = useCallback(async (mode: 'since_last' | 'all'): Promise<{ count: number; titles: string[] }> => {
    const all = messagesRef.current.filter(m => m.content.trim());
    let scope = all;
    if (mode === 'since_last') {
      // 边界用持久来源（查 DB）：最后一条「已作为某簇来源」的 AI 消息之后；都没总结过 → 整段对话。
      const summarized = await summarizedMsgIds();
      let start = 0;
      for (let i = all.length - 1; i >= 0; i--) {
        if (all[i].role === 'assistant' && summarized.has(all[i].id)) { start = i + 1; break; }
      }
      scope = all.slice(start);
    }
    if (!scope.some(m => m.role === 'assistant')) return { count: 0, titles: [] };
    const transcript = scope.map(m => `${m.role === 'user' ? '用户' : 'AI'}：${m.content}`).join('\n\n');
    const cards = await extractCards(transcript, bookCtx);
    if (cards.length === 0) return { count: 0, titles: [] };
    const ids = await landCards(cards, scope);
    const msgIds = scope.filter(m => m.role === 'assistant').map(m => m.id);
    // 撤销令牌先落地（中途某卡判定失败也有得撤）：此后每次 same_as 增量更新
    const undoDraft: SummarizeUndo = { newClusterIds: [...ids], merges: [], messageIds: msgIds };
    setExtractUndo(null);
    setSummarizeUndo({ ...undoDraft, newClusterIds: [...undoDraft.newClusterIds], merges: [...undoDraft.merges] });
    const anchorId = [...scope].reverse().find(m => m.role === 'assistant')?.id ?? scope[scope.length - 1].id;
    beginDedup();
    const batch = new Set(ids); // 本批兄弟簇：落位时互相排除，只与画布既有旧簇判重
    for (const id of ids) { // 顺序执行，避免并发改 store 互相干扰
      markPlacing(id);
      const res = await placeCandidateCluster(anchorId, id, batch, { dedupOnly: true, skipReload: true })
        .catch(e => { console.warn('[ChatPanel] 落位判定失败:', e); return null; });
      if (res?.merge) {
        undoDraft.newClusterIds = undoDraft.newClusterIds.filter(x => x !== id);
        // 同一 target 被两张卡先后并入 → 只保留最早快照（复原它即回到总结前）
        if (!undoDraft.merges.some(m => m.targetClusterId === res.merge!.targetClusterId)) {
          undoDraft.merges.push(res.merge);
        }
        setSummarizeUndo({ ...undoDraft, newClusterIds: [...undoDraft.newClusterIds], merges: [...undoDraft.merges] });
      }
      unmarkPlacing(id);
    }
    endDedup();
    // 同批簇互不合并（各自独立成簇）后，按语义把它们整体分到岛——复用「整理」逻辑：
    // 逻辑相关的簇归同一个岛、不相干的分开，且尊重用户 pin/改名过的岛。这是本轮唯一一次 reload。
    // 空主题下 canvasScope 恒为 project；只有单书镜头才回落书锚，两者都没有就无从分岛
    const canvasScopeResolved: CanvasScope | null = canvasScope ?? (bookId ? { kind: 'book', id: bookId } : null);
    if (canvasScopeResolved) {
      await regroupIslandsSvc(canvasScopeResolved).catch(e => console.warn('[ChatPanel] 总结后整体分岛失败:', e));
    }
    if (canvasScope) await loadScope(canvasScope); else if (bookId) await loadCanvas(bookId);
    if (ids.length > 0) {
      toast(`已总结为 ${ids.length} 张结论卡`, {
        position: 'top-center',
        duration: 10000,
        description: undoDraft.merges.length > 0
          ? `其中 ${undoDraft.merges.length} 张并入了已有卡片；撤销将还原被并入的卡片（总结后的手动修改会一并还原）`
          : undefined,
        action: { label: '撤销', onClick: () => { void handleUndoSummarizeRef.current?.(); } },
      });
    }
    return { count: ids.length, titles: cards.map(c => (c.title || c.conclusion).trim()).filter(Boolean) };
  }, [summarizedMsgIds, bookCtx, landCards, beginDedup, endDedup, markPlacing, unmarkPlacing, placeCandidateCluster, canvasScope, bookId, loadScope, loadCanvas, messagesRef]);
  runSummarizeRef.current = runSummarize;

  // 头部「总结讨论」按钮：总结「自上次以来」；成功 toast（带撤销）已移入 runSummarize，避免双弹
  const handleSummarize = useCallback(async () => {
    if (summarizing || landingMessageId) return;
    setSummarizing(true);
    try {
      const r = await runSummarize('since_last');
      if (r.count === 0) toast('没有新的讨论可总结');
    } catch (err) {
      console.error('[ChatPanel] 总结失败:', err);
      toast(`总结失败${err instanceof Error ? `（${err.message}）` : ''}`);
    } finally {
      setSummarizing(false);
    }
  }, [summarizing, landingMessageId, runSummarize]);

  // ── BEV-165 P0：重新提炼覆盖前确认 ──────────────────────────────────────────
  // 提炼入口（按钮触发）：该回答对应的簇里若有「用户手动添加 / 修改」的节点，重新提炼应用时
  // 会覆盖这些改动，故先弹确认；纯 AI、没动过的簇直接进试衣间，不打扰。
  const requestExtract = useCallback((message: AIChatMessage) => {
    if (landingMessageId) return; // 同一时间只允许一条提炼落地
    const { clusters, nodes } = useCanvasStore.getState();
    if (messageClusterHasUserEdits(clusters, nodes, message.id)) {
      setPendingReextract(message);
      return;
    }
    handleExtract(message);
  }, [landingMessageId, handleExtract]);

  // 弹窗「继续重新提炼」：确认后照常进试衣间（后续应用时覆盖，用户已知情）
  const handleConfirmReextract = useCallback(() => {
    const message = pendingReextract;
    setPendingReextract(null);
    if (message) handleExtract(message);
  }, [pendingReextract, handleExtract]);

  // ── BEV-174：撤销此次（一键净删本次落地的新簇；若覆盖了旧簇则连旧簇一并复原） ──────
  const handleUndoExtract = useCallback(async () => {
    const token = extractUndo;
    if (!token) return;
    setExtractUndo(null);
    try {
      if (token.merge) {
        // BEV-262 same_as 还原：候选已并入 target（候选簇已删）→ 删当前 target（含并入+合并结果），
        // 重建 target 并前 + 候选并前两份快照，整体回到这次提炼之前。
        await removeCluster(token.merge.targetClusterId);
        await addCluster(token.merge.targetBefore.cluster, token.merge.targetBefore.nodes, token.merge.targetBefore.edges, { markRecent: false });
        await addCluster(token.merge.candidateBefore.cluster, token.merge.candidateBefore.nodes, token.merge.candidateBefore.edges, { markRecent: false });
        setExtractedIds(prev => { const next = new Set(prev); next.delete(token.messageId); return next; });
        return;
      }
      await removeCluster(token.newClusterId);
      // BEV-277：independent 落位时为本次新建了独立岛 → 删候选后清掉这个空岛
      if (token.createdIslandId) await deleteIsland(token.createdIslandId);
      if (token.replaced) {
        // 这次提炼覆盖了旧簇 → 复原旧簇（连节点带边）；复原的旧簇不再标「新」
        await addCluster(token.replaced.cluster, token.replaced.nodes, token.replaced.edges, { markRecent: false });
      } else {
        // 首次提炼的撤销 → 该来源消息已无簇，状态行回到「提炼到画布」
        setExtractedIds(prev => {
          const next = new Set(prev);
          next.delete(token.messageId);
          return next;
        });
      }
    } catch (err) {
      console.error('[ChatPanel] 撤销此次失败:', err);
      setExtractNotice({ messageId: token.messageId, text: `撤销失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` });
    }
  }, [extractUndo, removeCluster, addCluster, deleteIsland]);

  // ── 多卡总结「撤销此次」：纯确定性回滚，不调 LLM ──────────────────────────────
  const handleUndoSummarize = useCallback(async () => {
    const token = summarizeUndo;
    if (!token) return;
    setSummarizeUndo(null);
    try {
      const st = useCanvasStore.getState();
      // 1) 还原被并入的 target：删当前（含整合结果）→ 复原并前快照。
      //    islandId 沿用当前值（快照里的原岛可能已被 regroup 删掉，避免悬空引用）。
      for (const m of token.merges) {
        const currentIslandId = st.clusters.find(c => c.id === m.targetClusterId)?.islandId ?? m.targetBefore.cluster.islandId;
        await removeCluster(m.targetClusterId).catch(e => console.warn('[ChatPanel] 撤销总结：删除整合卡失败:', e));
        await addCluster({ ...m.targetBefore.cluster, islandId: currentIslandId }, m.targetBefore.nodes, m.targetBefore.edges, { markRecent: false });
      }
      // 2) 净删本次新建簇（用户已手删的容错跳过）
      for (const id of token.newClusterIds) {
        await removeCluster(id).catch(() => {});
      }
      // 3) 清理因撤销变空的非保留岛
      const after = useCanvasStore.getState();
      for (const isl of after.islands) {
        if (isl.positionLocked || isl.titleLocked) continue;
        const hasTop = after.clusters.some(c => c.parentClusterId == null && c.islandId === isl.id);
        if (!hasTop) await deleteIsland(isl.id).catch(() => {});
      }
      // 4) 回退「已提炼」标记 + reload
      setExtractedIds(prev => { const next = new Set(prev); for (const id of token.messageIds) next.delete(id); return next; });
      if (canvasScope) await loadScope(canvasScope); else if (bookId) await loadCanvas(bookId);
      toast('已撤销本次总结', { position: 'top-center' });
    } catch (err) {
      console.error('[ChatPanel] 撤销总结失败:', err);
      toast(`撤销失败，请重试${err instanceof Error ? `（${err.message}）` : ''}`);
    }
  }, [summarizeUndo, removeCluster, addCluster, deleteIsland, canvasScope, bookId, loadScope, loadCanvas]);
  handleUndoSummarizeRef.current = handleUndoSummarize;

  // BEV-285 阶段5：话题切换检测——embed 当前用户消息与上一条比余弦；骤降 + 有未总结讨论 → 建议提炼。
  // fire-and-forget，不阻塞发送；无 SiliconFlow key 时静默跳过。
  const detectTopicShift = useCallback(async (text: string) => {
    try {
      const key = await getSiliconflowKey();
      if (!key) return;
      const emb = await embedQuery(text, key);
      if (!emb?.length) return;
      const prev = prevUserEmbedRef.current;
      prevUserEmbedRef.current = emb;
      if (!prev) return; // 首条用户消息，无可比
      const summarized = await summarizedMsgIds();
      const hasUnsummarized = messagesRef.current.some(
        m => m.role === 'assistant' && m.content.trim() && !summarized.has(m.id),
      );
      if (cosineSim(prev, emb) < TOPIC_SHIFT_SIM && hasUnsummarized) setSuggestSummary(true);
    } catch { /* 检测失败不影响主流程 */ }
  }, [summarizedMsgIds, messagesRef]);

  // 删除本次对话时同步清空提炼态（撤销令牌 / 提示 / 本轮提炼标记），由容器编排调用
  const resetForClear = useCallback(() => {
    setExtractUndo(null);
    setSummarizeUndo(null);
    setExtractNotice(null);
    setExtractedIds(new Set());
  }, []);

  return {
    landingMessageId, extractUndo, summarizeUndo, extractedIds, extractNotice,
    pendingReextract, setPendingReextract,
    summarizing, suggestSummary, setSuggestSummary,
    requestExtract, handleConfirmReextract, handleUndoExtract, handleUndoSummarize, handleSummarize,
    detectTopicShift, resetForClear,
  };
}
