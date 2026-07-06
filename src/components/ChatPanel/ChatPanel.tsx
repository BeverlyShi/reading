import { Sparkles, ChevronDown, Trash2, AlertTriangle, Wand2, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';
import { ChatInput } from './ChatInput';
import { MessageBubble } from './components/MessageBubble';
import { SearchingIndicator, LoadingBubble } from './components/AuroraPill';
import { useChatPanel } from './useChatPanel';

interface ChatPanelProps {
  initialContext: string | null;
  book: Book;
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
}

export function ChatPanel({ initialContext, book, currentChapter, canvasScope, researchScope, onJumpToCitation }: ChatPanelProps) {
  const {
    messages, hasMessages, awaitingFirstToken, isLoading, isSearching,
    anchorByMessageRef, followAnchor, setFollowAnchor,
    contextText, handleRemoveContext, handleSend,
    scrollRef, showJumpToBottom, showTopFade, handleScroll, jumpToBottom,
    landingMessageId, landingProgress, extractUndo, extractedIds, extractNotice,
    requestExtract, handleUndoExtract,
    summarizing, handleSummarize, suggestSummary, setSuggestSummary,
    pendingReextract, setPendingReextract, handleConfirmReextract,
    showClearConfirm, setShowClearConfirm, handleClearConversation,
  } = useChatPanel({ initialContext, book, currentChapter, canvasScope, researchScope });

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* 标题栏（BEV-226：与左栏阅读头等高同级——h-11 + sparkle 身份 + 同口径图标按钮）。AI 对话 + 删除本次对话（仅有对话时显示） */}
      <div className="h-11 flex items-center justify-between px-3 shrink-0 gap-2 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="h-[15px] w-[15px] shrink-0 text-[var(--canvas-accent)]" />
          <span className="text-sm font-semibold text-foreground/80 truncate">AI 对话</span>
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
      <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto min-h-0 px-5 py-3">
        {!hasMessages && !isLoading ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="w-12 h-12 rounded-xl bg-foreground/[0.06] flex items-center justify-center mb-3">
              <Sparkles className="h-5 w-5 text-muted-foreground/50" />
            </div>
            <h3 className="text-sm font-medium text-foreground/80 mb-1">向本书提问</h3>
            <p className="text-xs text-muted-foreground leading-relaxed max-w-[240px]">
              可以自由输入问题，或选中书中文字后点击灵感按钮，将选中内容作为上下文进行提问。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {messages.map(msg =>
              msg.role === 'assistant' && !msg.content
                ? null
                : <MessageBubble
                    key={msg.id}
                    message={msg}
                    anchor={anchorByMessageRef.current.get(msg.id)}
                    onExtract={requestExtract}
                    landing={landingMessageId === msg.id}
                    landingProgress={landingMessageId === msg.id ? landingProgress : null}
                    busy={!!landingMessageId}
                    justExtracted={extractedIds.has(msg.id)}
                    canUndo={extractUndo?.messageId === msg.id}
                    onUndo={handleUndoExtract}
                    notice={extractNotice?.messageId === msg.id ? extractNotice.text : null}
                    onJumpToCitation={onJumpToCitation}
                  />,
            )}
            {isSearching && <SearchingIndicator />}
            {!isSearching && awaitingFirstToken && <LoadingBubble />}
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
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-[var(--canvas-accent)]/30 bg-[var(--canvas-accent)]/[0.06] px-3 py-2">
          <Wand2 className="h-4 w-4 shrink-0 text-[var(--canvas-accent)]" />
          <span className="flex-1 text-[13px] text-foreground/80">看起来你切换了话题——把刚才的讨论提炼到画布？</span>
          <button type="button" onClick={() => { setSuggestSummary(false); void handleSummarize(); }} className="shrink-0 rounded-md bg-[var(--canvas-accent)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90">提炼</button>
          <button type="button" onClick={() => setSuggestSummary(false)} className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-foreground/5">忽略</button>
        </div>
      )}

      <ChatInput
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSend}
        placeholder="向本书提问..."
        anchor={followAnchor}
        onRemoveAnchor={() => setFollowAnchor(null)}
      />

      {/* BEV-141：删除本次对话二次确认（方案 B 居中版） */}
      <Dialog open={showClearConfirm} onOpenChange={setShowClearConfirm}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-xl">
          <div className="flex flex-col items-center text-center">
            {/* 图标 chip + 标题（居中） */}
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e5484d]/10">
                <Trash2 className="h-4 w-4 text-[#e5484d]" />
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
                className="rounded-lg bg-[#e5484d] px-4 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#d93b40]"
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
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e5484d]/10">
                <AlertTriangle className="h-4 w-4 text-[#e5484d]" />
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
                className="rounded-lg bg-[#e5484d] px-4 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#d93b40]"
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
