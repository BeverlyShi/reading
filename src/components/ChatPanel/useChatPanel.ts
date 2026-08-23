import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { loadHistory, loadHistoryBefore, clearConversation, type AIChatMessage, type BookContext, type ResearchScope } from '@/services/aiChatService';
import { HISTORY_ROUNDS } from '@/services/aiChatStore';
import { useActiveSessionId } from '@/hooks/useActiveSessionId';
import { deleteAgentConversation } from '@/services/agentV2/appEntry';
import { activeSessionId, setActiveSessionId } from '@/services/agentV2/session/activeSession';
import { createSession } from '@/services/agentV2/persistence/sessionStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useAgentSessionUiStore } from '@/stores/agentSessionUiStore';
import { deriveSessionTitle, shouldApplyStreamUpdate } from './sessionUiHelpers';
import type { ChatAttachment } from './attachments';
import type { Book } from '@/types/book';
import { environmentLabel, type ChatPhase } from './chatUtils';
import { buildResearchTimeline, countTimelineTools, deriveResearchStage } from './researchTimeline';
import { useChatScroll } from './hooks/useChatScroll';
import { useChatStream } from './hooks/useChatStream';
import { useResumeDelivery } from './hooks/useResumeDelivery';

/**
 * ChatPanel 容器编排 hook（对齐 #407 ReaderPage 拆分约定）。
 * 持有跨域共享 state/ref（messages/消息 ref），
 * 组合 useChatStream → useChatScroll（用 stickRef 打断 stream↔scroll 环），
 * 收口 clearConversation / handleSend / 挂载与镜头 effect，返回视图所需 VM。
 */
export function useChatPanel(props: {
  initialContext: string | null;
  /** 空主题（无成员书）下缺席——此时会话锚在项目上，见 bookCtx */
  book?: Book;
  currentChapter: string;
  /** 研究范围（多书主题情境）：喂给对话 Agent 做情境感知；缺省 = 单书旧行为 */
  researchScope?: ResearchScope;
}) {
  const { initialContext, book, currentChapter, researchScope } = props;

  // ── 跨域共享 state / ref ──
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  // 取「前一条提问」等用：避免 useCallback 闭包拿到旧 messages
  const messagesRef = useRef<AIChatMessage[]>([]);
  messagesRef.current = messages;
  // 打断 stream↔scroll 环：sendChat 需要 stickToBottomNow，而它来自后调用的 useChatScroll
  const stickRef = useRef<() => void>(() => {});
  // BEV-141：删除当前会话的二次确认弹窗（多 Session 后语义从「删全部记录」收窄到「删这一个会话」）
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // B 块「加载更早」：首屏只取最近一窗，再往前按游标翻页；翻空一次即认定到顶
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  // 空主题下无锚点书：bookId 留空串。会话键与浏览环境无关，见下方 convKey。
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
    setMessages: setMessagesGuarded, messagesRef,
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
    messages, hasMessages, phase, researchToolCount, researchMode, resumedIds, envNotice,
    isLoading: streamingHere, isSearching: stream.isSearching,
    researchTimelines: stream.researchTimelines,
    // 发送 / 停止 / 重答
    contextText: stream.contextText, handleRemoveContext: stream.handleRemoveContext, handleSend,
    stopGenerating: stream.stopGenerating, regenerateLast: stream.regenerateLast,
    // 滚动
    scrollRef: scroll.scrollRef, showJumpToBottom: scroll.showJumpToBottom, showTopFade: scroll.showTopFade,
    handleScroll: scroll.handleScroll, jumpToBottom: scroll.jumpToBottom,
    // 更早历史分页
    hasEarlier, loadingEarlier, loadEarlier,
    // 多 Session
    convKey, runningElsewhere, showRunningPlaceholder, startTempSession, handleDeleteSession,
    // 弹窗
    showDeleteConfirm, setShowDeleteConfirm,
  };
}
