import { useCallback, useEffect, useRef, useState } from 'react';
import { useCanvasStore } from '@/stores/canvasStore';

/**
 * 滚动域（从 ChatPanel 外提，行为零改动）：贴底跟随 / 回到最新 / 顶部渐隐 / 滚动定位到消息。
 * 两个动 scrollRef 的 effect（自动贴底、滚动定位）保持原相对顺序。
 */
export function useChatScroll(deps: {
  messages: unknown[];
  isLoading: boolean;
  isSearching: boolean;
  landingMessageId: string | null;
}) {
  const { messages, isLoading, isSearching, landingMessageId } = deps;
  const scrollRef = useRef<HTMLDivElement>(null);
  // BEV-143：智能贴底 —— 用户向上滚则暂停自动跟随，滚回底部再恢复
  const stickToBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  // 方案C（BEV-226）：内容滚到标题栏下方时，顶部浮出一层背景色渐隐，把滑入的文字边缘柔柔「吃掉」
  const [showTopFade, setShowTopFade] = useState(false);

  const pendingScrollMessageId = useCanvasStore(s => s.pendingScrollMessageId);
  const consumeScrollToMessage = useCanvasStore(s => s.consumeScrollToMessage);

  // BEV-143：仅在「贴底跟随」时才自动滚动到底部；用户向上滚后不再被拽回
  useEffect(() => {
    if (stickToBottomRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading, isSearching, landingMessageId]);

  // 监听滚动：判断是否贴底，决定是否暂停跟随 + 是否显示「回到最新」
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickToBottomRef.current = atBottom;
    setShowJumpToBottom(!atBottom);
    // 方案C：顶端（scrollTop≈0）保持干净无遮罩；一旦内容上滚到标题下方才渐隐
    setShowTopFade(el.scrollTop > 6);
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
  }, []);

  // 发送新消息时调用：强制贴底跟随
  const stickToBottomNow = useCallback(() => {
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
  }, []);

  // S3（BEV-130）：响应画布富节点「来自对话」→ 滚动定位到对应消息并短暂高亮（决策 E）
  useEffect(() => {
    if (!pendingScrollMessageId) return;
    const root = scrollRef.current;
    const el = root?.querySelector<HTMLElement>(`[data-message-id="${pendingScrollMessageId}"]`);
    consumeScrollToMessage(); // 无论是否命中都消费，避免信号滞留
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const HL = ['bg-primary/10', 'rounded-lg', 'transition-colors'];
    el.classList.add(...HL);
    const t = setTimeout(() => el.classList.remove(...HL), 1500);
    return () => clearTimeout(t);
  }, [pendingScrollMessageId, consumeScrollToMessage]);

  return { scrollRef, showJumpToBottom, showTopFade, handleScroll, jumpToBottom, stickToBottomNow };
}
