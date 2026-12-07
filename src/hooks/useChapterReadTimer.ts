/**
 * useChapterReadTimer.ts
 * 已读章节计时 hook
 *
 * 规则：
 * - 用户在某章任意位置停留超过 30 秒有效时间 → 记录为已读
 * - 有效时间：排除应用后台时间 + 5分钟无翻页空闲时间
 * - activeHref 变化时：将上一章已累积秒数写 DB，重置计时器
 * - 组件卸载时：fire-and-forget 写当前秒数
 */

import { useEffect, useRef, useCallback } from 'react';
import { normalizeHref } from '../utils/hrefUtils';
import { getApi } from '../services/api';
import { isDesktop } from '../services/env';
import { bumpTodaySeconds, flushNow } from '../services/readingStatsService';

interface ChapterReadStatus {
  bookId: string;
  chapterHref: string;
  readSeconds: number;
  isRead: boolean;
  lastActiveAt: number;
}

/** 一章的阅读计时经服务落库（任务 B3，progress.saveChapterRead） */
async function upsertChapterReadStatus(status: ChapterReadStatus): Promise<void> {
  if (!isDesktop()) return;
  await getApi().call('progress.saveChapterRead', status);
}

const READ_THRESHOLD_SECONDS = 30;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;  // 5分钟无翻页视为空闲
const TICK_INTERVAL_MS = 1000;          // 每秒计一次

interface TimerState {
  chapterHref: string;
  accumulatedSeconds: number;
  isRunning: boolean;
  lastActiveAt: number;
}

export function useChapterReadTimer(
  activeHref: string | null,
  bookId: string | null,
  /** 当一章被标记为已读时回调（用于更新 MindmapStore）*/
  onChapterRead?: (chapterHref: string) => void,
) {
  const stateRef = useRef<TimerState>({
    chapterHref: '',
    accumulatedSeconds: 0,
    isRunning: false,
    lastActiveAt: Date.now(),
  });

  const tickerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isHiddenRef = useRef(false);

  // ── 停止计时器 ────────────────────────────────────────────────────────────

  const stopTicker = useCallback(() => {
    if (tickerRef.current !== null) {
      clearInterval(tickerRef.current);
      tickerRef.current = null;
    }
    stateRef.current.isRunning = false;
  }, []);

  // ── 写入当前章节的已读秒数到 DB ──────────────────────────────────────────

  const persistCurrentChapter = useCallback(
    (state: TimerState, markRead?: boolean) => {
      if (!bookId || !state.chapterHref) return;
      const isRead = markRead || state.accumulatedSeconds >= READ_THRESHOLD_SECONDS;
      // fire-and-forget：卸载时不能 await
      upsertChapterReadStatus({
        bookId,
        chapterHref: state.chapterHref,
        readSeconds: state.accumulatedSeconds,
        isRead,
        lastActiveAt: Date.now(),
      }).catch(() => {});
    },
    [bookId],
  );

  // ── 启动计时器 ────────────────────────────────────────────────────────────

  const startTicker = useCallback(
    (chapterHref: string) => {
      stopTicker();

      stateRef.current = {
        chapterHref,
        accumulatedSeconds: 0,
        isRunning: true,
        lastActiveAt: Date.now(),
      };

      // 用 ref 防止因 timer 调度抖动跳过恰好第 30 次 tick
      let markedRead = false;

      tickerRef.current = setInterval(() => {
        const state = stateRef.current;
        if (!state.isRunning || isHiddenRef.current) return;

        const now = Date.now();

        // 5分钟无翻页：暂停计时
        if (now - state.lastActiveAt > IDLE_TIMEOUT_MS) {
          state.isRunning = false;
          return;
        }

        state.accumulatedSeconds += 1;
        // 同一「有效活跃秒」也累加到每日阅读时长统计（挂机/后台天然不计入）
        bumpTodaySeconds(1);

        // 使用 >= 而非 ===，防止 timer 调度抖动跳过第 30 次 tick 导致永不触发
        if (!markedRead && state.accumulatedSeconds >= READ_THRESHOLD_SECONDS) {
          markedRead = true;
          persistCurrentChapter(state, true);
          if (chapterHref) onChapterRead?.(chapterHref);
        }
      }, TICK_INTERVAL_MS);
    },
    [stopTicker, persistCurrentChapter, onChapterRead],
  );

  // ── 监听 activeHref 变化（章节切换）─────────────────────────────────────

  const prevHrefRef = useRef<string | null>(null);

  useEffect(() => {
    const normalized = activeHref ? normalizeHref(activeHref) : null;

    if (normalized && normalized !== prevHrefRef.current) {
      // 保存上一章的进度
      if (prevHrefRef.current && stateRef.current.accumulatedSeconds > 0) {
        persistCurrentChapter(stateRef.current);
      }

      prevHrefRef.current = normalized;

      if (bookId) {
        // 进入章节立即标记已读（防剧透联动，不再等待 30 秒）
        upsertChapterReadStatus({
          bookId,
          chapterHref: normalized,
          readSeconds: 0,
          isRead: true,
          lastActiveAt: Date.now(),
        }).catch(() => {});
        onChapterRead?.(normalized);

        startTicker(normalized);
      }
    }
  }, [activeHref, bookId, startTicker, persistCurrentChapter, onChapterRead]);

  // ── 监听翻页（cfi 变化），重置空闲计时 ────────────────────────────────────
  // 这个函数供 ReaderPage 在每次 location 变化时调用
  const onLocationChange = useCallback(() => {
    stateRef.current.lastActiveAt = Date.now();
    // 若因空闲而暂停，重新激活
    if (!stateRef.current.isRunning && !isHiddenRef.current && stateRef.current.chapterHref) {
      stateRef.current.isRunning = true;
    }
  }, []);

  // ── visibilitychange：切到后台暂停 ─────────────────────────────────────

  useEffect(() => {
    const handleVisibilityChange = () => {
      isHiddenRef.current = document.hidden;
      if (document.hidden) {
        // 切后台：把已攒的每日阅读秒数落库
        void flushNow();
      } else {
        // 回到前台：重置空闲计时起点，避免把后台时间算为空闲
        stateRef.current.lastActiveAt = Date.now();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // ── 组件卸载：写入当前进度 ──────────────────────────────────────────────

  useEffect(() => {
    return () => {
      stopTicker();
      persistCurrentChapter(stateRef.current);
      // 离开阅读器：把已攒的每日阅读秒数落库
      void flushNow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { onLocationChange };
}
