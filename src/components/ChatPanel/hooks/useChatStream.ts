import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  loadHistory,
  saveMessage,
  type AgentProgressEvent,
  type AIChatMessage,
  type BookContext,
  type Citation,
  type SendMessageCallbacks,
} from '@/services/aiChatService';
import type { WebCitation } from '@/services/citationLocator';
import { sendMessageV2 } from '@/services/agentV2/appEntry';
import type { AgentExtraction, ImportedBookCard, OutlineChangeCard } from '@/services/agentV2/protocol';
import { useActiveSessionId } from '@/hooks/useActiveSessionId';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { environmentLabel } from '../chatUtils';
import { attachmentBlock, type ChatAttachment } from '../attachments';
import type { Anchor } from '../types';

/**
 * 发送 / 流式域（从 ChatPanel 外提）：引用上下文、正常问答发送、
 * 流式回调（检索→吐字→归因→落库）、summarize 工具回调转交。
 *
 * Agent 面板重设计新增：
 * - runTurn：sendChat / regenerateLast 共用的「占位回答 → 流式回调 → 落库」一轮执行体。
 * - stopGenerating（物理中止 + 软停止）：BEV-343 真中止基建——AbortController 透传链路物理掐断 LLM；
 *   同时保留软停止逻辑（冻结上屏、解锁输入、半截回答非空则落库、空则移除占位）。
 * - regenerateLast：仅最后一条 assistant 可重出——就地清空内容，复用同一消息 id 重跑一轮，
 *   落库靠 saveMessage 按 id upsert 覆盖旧回答。
 */
/** 全局运行态（悬浮球状态点 + 面板副标题同源）。不订阅、只写，避免流式期间多余重渲染。 */
function setRunState(state: 'idle' | 'running' | 'done') {
  useAgentShellStore.getState().setRunState(state);
}

export function useChatStream(deps: {
  initialContext: string | null;
  bookCtx: BookContext;
  followAnchor: Anchor | null;
  setFollowAnchor: Dispatch<SetStateAction<Anchor | null>>;
  anchorByMessageRef: React.MutableRefObject<Map<string, Anchor>>;
  setMessages: Dispatch<SetStateAction<AIChatMessage[]>>;
  /** 当前消息列表 ref（regenerateLast 取「最后一轮问答」用，避免闭包旧值） */
  messagesRef: React.MutableRefObject<AIChatMessage[]>;
  /** 发送新消息时强制贴底跟随（来自 useChatScroll） */
  stickToBottomNow: () => void;
  /**
   * 多 Session（§3.4）：一轮问答的归属登记。开始时给出「发起这一轮的会话」，
   * 终态（完成 / 出错 / 停止）在**落库之后**再回调一次——useChatPanel 据此做流式守卫、
   * 未读点与「中途切走过就重载历史」的落点。放在 runTurn 里是因为它是 sendChat 与
   * regenerateLast 唯一的公共入口，两条路都不会漏登记、也不会因前置守卫早退而空挂运行态。
   */
  onTurnStart?: (sessionId: string) => void;
  onTurnSettled?: (sessionId: string) => void;
}) {
  const { initialContext, bookCtx, followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, messagesRef, stickToBottomNow, onTurnStart, onTurnSettled } = deps;

  // BEV-368：统一会话键——历史落库/回灌按会话键，不再按 book.id；
  // 多 Session 后这个键就是当前选中的 Session id（与 agent 侧 conversationId 同源）
  const convKey = useActiveSessionId();

  const [contextText, setContextText] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  // 研究过程（agent 硬切 §2.7）：进展事件按 assistant 消息 id 留存，喂三阶段研究卡——
  // 回答上屏前它是空占位的宿主，上屏后仍能展开回看。transient：不落库，刷新即消失。
  const [researchTimelines, setResearchTimelines] = useState<Record<string, AgentProgressEvent[]>>({});
  const isSendingRef = useRef(false);
  // BEV-366：Agent V2 结构化引用（onCitations 给来，onDone 直接采用）
  const pendingV2CitationsRef = useRef<{ citations: Citation[]; webCitations: WebCitation[] } | null>(null);
  // BEV-343：中止控制器（每轮新建，物理掐断 LLM 请求）
  const controllerRef = useRef<AbortController | null>(null);
  // 软停止：指向「截停当前这一轮」的闭包；无进行中轮次时为 null
  const stopRef = useRef<(() => void) | null>(null);

  // 同步外部 initialContext
  useEffect(() => {
    if (initialContext) setContextText(initialContext);
  }, [initialContext]);

  // ── 一轮问答执行体（sendChat / regenerateLast 共用）────────────────────────
  // 调用前提：assistantId 的空占位消息已在列表中，isSendingRef 已置位。
  // userMessageId：本轮用户消息的稳定 id（UI 消息本身已有，直接复用）——V2 路径靠它
  // 落库 user turn 并写进 request.userMessageId（探测环据此过滤 recentTurns 里的当前问题）；
  // 「重新回答」复用上一轮的同一对 user/assistant id，配合 saveMessage 按 id upsert，
  // 避免每次重出都在 agent_messages 里新增一对消息。
  // extraction：点击「提炼到画布」/「总结讨论」冻结的提炼载荷（大纲 2.0 · PRD 13.3）。
  // 普通提问不给——那条路上范围由模型自己圈。
  const runTurn = useCallback(async (assistantId: string, history: AIChatMessage[], userContent: string, userMessageId: string, extraction?: AgentExtraction) => {
    setIsLoading(true);
    setRunState('running');
    // 本轮归属：闭包捕获此刻的 convKey，切走后落库与回调仍指向发起会话
    onTurnStart?.(convKey);
    stickToBottomNow();

    // BEV-366：清空上一轮 V2 结构化引用，避免串轮误挂引用
    pendingV2CitationsRef.current = null;
    // 「重新回答」复用同一条 assistant id：过程视图也要跟着重来，不能叠上一次的轮次
    setResearchTimelines(prev => ({ ...prev, [assistantId]: [] }));

    // BEV-343：创建本轮中止控制器（闭包捕获本轮实例，防旧轮 stop 误杀新轮）
    const controller = new AbortController();
    controllerRef.current = controller;

    let partial = '';   // 已上屏的半截内容（软停止时以此为准落库）
    let stopped = false;
    // 本轮已经落地的书（导入是写操作，取消不回滚）。累计在这里而不是从 messages 里回捞：
    // 落库时机（onDone / 停止）要的是「这一轮到底导了什么」，那是本轮的事实，不是界面状态
    const imported: ImportedBookCard[] = [];
    // 本轮 Agent 对大纲的变更（同理：大纲已经改了 / 一份待确认方案已经落库，取消不回滚）。
    // 一轮只留最后一份——同一轮提交两次计划极罕见，真发生时以最后那份为准，
    // 早先那份的入口仍在 ChangeSet 里（大纲侧栏的撤销入口是第二批的事）
    let outlineChange: OutlineChangeCard | undefined;

    stopRef.current = () => {
      if (stopped) return;
      stopped = true;
      stopRef.current = null;
      setIsLoading(false);
      setIsSearching(false);
      setRunState('done');
      isSendingRef.current = false;
      // BEV-343：物理中止 LLM 请求（捕获本轮 controller 实例）
      controller.abort();
      if (partial.trim()) {
        // 半截回答保留：用户可基于它继续追问；upsert 按 id 覆盖占位
        void saveMessage(convKey, 'assistant', partial, assistantId, undefined, undefined, imported, outlineChange);
      } else if (imported.length > 0 || outlineChange) {
        // 一字未出，但书已经进书架 / 大纲已经改了：**不能**把这条回答删掉。删了历史里就查无此事，
        // 用户过两天回来只看到书架莫名多出一本，或一份待确认方案再也没有确认入口。
        // 落一句实话，卡片照常挂在这条消息上。
        const titles = imported.map(book => `《${book.title}》`).join('');
        const note = [
          imported.length > 0 ? `已导入 ${titles} 到书架` : '',
          outlineChange ? (outlineChange.status === 'applied' ? '大纲已按本次变更更新' : '有一份大纲变更等待你确认') : '',
        ].filter(Boolean).join('；') + '；这一轮的回答被中止了。';
        setMessages(prev => prev.map(m => (m.id === assistantId ? { ...m, content: note } : m)));
        void saveMessage(convKey, 'assistant', note, assistantId, undefined, undefined, imported, outlineChange);
      } else {
        // 一字未出就停：移除空占位，连同它的过程事件一起清掉，不留孤儿研究卡
        setMessages(prev => prev.filter(m => m.id !== assistantId));
        setResearchTimelines(prev => {
          const next = { ...prev };
          delete next[assistantId];
          return next;
        });
      }
      // 停止只可能发生在「人就在这个会话里」（停止入口只对当前视图给），
      // 落点不会走重载分支，故不等上面那次 upsert 落完
      onTurnSettled?.(convKey);
    };

    const callbacks: SendMessageCallbacks = {
      onToolCall: () => {
        if (!stopped) setIsSearching(true);
      },
      onCitations: (citations, webCitations) => {
        pendingV2CitationsRef.current = { citations, webCitations };
      },
      onProgress: (event: AgentProgressEvent) => {
        if (stopped) return;
        setResearchTimelines(prev => ({ ...prev, [assistantId]: [...(prev[assistantId] ?? []), event] }));
        // 导入落地的书直接挂到这条回答上（决策 5/15）：卡片是回答的一部分，
        // 不等 onDone——工具跑完就该看得见，回答还在吐字时卡片已经能点开了
        if (event.kind === 'books_imported' && event.books?.length) {
          const books = event.books;
          imported.push(...books);
          setMessages(prev => prev.map(m => (
            m.id === assistantId
              ? { ...m, importedBooks: [...(m.importedBooks ?? []), ...books] }
              : m
          )));
        }
        // 大纲变更结果卡同理（决策同上）：待确认那一档尤其不能等 onDone——
        // 用户在回答还没吐完时就该看得见「有几项等你确认」并能点
        if (event.kind === 'outline_changed' && event.outlineChange) {
          const change = event.outlineChange;
          outlineChange = change;
          setMessages(prev => prev.map(m => (m.id === assistantId ? { ...m, outlineChange: change } : m)));
        }
      },
      onToken: (token) => {
        if (stopped) return;
        partial += token;
        // BEV-143：开始吐字即进入「输出阶段」，熄灭「查阅书籍内容中」提示
        setIsSearching(false);
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: m.content + token } : m),
        );
      },
      onDone: async (full) => {
        if (stopped) return; // 已截停：半截内容即最终态，丢弃迟到的完整回答
        stopRef.current = null;
        setIsLoading(false);
        setIsSearching(false);
        setRunState('done');
        isSendingRef.current = false;
        // BEV-366：V2 结构化引用直取（编号已与正文 [C n] 对齐）。
        // BEV-379：V1 标记解析回退路径（[E N] / [段落 N] / [W n]）已随 V1 链路退役删除。
        const v2Citations = pendingV2CitationsRef.current;
        pendingV2CitationsRef.current = null;
        const citations: Citation[] = v2Citations?.citations ?? [];
        const webCitations: WebCitation[] = v2Citations?.webCitations ?? [];

        // 用最终完整内容更新（防止流式 race condition）
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: full, citations: citations.length ? citations : undefined, webCitations: webCitations.length ? webCitations : undefined } : m),
        );
        await saveMessage(convKey, 'assistant', full, assistantId, citations, undefined, imported, outlineChange);
        // 落库之后才报「本轮已了结」：切走过的会话要靠重载历史才能看到这条回答，
        // 早报一步就会重载到一份还没有答案的历史
        onTurnSettled?.(convKey);
      },
      onError: (err) => {
        if (stopped) return;
        stopRef.current = null;
        setIsLoading(false);
        setIsSearching(false);
        setRunState('done');
        isSendingRef.current = false;
        const errMsg = `抱歉，出现了错误：${err.message}`;
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: errMsg } : m),
        );
        onTurnSettled?.(convKey);
      },
    };

    // BEV-379：V1 链路已退役，Agent V2 是唯一链路。
    // turnIds：过滤当前问题重复注入 + 「重新回答」按 id upsert 覆盖。
    await sendMessageV2(bookCtx, history, userContent, callbacks, {
      signal: controller.signal,
      turnIds: { user: userMessageId, assistant: assistantId },
      ...(extraction ? { extraction } : {}),
    });
  }, [convKey, bookCtx, setMessages, stickToBottomNow, onTurnStart, onTurnSettled]);

  // ── 正常问答发送 ──────────────────────────────────────────────────────────
  const sendChat = useCallback(async (text: string, attachments: ChatAttachment[] = [], opts?: { extraction?: AgentExtraction }) => {
    if (isSendingRef.current) return;
    isSendingRef.current = true;

    // BEV-343：清理旧控制器防泄漏
    controllerRef.current = null;

    const ctx = contextText;
    setContextText(null);

    // S5：发送时锁定锚点，绑定到本轮 AI 回答；随即清空锚点态（一次追问只绑一条回答）
    const anchor = followAnchor;
    setFollowAnchor(null);

    // 用户消息入列 + 持久化。附件说明块与 [引用] 同列进正文（见 attachments.ts）：
    // 模型据此拿到文件路径，落库与历史回放也白拿一份，不必为附件另开一张表。
    const withAttachments = attachments.length > 0
      ? `${attachmentBlock(attachments)}\n\n${text}`
      : text;
    const userMsg: AIChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: ctx ? `[引用] ${ctx}\n\n${withAttachments}` : withAttachments,
      createdAt: Date.now(),
      // 发问时的浏览环境：供本轮消息 meta 展示 + 落库（全局时间线据此渲环境分隔线）
      env: environmentLabel(bookCtx.scope, { title: bookCtx.title }) ?? undefined,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
    setMessages(prev => [...prev, userMsg]);
    await saveMessage(convKey, 'user', userMsg.content, userMsg.id, undefined, userMsg.env);

    // AI 回复占位（流式逐字填入）
    const assistantId = crypto.randomUUID();
    // 带锚点的回答：记下 messageId → 锚点，供该条「提炼到画布」时自动连锚点边
    if (anchor) anchorByMessageRef.current.set(assistantId, anchor);
    const assistantMsg: AIChatMessage = { id: assistantId, role: 'assistant', content: '', createdAt: Date.now() };
    setMessages(prev => [...prev, assistantMsg]);
    setIsLoading(true);
    // 悬浮球先亮起来：从点发送到 runTurn 之间还隔着一次历史读库
    setRunState('running');
    // 发送新消息：强制贴底跟随
    stickToBottomNow();

    // 发送前的 history 不含刚加的 userMsg（V2 记忆由仓库层加载，history 仅保留签名兼容）
    const historySnapshot = await loadHistory(convKey);
    await runTurn(assistantId, historySnapshot, userMsg.content, userMsg.id, opts?.extraction);
  }, [contextText, convKey, followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, stickToBottomNow, runTurn]);

  // ── 软停止：截停当前进行中的一轮 ─────────────────────────────────────────
  const stopGenerating = useCallback(() => {
    stopRef.current?.();
  }, []);

  // ── 重新回答：仅最后一条 assistant，就地清空后复用同一 id 重跑一轮 ─────────
  const regenerateLast = useCallback(async () => {
    if (isSendingRef.current) return;
    const all = messagesRef.current;
    const last = all[all.length - 1];
    if (!last || last.role !== 'assistant') return;
    // 找到本轮提问（最后一条 assistant 前最近的 user）
    let ui = all.length - 2;
    while (ui >= 0 && all[ui].role !== 'user') ui--;
    if (ui < 0) return;

    isSendingRef.current = true;
    setIsLoading(true);
    // 就地清空旧回答（内容 + 引用），流式重新填入；落库由 onDone 的 upsert 覆盖。
    // **书卡片不清**：重答重跑的是「答案」，不是已经发生的写操作——那些书此刻真的在书架里。
    // 清掉再重跑，模型多半会照着同一份来源再导一次、撞上按路径查重，然后回一句
    // 「已经在书架里了」——用户点「重新回答」得到的却是这么一句莫名其妙的话。
    setMessages(prev => prev.map(m => (
      m.id === last.id ? { ...m, content: '', citations: undefined } : m
    )));
    // history 用内存态干净切出「本轮之前」（仅保留签名兼容；V2 记忆由仓库层加载）
    const history = all.slice(0, ui);
    // 复用上一轮的同一对 user/assistant id（问题 5）：user 内容不变、assistant 被覆盖为新结果，
    // agent_messages 靠 saveMessage 的按 id upsert 不新增消息。
    await runTurn(last.id, history, all[ui].content, all[ui].id);
  }, [messagesRef, setMessages, runTurn]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  return { contextText, isLoading, isSearching, researchTimelines, sendChat, stopGenerating, regenerateLast, handleRemoveContext };
}
