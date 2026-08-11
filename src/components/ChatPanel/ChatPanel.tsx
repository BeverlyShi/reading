import { Fragment } from 'react';
import { Sparkles, ChevronDown, Trash2, AlertTriangle, TriangleAlert, Wand2, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';
import { conversationKeyFor } from '@/services/conversationKey';
import { ChatInput } from './ChatInput';
import { MessageBubble } from './components/MessageBubble';
import { GeneratingIndicator } from './components/AuroraPill';
import { ChatEmptyState } from './components/ChatEmptyState';
import { DecisionCard } from './components/DecisionCard';
import { chatPlaceholder } from './chatUtils';
import { useChatPanel } from './useChatPanel';
import { useSummaryHealth } from './hooks/useSummaryHealth';
import { useAgentDecisionStore } from '@/stores/agentDecisionStore';

interface ChatPanelProps {
  initialContext: string | null;
  /** 对话锚点书。空主题工作台下缺席（此时 researchScope 必须在，会话锚项目） */
  book?: Book;
  currentChapter: string;
  /**
   * 画布范围（BEV-190）：画布主壳/嵌入阅读面板传 project 镜头——载入与提炼落库都锚项目，
   * 不再把全局画布劫持回 book 镜头。缺省 = book 镜头（现有 ReaderPage 行为不变）。
   */
  canvasScope?: CanvasScope;
  /** 研究范围（多书主题情境）：喂给对话 Agent 做情境感知；缺省 = 单书旧行为 */
  researchScope?: ResearchScope;
  /** BEV-155：点击回答里的原文引用角标 / 来源列表项 → 跳转并高亮对应原文片段 */
  onJumpToCitation?: (citation: Citation) => void;
  /** 空主题空状态里的「去导入内容」入口；缺省则不渲染该按钮 */
  onImport?: () => void;
}

export function ChatPanel({ initialContext, book, currentChapter, canvasScope, researchScope, onJumpToCitation, onImport }: ChatPanelProps) {
  const {
    messages, hasMessages, awaitingFirstToken, summaryBoundaryId, resumedIds, isLoading, isSearching, progressLines, researchTimelines,
    anchorByMessageRef, followAnchor, setFollowAnchor,
    contextText, handleRemoveContext, handleSend, stopGenerating, regenerateLast,
    scrollRef, showJumpToBottom, showTopFade, handleScroll, jumpToBottom,
    landingMessageId, extractUndo, extractedIds, extractNotice,
    requestExtract, handleUndoExtract,
    summarizing, handleSummarize, suggestSummary, setSuggestSummary,
    pendingReextract, setPendingReextract, handleConfirmReextract,
    showClearConfirm, setShowClearConfirm, handleClearConversation,
  } = useChatPanel({ initialContext, book, currentChapter, canvasScope, researchScope });

  // P1-4：滚动摘要降级信号。与 useChatStream/useChatPanel 内部的 convKey 同款口径
  // （conversationKeyFor 只看 bookId/scope，不看 title 等其余字段）——不为此新增 props 穿透。
  const convKey = conversationKeyFor({ bookId: book?.id ?? '', scope: researchScope });
  const summaryHealth = useSummaryHealth(convKey);

  // 「重新回答」只对「列表末尾恰好是 AI 回答」的那条开放（与 regenerateLast 的守卫同口径——
  // 软停止移除空占位后末尾是用户提问，此时不亮重答入口）；流式中它就是正在生成的那条（动作条随之隐藏）
  const lastMsg = messages[messages.length - 1];
  const lastAssistantId = lastMsg?.role === 'assistant' ? lastMsg.id : null;

  // BEV-361 §6：有未解决的决策卡时，输入框内容默认作为对这张卡片的补充回答，
  // 而不是新提一个问题——否则用户「就是第二本」会被当成新问题，原任务永远解不开。
  const decision = useAgentDecisionStore();
  const handleSubmit = (text: string) => {
    if (decision.pending) decision.answerWithText(text);
    else handleSend(text);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* 标题栏（BEV-226：与左栏阅读头等高同级——h-11 + sparkle 身份 + 同口径图标按钮）。
          重设计：命名与顶栏开关统一为「研究助手」；底部发丝线立面板容器感；px-4 与消息/输入区同一纵向网格 */}
      <div className="h-11 flex items-center justify-between px-4 shrink-0 gap-2 select-none border-b border-border/40">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="h-[15px] w-[15px] shrink-0 text-[var(--canvas-accent)]" />
          <span className="text-sm font-semibold text-foreground/80 truncate">研究助手</span>
          {summaryHealth.degraded && (
            <span
              title={`长对话摘要连续 ${summaryHealth.consecutiveFailures} 次生成失败，早期对话内容暂不注入。最后错误：${summaryHealth.lastError ?? '详见控制台/trace'}`}
              className="inline-flex items-center gap-1 shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-600 dark:text-amber-400 select-none"
            >
              <TriangleAlert className="h-3 w-3" />
              记忆降级
            </span>
          )}
        </div>
        {hasMessages && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleSummarize}
              disabled={summarizing}
              title="总结讨论为结论卡（自上次总结以来）"
              className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                         hover:text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/10 transition-colors disabled:opacity-50"
            >
              {summarizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setShowClearConfirm(true)}
              title="删除本次对话"
              className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                         hover:text-destructive hover:bg-destructive/10 transition-colors"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
      <div className="relative flex-1 min-h-0 flex flex-col">
      <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto min-h-0 px-4 py-3">
        {!hasMessages && !isLoading ? (
          <ChatEmptyState scope={researchScope} onAsk={handleSend} onImport={onImport} />
        ) : (
          <div className="flex flex-col gap-3">
            {messages.map(msg => (
              <Fragment key={msg.id}>
                {/* 断点恢复续跑标记（P1-5）：只在「突然出现」那一刻有解释价值，仅本会话期存在 */}
                {resumedIds.has(msg.id) && (
                  <span className="text-[11px] text-muted-foreground/60 select-none">
                    上次中断，已自动续跑完成
                  </span>
                )}
                {!(msg.role === 'assistant' && !msg.content) && (
                  <MessageBubble
                    message={msg}
                    anchor={anchorByMessageRef.current.get(msg.id)}
                    onExtract={requestExtract}
                    landing={landingMessageId === msg.id}
                    busy={!!landingMessageId}
                    justExtracted={extractedIds.has(msg.id)}
                    canUndo={extractUndo?.messageId === msg.id}
                    onUndo={handleUndoExtract}
                    notice={extractNotice?.messageId === msg.id ? extractNotice.text : null}
                    onJumpToCitation={onJumpToCitation}
                    isLast={msg.id === lastAssistantId}
                    streaming={isLoading && msg.id === lastAssistantId}
                    onRegenerate={regenerateLast}
                    researchEvents={researchTimelines[msg.id]}
                  />
                )}
                {/* 总结边界：分隔线渲在最后一条已提炼来源的 AI 消息之后——
                    魔棒「总结自上次以来」圈定的正是线以下的讨论，按之前范围可预期 */}
                {msg.id === summaryBoundaryId && (
                  <div className="flex items-center gap-2 select-none">
                    <span className="h-px flex-1 bg-border/60" />
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground/60">
                      <Sparkles className="h-3 w-3 text-[var(--canvas-accent)]/50" />
                      上次已提炼到画布
                    </span>
                    <span className="h-px flex-1 bg-border/60" />
                  </div>
                )}
              </Fragment>
            ))}
            {/* 生成指示器：isLoading 全程可见（查阅→思考→作答递进）+ 可中断 */}
            {isLoading && (
              <GeneratingIndicator
                label={isSearching ? '查阅书籍中' : awaitingFirstToken ? '思考中' : '正在作答'}
                onStop={stopGenerating}
              />
            )}
            {/* BEV-P0-1：研究进展时间线——只显示最近 4 行，新行追加时旧行自然滚出；
                回答上屏（isLoading 结束）后整体消失，不残留 */}
            {isLoading && progressLines.length > 0 && (
              <div className="self-start flex flex-col gap-0.5 pl-1 text-[11px] leading-relaxed text-muted-foreground/50">
                {progressLines.slice(-4).map((line, i) => (
                  <span key={i}>{line}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

        {/* 方案C（BEV-226）：顶部柔化渐隐——背景色→透明的薄遮罩覆在滚动内容之上，
            内容滑入标题区时被柔柔「吃掉」边缘，不再与标题硬顶；顶端无遮罩、滚动时淡入。 */}
        <div
          aria-hidden
          style={{ background: 'linear-gradient(to bottom, var(--background), transparent)' }}
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 h-8 z-[1] transition-opacity duration-200',
            showTopFade ? 'opacity-100' : 'opacity-0',
          )}
        />

        {/* BEV-143：暂停跟随时浮出「回到最新」，点击跳回底部并恢复跟随 */}
        {showJumpToBottom && (
          <button
            type="button"
            onClick={jumpToBottom}
            className="absolute left-1/2 -translate-x-1/2 bottom-3 inline-flex items-center gap-1
                       rounded-full border border-border bg-background/95 backdrop-blur
                       px-3 py-1.5 text-xs font-medium text-primary shadow-md
                       hover:brightness-105 transition"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            回到最新
          </button>
        )}
      </div>

      {suggestSummary && (
        <div className="chat-suggest-in mx-4 mb-2 flex items-center gap-2 rounded-lg border border-[var(--canvas-accent)]/30 bg-[var(--canvas-accent)]/[0.06] px-3 py-2">
          <Wand2 className="h-4 w-4 shrink-0 text-[var(--canvas-accent)]" />
          <span className="flex-1 text-[13px] text-foreground/80">看起来你切换了话题——把刚才的讨论提炼到画布？</span>
          <button type="button" onClick={() => { setSuggestSummary(false); void handleSummarize(); }} className="shrink-0 rounded-md bg-[var(--canvas-accent)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90">提炼</button>
          <button type="button" onClick={() => setSuggestSummary(false)} className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-foreground/5">忽略</button>
        </div>
      )}

      {/* BEV-361 §6：clarify / restricted 的内联决策卡，固定在输入框上方，不遮挡阅读内容 */}
      <DecisionCard
        pending={decision.pending}
        resolved={decision.resolved}
        resolving={decision.resolving}
        onChoose={decision.choose}
        onDismiss={decision.dismiss}
      />

      <ChatInput
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSubmit}
        placeholder={decision.pending ? '补充说明，或点击上方选项' : chatPlaceholder(researchScope)}
        anchor={followAnchor}
        onRemoveAnchor={() => setFollowAnchor(null)}
      />

      {/* BEV-141：删除本次对话二次确认（方案 B 居中版） */}
      <Dialog open={showClearConfirm} onOpenChange={setShowClearConfirm}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-xl">
          <div className="flex flex-col items-center text-center">
            {/* 图标 chip + 标题（居中） */}
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger/10">
                <Trash2 className="h-4 w-4 text-danger" />
              </span>
              <DialogTitle className="text-base font-semibold tracking-[-0.005em]">删除本次对话？</DialogTitle>
            </div>
            {/* 正文（居中） */}
            <DialogDescription className="text-[13px] leading-relaxed text-foreground/70">
              将永久删除本次对话记录，以及 Agent 为本次对话记住的内容。此操作不可恢复，已提炼到画布的内容不受影响。
            </DialogDescription>
            {/* 按钮（居中） */}
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="rounded-lg border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleClearConversation}
                className="rounded-lg border border-danger/40 px-4 py-1.5 text-[13px] font-semibold text-danger transition-colors hover:bg-danger/10"
              >
                删除
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* BEV-165 P0：重新提炼覆盖确认（仅簇内有手动改动时弹；样式同「删除本次对话」） */}
      <Dialog open={pendingReextract !== null} onOpenChange={open => { if (!open) setPendingReextract(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-xl">
          <div className="flex flex-col items-center text-center">
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger/10">
                <AlertTriangle className="h-4 w-4 text-danger" />
              </span>
              <DialogTitle className="text-base font-semibold tracking-[-0.005em]">重新提炼会覆盖你的手动改动？</DialogTitle>
            </div>
            <DialogDescription className="text-[13px] leading-relaxed text-foreground/70">
              该图块里有你手动添加 / 修改的内容，重新提炼应用后会被替换，此操作不可恢复。
            </DialogDescription>
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setPendingReextract(null)}
                className="rounded-lg border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmReextract}
                className="rounded-lg border border-danger/40 px-4 py-1.5 text-[13px] font-semibold text-danger transition-colors hover:bg-danger/10"
              >
                继续重新提炼
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
