import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { loadHistory, loadHistoryBefore, clearConversation, type AIChatMessage, type BookContext, type ResearchScope } from '@/services/aiChatService';
import { HISTORY_ROUNDS } from '@/services/aiChatStore';
import { useActiveSessionId } from '@/hooks/useActiveSessionId';
import { deleteAgentConversation } from '@/services/agentV2/appEntry';
import { activeSessionId, setActiveSessionId } from '@/services/agentV2/session/activeSession';
import { createSession } from '@/services/agentV2/persistence/sessionStore';
import { loadSummarizedMessageIds } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useAgentSessionUiStore } from '@/stores/agentSessionUiStore';
import { deriveSessionTitle, shouldApplyStreamUpdate } from './sessionUiHelpers';
import type { ChatAttachment } from './attachments';
import type { Book } from '@/types/book';
import type { CanvasScope } from '@/services/canvasService';
import type { Anchor } from './types';
import { environmentLabel, type ChatPhase } from './chatUtils';
import { buildResearchTimeline, countTimelineTools, deriveResearchStage } from './researchTimeline';
import { useChatScroll } from './hooks/useChatScroll';
import { useChatStream } from './hooks/useChatStream';
import { useResumeDelivery } from './hooks/useResumeDelivery';
import { extractionEntryForDiscussion, extractionEntryForMessage, type OutlineExtractionEntry } from './extractionEntry';

/** 旧提炼入口退役后留下的空实现（见 VM 返回处的注释）。 */
const noop = (..._args: unknown[]) => {};

/**
 * ChatPanel 容器编排 hook（对齐 #407 ReaderPage 拆分约定）。
 * 持有跨域共享 state/ref（messages/followAnchor/两个消息 ref），
 * 组合 useChatStream → useChatScroll（用 stickRef 打断 stream↔scroll 环），
 * 收口 clearConversation / handleSend / 挂载与镜头 effect，返回视图所需 VM。
 *
 * 大纲 2.0 阶段 4 · 入口切换：「提炼到画布」与「总结讨论」改为发起一次 Agent 提炼任务
 * （extractionEntry 组装载荷 → sendChat → appEntry 冻结进 request）。旧的两段式落卡链路
 * （hooks/useCanvasExtract + extractFlow/landing/placement）仍留在仓库里但**不再被引用**：
 * 要切回旧行为，把下面 runExtraction / requestExtract / handleSummarize 三处换回
 * `const extract = useCanvasExtract({ bookId, bookCtx, canvasScope, messagesRef, anchorByMessageRef })`
 * 并把 VM 里的同名字段接回 extract.* 即可（阶段 5 删除旧链路后本行注释一并作废）。
 */
export function useChatPanel(props: {
  initialContext: string | null;
  /** 空主题（无成员书）下缺席——此时会话与画布都锚在项目上，见 bookCtx / canvasScope */
  book?: Book;
  currentChapter: string;
  canvasScope?: CanvasScope;
  /** 研究范围（多书主题情境）：喂给对话 Agent 做情境感知；缺省 = 单书旧行为 */
  researchScope?: ResearchScope;
}) {
  const { initialContext, book, currentChapter, canvasScope, researchScope } = props;

  // ── 跨域共享 state / ref ──
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  // 取「前一条提问」等用：避免 useCallback 闭包拿到旧 messages
  const messagesRef = useRef<AIChatMessage[]>([]);
  messagesRef.current = messages;
  // S5 BEV-132：当前追问锚点（来自画布节点「深入追问」）；发送后绑定到对应回答消息上（仅内存）
  const [followAnchor, setFollowAnchor] = useState<Anchor | null>(null);
  const anchorByMessageRef = useRef<Map<string, Anchor>>(new Map());
  // 打断 stream↔scroll 环：sendChat 需要 stickToBottomNow，而它来自后调用的 useChatScroll
  const stickRef = useRef<() => void>(() => {});
  // BEV-141：删除当前会话的二次确认弹窗（多 Session 后语义从「删全部记录」收窄到「删这一个会话」）
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // B 块「加载更早」：首屏只取最近一窗，再往前按游标翻页；翻空一次即认定到顶
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  // 空主题下无锚点书：bookId 留空串，焦点冻结改由 scope.projectId 承担
  //（focusFor 有 scope 时本就不冻结 currentBook）。会话键与浏览环境无关，见下方 convKey。
  const bookId = book?.id ?? '';
  const bookCtx = useMemo<BookContext>(() => ({
    bookId,
    title: book?.title ?? '',
    author: book?.author ?? '',
    currentChapter,
    scope: researchScope,
  }), [bookId, book?.title, book?.author, currentChapter, researchScope]);

  // BEV-368：统一会话键——ChatPanel 历史层与 agentV2 记忆层共用，不再各自按 book.id 拼键。
  // 多 Session 后它是「当前选中的 Session id」，切 Session 时下面的历史加载 effect 随之重跑。
  const convKey = useActiveSessionId();

  // ── 多 Session（§3.4）：一轮问答的归属 ──
  // 发起当前这一轮的会话 id（null = 没有进行中的轮次）。用 ref 不用 state：
  // 流式回调要同步读到最新值，state 的闭包快照会漏判。
  const streamSessionRef = useRef<string | null>(null);
  // 本轮期间人是否离开过发起会话——决定完成时是「就地 finalize」还是「重载历史」
  const leftDuringStreamRef = useRef(false);
  const runningSessionId = useAgentSessionUiStore(s => s.runningSessionId);

  // 全局运行态（悬浮球状态点同源）：面板可能关着，副标题据此与它保持一致
  const runState = useAgentShellStore(s => s.runState);
  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const loadScope = useCanvasStore(s => s.loadScope);
  const pendingFollowup = useCanvasStore(s => s.pendingFollowup);
  const consumeFollowup = useCanvasStore(s => s.consumeFollowup);
  const pendingAgentMessage = useCanvasStore(s => s.pendingAgentMessage);
  const consumeAgentMessage = useCanvasStore(s => s.consumeAgentMessage);

  // ── 提炼入口态（大纲 2.0 阶段 4）──
  // 目标研究主题：优先取研究范围里的主题 id（与 appEntry 冻结 focus.currentTopic 同一个值），
  // 其次是画布镜头。两者都没有 = 纯单书 / 书架页，没有可写入的大纲 → 提炼入口整组降级
  //（按钮照旧渲染，点了只回一句提示，不发无处落地的任务）。
  const topicId = researchScope?.projectId ?? (canvasScope?.kind === 'project' ? canvasScope.id : null) ?? null;
  // 正在提炼的那条回答（同一时间只允许一条，其余入口置灰）
  const [landingMessageId, setLandingMessageId] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  // 本会话内已发起过提炼的消息（历史里的「已提炼」由 MessageBubble 自己查库）
  const [extractedIds, setExtractedIds] = useState<Set<string>>(new Set());
  const [extractNotice, setExtractNotice] = useState<{ messageId: string; text: string } | null>(null);
  // 新链路自己的运行信号（画布顶部「Agent 正在整理大纲…」）：旧链路的 dedupRunning /
  // pendingPlacementIds / recentClusterId 一个都不碰，见 canvasStore/changeMarks 头注释。
  const beginOutlineAgentRun = useCanvasStore(s => s.beginOutlineAgentRun);
  const endOutlineAgentRun = useCanvasStore(s => s.endOutlineAgentRun);

  // ── 组合域 hook：stream → scroll ──

  // 流式守卫（§3.4-2）：给 useChatStream 的是这一层包装，不是原始 setter——
  // 人切走之后，本轮的 token / 归因 / 完成态都不许再灌进当前视图（历史加载那条 effect
  // 仍用原始 setMessages，否则切过去就看不到目标会话的历史了）。
  const setMessagesGuarded = useCallback<Dispatch<SetStateAction<AIChatMessage[]>>>(updater => {
    if (!shouldApplyStreamUpdate(streamSessionRef.current, activeSessionId())) return;
    setMessages(updater);
  }, []);

  const handleTurnStart = useCallback((sessionId: string) => {
    streamSessionRef.current = sessionId;
    leftDuringStreamRef.current = false;
    useAgentSessionUiStore.getState().setRunningSession(sessionId);
  }, []);

  // 本轮了结（已落库）后的三种落点（§3.4-3）
  const handleTurnSettled = useCallback((sessionId: string) => {
    // 迟到的终态：这一轮早已被别的轮次接手，不该再动运行态与落点
    if (streamSessionRef.current !== sessionId) return;
    const leftDuringStream = leftDuringStreamRef.current;
    streamSessionRef.current = null;
    leftDuringStreamRef.current = false;
    const ui = useAgentSessionUiStore.getState();
    ui.setRunningSession(null);
    void ui.refreshSessions();

    if (activeSessionId() !== sessionId) {
      // ① 人在别的会话：只留未读点 + 一句通知，当前视图一动不动
      ui.markUnread(sessionId);
      const title = ui.sessions.find(s => s.id === sessionId)?.title;
      toast(title ? `「${title}」已完成` : '另一个会话的回答已完成');
      return;
    }
    if (leftDuringStream) {
      // ② 中途切走过又切了回来：流式占位早被切换时的历史重载冲掉，就地 finalize 无处可挂，
      //    只能按落库结果重载一次
      void loadHistory(sessionId).then(loaded => {
        if (activeSessionId() !== sessionId) return;
        setMessages(loaded);
        setHasEarlier(loaded.length >= HISTORY_ROUNDS * 2);
      });
    }
    // ③ 全程没切走：现有就地 finalize 路径已经把回答落到视图上，这里什么都不做
  }, []);

  const stream = useChatStream({
    initialContext, bookCtx,
    followAnchor, setFollowAnchor, anchorByMessageRef, setMessages: setMessagesGuarded, messagesRef,
    stickToBottomNow: () => stickRef.current(),
    onTurnStart: handleTurnStart,
    onTurnSettled: handleTurnSettled,
  });

  // P1-5：断点恢复结果原地上屏——面板开着期间登记 + 订阅，命中本会话的 delivery 按 id 去重追加
  const resumedIds = useResumeDelivery(convKey, setMessages);

  const scroll = useChatScroll({
    messages,
    isLoading: stream.isLoading,
    isSearching: stream.isSearching,
    landingMessageId,
  });
  stickRef.current = scroll.stickToBottomNow;

  // ── 挂载 / 镜头 effect ──
  // 加载历史：会话键全局唯一（B 块），换书/换主题都不重载、不切换历史。
  // 取满一窗即可能还有更早的，据此决定「加载更早」按钮出不出。
  useEffect(() => {
    // 多 Session：切走时给在飞的那一轮记一笔「曾离开」，完成后据此决定要不要重载历史
    if (streamSessionRef.current && streamSessionRef.current !== convKey) leftDuringStreamRef.current = true;
    loadHistory(convKey).then(loaded => {
      // 回来路上又切走了：迟到的历史不许盖掉现在这个会话的消息
      if (activeSessionId() !== convKey) return;
      setMessages(loaded);
      setHasEarlier(loaded.length >= HISTORY_ROUNDS * 2);
    });
  }, [convKey]);

  // 「加载更早」：以已上屏最早一条为游标往前翻一页。加载后维持视口锚定——
  // 前插内容会把当前视口整体推下去，按 scrollHeight 差值补偿 scrollTop 才能停在原处。
  const loadEarlier = useCallback(async () => {
    const earliest = messagesRef.current[0];
    if (!earliest || loadingEarlier) return;
    setLoadingEarlier(true);
    const el = scroll.scrollRef.current;
    const heightBefore = el?.scrollHeight ?? 0;
    try {
      const older = await loadHistoryBefore(convKey, earliest.createdAt);
      if (older.length === 0) { setHasEarlier(false); return; }
      setMessages(prev => [...older, ...prev]);
      requestAnimationFrame(() => {
        const node = scroll.scrollRef.current;
        if (node) node.scrollTop += node.scrollHeight - heightBefore;
      });
    } finally {
      setLoadingEarlier(false);
    }
  }, [convKey, loadingEarlier, scroll.scrollRef]);

  // 载入画布数据（提炼后入库的簇）。BEV-190：主壳传入 project 镜头时载项目范围，不劫持回 book。
  // 全局浮层化后面板在书架页也挂着：无镜头无书时不得触发任何画布加载（会把画布 store 清成空）。
  useEffect(() => {
    if (canvasScope) void loadScope(canvasScope);
    else if (bookId) loadCanvas(bookId);
  }, [bookId, canvasScope, loadCanvas, loadScope]);

  // S5 BEV-132：响应画布节点「深入追问」→ 设为当前锚点（ChatInput 据此显示 chip 并聚焦）
  useEffect(() => {
    if (!pendingFollowup) return;
    setFollowAnchor(pendingFollowup);
    consumeFollowup();
  }, [pendingFollowup, consumeFollowup]);

  // 总结边界可视化：最后一条「已作为画布簇来源」的 AI 消息 id（分隔线渲在它之后），
  // 与 runSummarize('since_last') 的圈定口径同源（loadSummarizedMessageIds 查 DB）。
  // 依赖 messages.length 而非 messages 本体——流式逐 token 只改内容不改长度，避免逐 token 查库；
  // extractedIds / summarizing 变化覆盖「提炼完成 / 总结完成」两类边界移动时机
  //（撤销后的边界回退由撤销入口那边重载画布带出，不再进这条依赖）。
  const [summaryBoundaryId, setSummaryBoundaryId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    // 无镜头无书（书架页）：提炼动作整体不出，边界线自然也不查
    if (!canvasScope && !bookId) { setSummaryBoundaryId(null); return; }
    const aiMsgs = messagesRef.current.filter(m => m.role === 'assistant' && m.content.trim());
    if (aiMsgs.length === 0) { setSummaryBoundaryId(null); return; }
    loadSummarizedMessageIds(aiMsgs.map(m => m.id)).then(ids => {
      if (!alive) return;
      const last = [...aiMsgs].reverse().find(m => ids.has(m.id));
      setSummaryBoundaryId(last?.id ?? null);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 刻意用 length 代替 messages 本体（见上注释）
  }, [messages.length, extractedIds, summarizing, canvasScope, bookId]);

  // ── 跨域编排 ──
  // 新建会话（§3.2）：只在内存里起一个 id，**不写库**——首条消息发送时才 createSession。
  // 历史加载对不存在的会话返回空，自然落到空状态。
  const startTempSession = useCallback(() => {
    const id = useAgentSessionUiStore.getState().beginTempSession();
    setActiveSessionId(id);
  }, []);

  // BEV-141：删除一个会话的对话记录与记忆（确认后执行）；删库失败则不清 UI，避免重载后又出现。
  // 必须按 id 参数化：从历史列表删别的会话时，当前视图一行都不该动。
  const handleDeleteSession = useCallback(async (id: string) => {
    setShowDeleteConfirm(false);
    const ui = useAgentSessionUiStore.getState();
    // 删的是正在跑的那个会话：先按现有口径截停，免得半截回答又写回一个已经删掉的会话
    if (ui.runningSessionId === id) stream.stopGenerating();
    try {
      // A2 删除口径统一：V1 的 clearConversation 只清 ai_conversations，agent 侧记忆
      //（agent_messages + 滚动摘要）不清就会继续注入 agent——用户删了对话模型却还记得。
      // convKey 与 agent 侧 conversationId 同为当前 Session id，同串直传，无需映射。
      //
      // F9 顺序：agent 记忆**先**删。两步不是一个事务，中途失败必留残缺态，只能挑代价小的那种：
      // agent 先失败 ⇒ V1 对话完好、UI 不清，用户原地重试即可；反过来 V1 先删掉再失败，
      // 对话记录已经没了、UI 却不清，重试也补不回来，且 agent 记忆残留会继续注入。
      await deleteAgentConversation(id);
      await clearConversation(id);
    } catch (e) {
      console.error('[ChatPanel] 删除对话失败:', e);
      return;
    }
    ui.dropSession(id);
    const sessions = await ui.refreshSessions();
    // 删的是别的会话：当前视图不受影响，到此为止
    if (activeSessionId() !== id) return;

    // 删的是当前会话（§3.5）：落点 = 最新一条会话；一条不剩就进临时新会话态
    setMessages([]);
    setExtractedIds(new Set());
    setExtractNotice(null);
    setFollowAnchor(null);
    const next = sessions.find(s => s.id !== id);
    if (next) {
      const store = useAgentSessionUiStore.getState();
      store.clearTempSession();
      store.clearUnread(next.id);
      setActiveSessionId(next.id);
    } else {
      startTempSession();
    }
  }, [stream, startTempSession]);

  const handleSend = useCallback(async (text: string, attachments: ChatAttachment[] = []) => {
    const ui = useAgentSessionUiStore.getState();
    // 临时会话的首条消息（§3.2）：先把会话行落库（标题取自首问），再走原发送链路。
    // 落库失败（浏览器预览无 DB）不拦发送：临时态留着，下一条消息还会再试一次。
    if (ui.tempSessionId && ui.tempSessionId === convKey) {
      try {
        // 只发附件不打字时用第一个附件名当会话标题，别落一个空标题的会话
        await createSession({
          id: convKey,
          title: deriveSessionTitle(text || attachments[0]?.name || ''),
        });
        ui.clearTempSession();
        void ui.refreshSessions();
      } catch (e) {
        console.error('[ChatPanel] 新会话落库失败:', e);
      }
    }
    void stream.sendChat(text, attachments);
  }, [convKey, stream]);

  // 画布快捷入口（「生成文章」）代发的一条用户消息：走与手打完全相同的发送链路，
  // 能力仍归 agent，按钮只是替用户把话说出来。
  // 在飞的一轮里 sendChat 会被 isSendingRef 静默吞掉（输入框那边靠 isLoading 置灰兜底），
  // 这里没有输入框可置灰，只能把信号消费掉并留一行痕，不弹错打断当前那一轮。
  useEffect(() => {
    if (!pendingAgentMessage) return;
    consumeAgentMessage();
    if (stream.isLoading) {
      console.warn('[ChatPanel] 当前还有一轮回答在进行中，画布代发的消息已丢弃:', pendingAgentMessage.text);
      return;
    }
    void handleSend(pendingAgentMessage.text);
  }, [pendingAgentMessage, consumeAgentMessage, stream.isLoading, handleSend]);

  // ── 提炼入口（大纲 2.0 阶段 4）────────────────────────────────────────────────
  // 两个入口只差「范围谁来圈」（见 extractionEntry），组装完全部汇进同一条发送链路：
  // sendChat 带 extraction → appEntry 冻结进 AgentRequest → 提炼任务在 Agent 循环里跑完。
  // 期间画布顶部出「Agent 正在整理大纲…」，跑完重读镜头把新卡与绿标一并带上来。
  const runExtraction = useCallback(async (entry: OutlineExtractionEntry) => {
    beginOutlineAgentRun();
    try {
      await stream.sendChat(entry.text, [], { extraction: entry.extraction });
    } finally {
      endOutlineAgentRun();
      // 大纲已经改了（写操作不因取消回滚）：无论成败都重读一次，重载顺带刷新变更标记。
      // 没有 project 镜头就不必读——那种情况下 topicId 也取不到，本函数根本进不来。
      if (canvasScope) {
        await loadScope(canvasScope).catch(e => console.warn('[ChatPanel] 提炼后重载画布失败:', e));
      }
    }
  }, [stream, beginOutlineAgentRun, endOutlineAgentRun, canvasScope, loadScope]);

  // 单条回答的「提炼到画布」。同一时间只允许一条：新链路一轮对话就是一次任务，
  // 现有架构只有一个 controller，并发第二轮会被 sendChat 静默吞掉，不如在入口挡住并说清楚。
  const requestExtract = useCallback((message: AIChatMessage) => {
    // 无研究主题（纯散书 / 书架页）时入口本就不渲染（canExtract），这里只是双保险
    if (!topicId || landingMessageId || summarizing) return;
    if (stream.isLoading) {
      setExtractNotice({ messageId: message.id, text: '当前还有一轮回答在进行中，稍后再试' });
      return;
    }
    setExtractNotice(null);
    setLandingMessageId(message.id);
    // 连提问一起给：模型据此才知道这条回答在回答什么（取不到就只给回答）
    const list = messagesRef.current;
    const idx = list.findIndex(m => m.id === message.id);
    const prev = idx > 0 ? list[idx - 1] : undefined;
    const questionId = prev?.role === 'user' ? prev.id : null;
    void runExtraction(extractionEntryForMessage(topicId, message, questionId))
      .then(() => setExtractedIds(prev2 => new Set(prev2).add(message.id)))
      .catch(err => {
        console.error('[ChatPanel] 发起提炼失败:', err);
        setExtractNotice({ messageId: message.id, text: `提炼没发起成功${err instanceof Error ? `（${err.message}）` : ''}` });
      })
      .finally(() => setLandingMessageId(null));
  }, [landingMessageId, summarizing, topicId, stream.isLoading, messagesRef, runExtraction]);

  // 头部「总结讨论」= 用户说「总结我们刚才的讨论」（PRD 13.3）：不冻结消息范围，
  // 上次总结以来的边界交给模型用 read_conversation 自己圈。
  const handleSummarize = useCallback(async () => {
    if (!topicId || summarizing || landingMessageId) return;
    if (stream.isLoading) {
      toast('当前还有一轮回答在进行中，稍后再试');
      return;
    }
    setSummarizing(true);
    try {
      await runExtraction(extractionEntryForDiscussion(topicId));
    } catch (err) {
      console.error('[ChatPanel] 发起总结失败:', err);
      toast(`总结没发起成功${err instanceof Error ? `（${err.message}）` : ''}`);
    } finally {
      setSummarizing(false);
    }
  }, [summarizing, landingMessageId, topicId, stream.isLoading, runExtraction]);

  // 「切了主题还没提问」的临时提示：当前浏览环境已经与时间线上最后一条留痕不同时，
  // 在消息流尾部预告一条同款分隔线。纯内存态、不落库——真正的分隔线由下一条用户消息的
  // env 落库后接管（发完消息 last.env 即等于 envLabel，本条自然消失）。
  const envLabel = useMemo(() => environmentLabel(researchScope, book) ?? null, [researchScope, book]);
  const [envNotice, setEnvNotice] = useState<string | null>(null);
  useEffect(() => {
    const lastWithEnv = [...messagesRef.current].reverse().find(m => m.env);
    setEnvNotice(envLabel && lastWithEnv?.env && lastWithEnv.env !== envLabel ? envLabel : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- messagesRef 取最新值，用 length 触发即可
  }, [envLabel, messages.length]);

  const hasMessages = messages.length > 0;
  // 流式占位：AI 回复在收到首个 token 前 content 为空。在飞的空占位照常渲染，
  // 作为研究过程卡的宿主（卡在「理解问题」态立即出现），不再单独出底部生成指示器。
  const lastMsg = messages[messages.length - 1];
  // 面板副标题的三态：末条 assistant 有无内存过程事件，区分「本轮刚完成」与「闲置」
  const lastEvents = lastMsg?.role === 'assistant' ? stream.researchTimelines[lastMsg.id] : undefined;
  // 与全局运行态取并：面板关着期间跑完的一轮，重新打开时副标题仍如实显示「研究完成」
  const phase: ChatPhase = (stream.isLoading || runState === 'running')
    ? 'running'
    : ((lastEvents && lastEvents.length > 0) || runState === 'done' ? 'done' : 'idle');
  // 副标题上的检索次数与研究卡同源（同一串事件、同一套归约）
  const researchToolCount = useMemo(
    () => (lastEvents ? countTimelineTools(buildResearchTimeline(lastEvents)) : 0),
    [lastEvents],
  );
  // 副标题的措辞口径与研究卡同源：纯导入的一轮不能报「研究中 / 研究完成」
  const researchMode = useMemo(
    () => deriveResearchStage(lastEvents ?? [], { streaming: false, hasContent: false }).mode,
    [lastEvents],
  );

  // 多 Session（§3.4-5/6）：在飞的那一轮属于别的会话时，当前视图既不该出流式表现
  // （空占位气泡 / 停止按钮），也不许再发一问（现有架构只有一个 controller，不并发两轮）。
  const runningElsewhere = runningSessionId !== null && runningSessionId !== convKey;
  const streamingHere = stream.isLoading && !runningElsewhere;
  // 切回运行中的会话（§3.4-4）：历史重载后没有流式占位可挂，尾部补一个「正在研究」指示
  const showRunningPlaceholder = streamingHere && lastMsg?.role !== 'assistant';

  return {
    // 数据 / 派生
    messages, hasMessages, phase, researchToolCount, researchMode, summaryBoundaryId, resumedIds, envNotice,
    isLoading: streamingHere, isSearching: stream.isSearching,
    researchTimelines: stream.researchTimelines,
    anchorByMessageRef, followAnchor, setFollowAnchor,
    // 发送 / 停止 / 重答
    contextText: stream.contextText, handleRemoveContext: stream.handleRemoveContext, handleSend,
    stopGenerating: stream.stopGenerating, regenerateLast: stream.regenerateLast,
    // 滚动
    scrollRef: scroll.scrollRef, showJumpToBottom: scroll.showJumpToBottom, showTopFade: scroll.showTopFade,
    handleScroll: scroll.handleScroll, jumpToBottom: scroll.jumpToBottom,
    // 更早历史分页
    hasEarlier, loadingEarlier, loadEarlier,
    // 提炼 / 总结（新链路）。canExtract：没有研究主题就没有可写入的大纲，两个入口整组不出
    landingMessageId, extractedIds, extractNotice, canExtract: !!topicId,
    requestExtract, summarizing, handleSummarize,
    // 旧链路留在视图契约里的四个入口（阶段 5 随 ChatPanel.tsx 的对应 UI 一起删）：
    // 「撤销此次」已移到变更结果卡与大纲侧栏（ChangeSet 粒度），覆盖手改的事前确认由执行器的
    // 风险判定接管（高风险 → 待确认卡），话题切换建议条依赖旧提炼的 embedding 链路。
    // 三者在新链路下都不再有触发条件，这里给恒定空值让它们静默失效，而不是留半条会误导人的路。
    extractUndo: null as { messageId: string } | null,
    handleUndoExtract: noop,
    suggestSummary: false,
    setSuggestSummary: noop,
    pendingReextract: null as AIChatMessage | null,
    setPendingReextract: noop,
    handleConfirmReextract: noop,
    // 多 Session
    convKey, runningElsewhere, showRunningPlaceholder, startTempSession, handleDeleteSession,
    // 弹窗
    showDeleteConfirm, setShowDeleteConfirm,
  };
}
