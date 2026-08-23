import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 滚动域（从 ChatPanel 外提，行为零改动）：贴底跟随 / 回到最新 / 顶部渐隐。
 */
export function useChatScroll(deps: {
  messages: unknown[];
  isLoading: boolean;
  isSearching: boolean;
}) {
  const { messages, isLoading, isSearching } = deps;
  const scrollRef = useRef<HTMLDivElement>(null);
  // BEV-143：智能贴底 —— 用户向上滚则暂停自动跟随，滚回底部再恢复
  const stickToBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  // 方案C（BEV-226）：内容滚到标题栏下方时，顶部浮出一层背景色渐隐，把滑入的文字边缘柔柔「吃掉」
  const [showTopFade, setShowTopFade] = useState(false);

  // BEV-143：仅在「贴底跟随」时才自动滚动到底部；用户向上滚后不再被拽回
  useEffect(() => {
    if (stickToBottomRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading, isSearching]);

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

  return { scrollRef, showJumpToBottom, showTopFade, handleScroll, jumpToBottom, stickToBottomNow };
}
