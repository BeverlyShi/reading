import { Fragment, useCallback, useEffect, useMemo } from 'react';
import { Sparkles, ChevronDown, Trash2, AlertTriangle, TriangleAlert, Wand2, Loader2, Plus, Square, X, BookOpen, Pin, PinOff, PictureInPicture2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { ChatInput } from './ChatInput';
import { MessageBubble } from './components/MessageBubble';
import { ChatEmptyState } from './components/ChatEmptyState';
import { SessionSwitcher } from './SessionSwitcher';
import { chatPlaceholder, environmentChip, envDividerBefore, panelSubtitle } from './chatUtils';
import { useChatPanel } from './useChatPanel';
import { useSummaryHealth } from './hooks/useSummaryHealth';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useAgentSessionUiStore } from '@/stores/agentSessionUiStore';

/** 环境界碑（B 块）：视觉沿用「上次已提炼到画布」那条分隔线，只换图标与文案 */
function EnvDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 select-none">
      <span className="h-px flex-1 bg-border/60" />
      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground/60">
        <BookOpen className="h-3 w-3 text-[var(--canvas-accent)]/50" />
        {label}
      </span>
      <span className="h-px flex-1 bg-border/60" />
    </div>
  );
}

interface ChatPanelProps {
  /** 标题栏兼作浮层拖动把手（由 GlobalAgentDock 传入；窄屏不给） */
  onHeaderMouseDown?: (e: React.MouseEvent) => void;
  /** 从侧栏还原成悬浮浮窗；只有停靠态才有值，有值才渲染那颗按钮 */
  onUndock?: () => void;
}

/**
 * ChatPanel — 助手面板内容（全局浮层的内芯，常驻挂载）。
 *
 * 环境不再由调用方穿透 props，一律从 agentShellStore 取：面板只有一处挂载点
 * （GlobalAgentDock），当前在哪本书/哪个主题由页面自己 publishEnv 发布。
 */
export function ChatPanel({ onHeaderMouseDown, onUndock }: ChatPanelProps = {}) {
  // 当前环境：书架页三者皆空（无锚点书、无研究范围、无画布镜头）
  const env = useAgentShellStore(s => s.env);
  const book = env?.book;
  const currentChapter = env?.currentChapter ?? '';
  const canvasScope = env?.canvasScope;
  const researchScope = env?.researchScope;
  const onImport = env?.onImport;
  // 引用跳转由当前页面注册（阅读页跳原文 / 工作台召回阅读面板）；无人注册则引用不可跳
  const onJumpToCitation = useAgentShellStore(s => s.citationJump) ?? undefined;
  const closePanel = useAgentShellStore(s => s.closePanel);
  const pinned = useAgentShellStore(s => s.pinned);
  const togglePin = useAgentShellStore(s => s.togglePin);

  // 「启发」划线送来的上下文：取值喂给本轮输入框后立刻消费掉——同一段划线再来一次时
  // 值经历 text → null → text，useChatStream 的同步 effect 才会重新触发。
  const pendingContext = useAgentShellStore(s => s.pendingContext);
  const consumePendingContext = useAgentShellStore(s => s.consumePendingContext);
  useEffect(() => {
    if (pendingContext !== null) consumePendingContext();
  }, [pendingContext, consumePendingContext]);

  const {
    messages, hasMessages, phase, researchToolCount, researchMode, summaryBoundaryId, resumedIds, envNotice, isLoading, researchTimelines,
    anchorByMessageRef, followAnchor, setFollowAnchor,
    contextText, handleRemoveContext, handleSend, stopGenerating, regenerateLast,
    scrollRef, showJumpToBottom, showTopFade, handleScroll, jumpToBottom,
    hasEarlier, loadingEarlier, loadEarlier,
    landingMessageId, extractUndo, extractedIds, extractNotice, canExtract,
    requestExtract, handleUndoExtract,
    summarizing, handleSummarize, suggestSummary, setSuggestSummary,
    pendingReextract, setPendingReextract, handleConfirmReextract,
    convKey, runningElsewhere, showRunningPlaceholder, startTempSession, handleDeleteSession,
    showDeleteConfirm, setShowDeleteConfirm,
  } = useChatPanel({ initialContext: pendingContext, book, currentChapter, canvasScope, researchScope });

  // P1-4：滚动摘要降级信号。convKey 由 useChatPanel 给出（即当前选中的 Session id），
  // 不在这里再订阅一次。
  const summaryHealth = useSummaryHealth(convKey);

  // 草稿按会话保留（§3.3）：写只走 getState，读只在换会话时取一次——
  // 逐键回写若走订阅，整块消息列表会跟着每次敲键重渲染。
  const isTempSession = useAgentSessionUiStore(s => s.tempSessionId === convKey);
  const draft = useMemo(() => useAgentSessionUiStore.getState().drafts[convKey] ?? '', [convKey]);
  const handleDraftChange = useCallback(
    (text: string) => useAgentSessionUiStore.getState().setDraft(convKey, text),
    [convKey],
  );

  // 「重新回答」只对「列表末尾恰好是 AI 回答」的那条开放（与 regenerateLast 的守卫同口径——
  // 软停止移除空占位后末尾是用户提问，此时不亮重答入口）；流式中它就是正在生成的那条（动作条随之隐藏）
  const lastMsg = messages[messages.length - 1];
  const lastAssistantId = lastMsg?.role === 'assistant' ? lastMsg.id : null;

  return (
    // relative：会话历史 popover 以面板为定位基准（面板 overflow-hidden，浮层不能溢出去）
    <div className="relative flex flex-col flex-1 min-h-0">
      {/* 标题栏（BEV-226：与左栏阅读头等高同级——h-11 + sparkle 身份 + 同口径图标按钮）。
          重设计：命名与顶栏开关统一为「研究助手」；底部发丝线立面板容器感；px-4 与消息/输入区同一纵向网格 */}
      <div
        onMouseDown={e => {
          // 右侧按钮区不当把手：点魔棒/删除/固定/关闭不该顺手挪走面板
          if ((e.target as HTMLElement).closest?.('button')) return;
          // 会话历史 popover 在 DOM 上挂在标题栏里：在它上面按下是选会话/搜索，不是拖面板
          if ((e.target as HTMLElement).closest?.('[data-session-popover]')) return;
          onHeaderMouseDown?.(e);
        }}
        className={cn(
          'h-11 flex items-center justify-between px-4 shrink-0 gap-2 select-none border-b border-border/40',
          onHeaderMouseDown && 'cursor-grab',
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="h-[15px] w-[15px] shrink-0 text-[var(--canvas-accent)]" />
          {/* 标题即会话切换入口（多 Session）：助手身份交给上面那颗 sparkle，标题让位给当前会话名 */}
          <SessionSwitcher
            activeId={convKey}
            onNewSession={startTempSession}
            onDeleteSession={handleDeleteSession}
          />
          {/* 状态机副标题：闲置「连续对话/随时开始」→ 研究中（带脉冲点 + 检索次数）→ 研究完成 */}
          <span className="inline-flex items-center gap-1 shrink-0 text-[11px] text-muted-foreground/70">
            <span aria-hidden>·</span>
            {phase === 'running' && (
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[var(--canvas-accent)] animate-pulse" />
            )}
            {panelSubtitle(phase, hasMessages, researchToolCount, researchMode)}
          </span>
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
        <div className="flex items-center gap-1 shrink-0">
          {/* 新对话：只起一个临时会话，首条消息发出去才写进历史 */}
          <button
            type="button"
            onClick={startTempSession}
            title="新对话"
            className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                       hover:text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/10 transition-colors"
          >
            <Plus className="h-4 w-4" />
          </button>
          {hasMessages && (
            <>
              {/* 提炼类动作只在有研究主题时给：书架页与纯散书没有可写入的大纲（大纲 2.0） */}
              {canExtract && (
                <button
                  type="button"
                  onClick={() => void handleSummarize()}
                  disabled={summarizing}
                  title="总结我们刚才的讨论，把新的判断提炼到画布"
                  className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                             hover:text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/10 transition-colors disabled:opacity-50"
                >
                  {summarizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                title="删除当前会话"
                className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                           hover:text-destructive hover:bg-destructive/10 transition-colors"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
          {/* 还原悬浮球：仅停靠态给（浮窗态本来就是浮着的），点了正文的让位随之撤销 */}
          {onUndock && (
            <button
              type="button"
              onClick={onUndock}
              title="还原为悬浮浮窗"
              className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                         hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
            >
              <PictureInPicture2 className="h-4 w-4" />
            </button>
          )}
          {/* 固定：钉住后点面板外部不再关闭（Esc 与 ✕ 不受影响）。恒常可见——空对话时也要能先钉住再问 */}
          <button
            type="button"
            onClick={togglePin}
            title={pinned ? '取消固定' : '固定面板（点击外部不关闭）'}
            aria-pressed={pinned}
            className={cn(
              'inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md transition-colors',
              pinned
                ? 'text-[var(--canvas-accent)] bg-[var(--canvas-accent)]/10'
                : 'text-muted-foreground/70 hover:text-foreground hover:bg-foreground/[0.06]',
            )}
          >
            {pinned ? <Pin className="h-4 w-4" /> : <PinOff className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={closePanel}
            title="关闭（对话保留）"
            className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                       hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="relative flex-1 min-h-0 flex flex-col">
      <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto min-h-0 px-4 py-3">
        {!hasMessages && !isLoading ? (
          <ChatEmptyState scope={researchScope} kind={env?.kind} hasBook={!!book} onImport={onImport} />
        ) : (
          <div className="flex flex-col gap-3">
            {/* 全局时间线（B 块）：首屏只取最近一窗，更早的按需往前翻 */}
            {hasEarlier && (
              <button
                type="button"
                onClick={() => void loadEarlier()}
                disabled={loadingEarlier}
                className="self-center inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px]
                           text-muted-foreground/70 transition-colors hover:text-foreground disabled:opacity-50"
              >
                {loadingEarlier && <Loader2 className="h-3 w-3 animate-spin" />}
                加载更早
              </button>
            )}
            {messages.map((msg, index) => {
              // 环境分隔线：同一条时间线上换了书/主题时，在那条提问之前立一条界碑
              const switchedTo = envDividerBefore(messages, index);
              return (
              <Fragment key={msg.id}>
                {switchedTo && <EnvDivider label={`切换到 ${switchedTo}`} />}
                {/* 断点恢复续跑标记（P1-5）：只在「突然出现」那一刻有解释价值，仅本会话期存在 */}
                {resumedIds.has(msg.id) && (
                  <span className="text-[11px] text-muted-foreground/60 select-none">
                    上次中断，已自动续跑完成
                  </span>
                )}
                {/* 只藏「历史留下的空回答」这类脏数据；在飞的那一条照常渲染——
                    它是研究过程卡的宿主，藏掉就会出现「点了发送什么都没有」的空窗 */}
                {(msg.role === 'user' || msg.content !== '' || (isLoading && msg.id === lastAssistantId)) && (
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
                    canExtract={canExtract}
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
              );
            })}
            {/* 切了主题还没提问：先预告一条同款界碑，发出下一条消息后由落库的 env 接管 */}
            {envNotice && !isLoading && <EnvDivider label={`当前浏览已切换到 ${envNotice}`} />}
            {/* 切回运行中的会话：历史重载后没有流式占位可挂，补一个安静的「还在跑」指示 */}
            {showRunningPlaceholder && (
              <span className="inline-flex items-center gap-1.5 self-start text-[11px] text-muted-foreground/70">
                <Loader2 className="h-3 w-3 animate-spin text-[var(--canvas-accent)]" />
                正在研究…
              </span>
            )}
            {/* 停止：状态文案已经由研究卡与副标题承担，这里只留一个安静的中断入口 */}
            {isLoading && (
              <button
                type="button"
                onClick={stopGenerating}
                title="停止生成（已输出的部分会保留）"
                className="self-start inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]
                           text-muted-foreground transition-colors hover:text-danger"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                停止
              </button>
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

        {/* 临时会话（还没写库）的空状态补一句：让「未保存」徽标有解释 */}
        {!hasMessages && !isLoading && isTempSession && (
          <p className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-[11px] text-muted-foreground/60">
            发送第一条消息后才会保存到历史会话
          </p>
        )}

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

      {suggestSummary && canvasScope && (
        <div className="chat-suggest-in mx-4 mb-2 flex items-center gap-2 rounded-lg border border-[var(--canvas-accent)]/30 bg-[var(--canvas-accent)]/[0.06] px-3 py-2">
          <Wand2 className="h-4 w-4 shrink-0 text-[var(--canvas-accent)]" />
          <span className="flex-1 text-[13px] text-foreground/80">看起来你切换了话题——把刚才的讨论提炼到画布？</span>
          <button type="button" onClick={() => { setSuggestSummary(false); void handleSummarize(); }} className="shrink-0 rounded-md bg-[var(--canvas-accent)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90">提炼</button>
          <button type="button" onClick={() => setSuggestSummary(false)} className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-foreground/5">忽略</button>
        </div>
      )}

      {/* key=convKey：换会话就换一份草稿（内部 value 由 initialValue 重新起头）。
          另一个会话在跑时禁发——现有架构只有一个 controller，不并发两轮（§3.4-6）。 */}
      <ChatInput
        key={convKey}
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSend}
        placeholder={runningElsewhere ? '另一个会话的回答正在进行中...' : chatPlaceholder(researchScope)}
        disabled={runningElsewhere}
        focusOnMount={isTempSession}
        initialValue={draft}
        onValueChange={handleDraftChange}
        anchor={followAnchor}
        onRemoveAnchor={() => setFollowAnchor(null)}
        env={environmentChip(researchScope, book)}
      />

      {/* BEV-141：删除当前会话二次确认（方案 B 居中版）——多 Session 后只删这一个会话 */}
      <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-xl">
          <div className="flex flex-col items-center text-center">
            {/* 图标 chip + 标题（居中） */}
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger/10">
                <Trash2 className="h-4 w-4 text-danger" />
              </span>
              <DialogTitle className="text-base font-semibold tracking-[-0.005em]">删除当前会话？</DialogTitle>
            </div>
            {/* 正文（居中）：删的是这一个会话的整条时间线（跨全部主题），别的会话不受影响 */}
            <DialogDescription className="text-[13px] leading-relaxed text-foreground/70">
              删除这个会话的全部对话记录（不可恢复），以及 Agent 在它里面记住的内容。其他会话与已提炼到画布的内容不受影响。
            </DialogDescription>
            {/* 按钮（居中） */}
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="rounded-lg border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteSession(convKey)}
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
