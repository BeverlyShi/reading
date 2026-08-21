/**
 * useBookScope — 阅读 / 聚焦状态与动作（拆耦合）
 *
 * 原 CanvasWorkspacePage 中的读/聚焦 state（openBookId / readerOpen / focusBookId / pendingSeekMs）
 * 及其对应动作（onReadBook / handleCloseReader 拆分后）。
 *
 * 画布导航改版·步骤 5：解耦「打开阅读」与「画布聚焦」两个本应独立的意图。
 * - openReader(id, seekMs?) = 只改阅读状态（openBookId + readerOpen）
 * - closeReader() = 关阅读面板（readerOpen = false，不清聚焦）
 *
 * 聚焦（focusBookId）现在只有「进入时按入口书自动定」这一条来路——顶栏下线后
 * 手动切换聚焦的入口一并撤了，状态本身仍供画布淡化与 Agent 情境使用。
 */

import { useState, useCallback } from 'react';

export interface UseBookScopeState {
  openBookId: string | null;
  readerOpen: boolean;
  focusBookId: string | null;
  pendingSeekMs: number | null;
}

export interface UseBookScopeActions {
  /** 打开书的阅读面板（可选跳转位置）。仅改阅读状态，不聚焦。 */
  openReader: (id: string, seekMs?: number) => void;
  /** 关阅读面板（不清聚焦，保留画布聚焦态） */
  closeReader: () => void;
}

export function useBookScope(initialBookId?: string): UseBookScopeState & UseBookScopeActions {
  // 打开的书 id（null = 纯画布）。单书入口进入即打开（阶段二）
  const [openBookId, setOpenBookId] = useState<string | null>(initialBookId ?? null);
  // 聚焦某书 = 收起其他来源。null = 看全部。
  // 初值：内容库点单本书 / 单书镜头 → 进来即聚焦这本。挂载后不再变（手动切换入口已随顶栏下线）
  const [focusBookId] = useState<string | null>(initialBookId ?? null);
  // 阅读面板「是否可见」与「读哪本」解耦——关掉只隐藏面板、不清空目标书
  const [readerOpen, setReaderOpen] = useState<boolean>(!!initialBookId);
  // 节点「看原文」打开转写阅读器时要跳到的时刻（毫秒）
  const [pendingSeekMs, setPendingSeekMs] = useState<number | null>(null);

  const openReader = useCallback((id: string, seekMs?: number) => {
    setOpenBookId(id);
    setReaderOpen(true);
    if (seekMs !== undefined) {
      setPendingSeekMs(seekMs);
    } else {
      setPendingSeekMs(null);
    }
  }, []);

  const closeReader = useCallback(() => {
    setReaderOpen(false);
  }, []);

  return {
    openBookId,
    readerOpen,
    focusBookId,
    pendingSeekMs,
    openReader,
    closeReader,
  };
}
