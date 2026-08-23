/**
 * useBookScope — 阅读 / 聚焦状态与动作（拆耦合）
 *
 * 原 CanvasWorkspacePage 中的读 state（openBookId / readerOpen / pendingSeekMs）
 * 及其对应动作（onReadBook / handleCloseReader 拆分后）。
 *
 * 画布导航改版·步骤 5：解耦「打开阅读」与「画布聚焦」两个本应独立的意图。
 * - openReader(id, seekMs?) = 只改阅读状态（openBookId + readerOpen）
 * - closeReader() = 关阅读面板（readerOpen = false）
 */

import { useState, useCallback } from 'react';

export interface UseBookScopeState {
  openBookId: string | null;
  readerOpen: boolean;
  pendingSeekMs: number | null;
}

export interface UseBookScopeActions {
  /** 打开书的阅读面板（可选跳转位置）。仅改阅读状态，不聚焦。 */
  openReader: (id: string, seekMs?: number) => void;
  /** 关阅读面板（不清 openBookId，保留「读的是哪本」） */
  closeReader: () => void;
}

export function useBookScope(initialBookId?: string): UseBookScopeState & UseBookScopeActions {
  // 打开的书 id（null = 纯画布）。单书入口进入即打开（阶段二）
  const [openBookId, setOpenBookId] = useState<string | null>(initialBookId ?? null);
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
    pendingSeekMs,
    openReader,
    closeReader,
  };
}
