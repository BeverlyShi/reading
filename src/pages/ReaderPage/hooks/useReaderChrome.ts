import { useCallback, useRef, useState } from 'react';

/**
 * 阅读器「外壳交互」：沉浸模式、底部悬浮信息条显隐、左右边缘翻页按钮显隐。
 * 全部为纯 UI 显隐状态，不依赖 epubjs——须在 useEpub 之前调用，
 * 因为 handleIframeMouseMove / toggleImmersive 要作为回调传进 useEpub。
 *
 * immersiveEnabled=false（嵌入模式）时沉浸整条关掉：immersive 恒为 false，切换 / 打开都不生效。
 */
export function useReaderChrome({ immersiveEnabled = true }: { immersiveEnabled?: boolean } = {}) {
  // ── Immersive mode ───────────────────────────────────────────────────────
  const [immersiveState, setImmersiveState] = useState(false);
  const immersive = immersiveEnabled && immersiveState;
  const setImmersive = useCallback((value: boolean) => {
    if (immersiveEnabled || !value) setImmersiveState(value);
  }, [immersiveEnabled]);
  const toggleImmersive = useCallback(() => {
    if (immersiveEnabled) setImmersiveState(v => !v);
  }, [immersiveEnabled]);

  // ── Floating nav ─────────────────────────────────────────────────────────
  const [navVisible, setNavVisible] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNav = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    setNavVisible(true);
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setNavVisible(false), 1200);
  }, []);

  // ── Left / Right edge page buttons ───────────────────────────────────────
  const [leftBtnVisible,  setLeftBtnVisible]  = useState(false);
  const [rightBtnVisible, setRightBtnVisible] = useState(false);
  const leftHideRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rightHideRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showLeftBtn = useCallback(() => {
    if (leftHideRef.current) clearTimeout(leftHideRef.current);
    setLeftBtnVisible(true);
  }, []);
  const hideLeftBtn = useCallback(() => {
    if (leftHideRef.current) clearTimeout(leftHideRef.current);
    leftHideRef.current = setTimeout(() => setLeftBtnVisible(false), 800);
  }, []);

  const showRightBtn = useCallback(() => {
    if (rightHideRef.current) clearTimeout(rightHideRef.current);
    setRightBtnVisible(true);
  }, []);
  const hideRightBtn = useCallback(() => {
    if (rightHideRef.current) clearTimeout(rightHideRef.current);
    rightHideRef.current = setTimeout(() => setRightBtnVisible(false), 800);
  }, []);

  const handleIframeMouseMove = useCallback((relY: number, _relX: number) => {
    // 底部信息条：iframe relay 覆盖 sensing strip 上方至 72% 高度区间
    if (relY > 0.72) showNav(); else scheduleHide();
    // 左右翻页按钮不再依赖 iframe relay——
    // ReaderPage 在容器左右各保留 60px 纯 host DOM sensing strip，
    // onMouseEnter/onMouseLeave 直接驱动按钮显隐，100% 可靠。
  }, [showNav, scheduleHide]);

  return {
    immersive, setImmersive, toggleImmersive,
    navVisible, showNav, scheduleHide,
    leftBtnVisible, rightBtnVisible,
    showLeftBtn, hideLeftBtn, showRightBtn, hideRightBtn,
    handleIframeMouseMove,
  };
}
