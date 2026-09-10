/**
 * feed/scheduler.ts — 前台轮询调度（技术方案 §5.1 / §5.4）。
 *
 * Tauri 壳没有后台常驻，本期就接受这一点：应用开着才拉，回到前台补一轮。
 * 每 tick 做两件事——把到期的源用 p-limit(4) 并发拉一遍，顺带跑一次 14 天归档 sweep。
 * 并发上限不是性能考量，是别在用户点开收件箱的瞬间同时打 30 个站。
 */
import pLimit from 'p-limit';
import type { Feed } from './types';

/** 归档线：14 天没处理就不再显示（硬规则，无开关）。 */
const ARCHIVE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

export interface SchedulerRepo {
  listDueFeeds(now: number): Promise<Feed[]>;
  archiveOlderThan(ts: number): Promise<number>;
}

export interface FeedSchedulerOptions {
  repo: SchedulerRepo;
  fetchFeed: (feed: Feed) => Promise<unknown>;
  now?: () => number;
  concurrency?: number;
  tickMs?: number;
}

export interface FeedScheduler {
  start(): void;
  stop(): void;
  runOnce(): Promise<void>;
}

/** 页面不可见就跳过这一 tick；没有 document 的环境（测试、无头）一律当可见。 */
function isVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible';
}

export function createFeedScheduler(options: FeedSchedulerOptions): FeedScheduler {
  const { repo, fetchFeed } = options;
  const now = options.now ?? Date.now;
  const concurrency = options.concurrency ?? 4;
  const tickMs = options.tickMs ?? 60000;

  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  async function runOnce(): Promise<void> {
    // 上一轮还没跑完就别叠一轮：慢源（15s 超时）叠上 60s 的 tick 会越排越多。
    if (running) return;
    running = true;
    try {
      const due = await repo.listDueFeeds(now());
      const limit = pLimit(concurrency);
      // 单源失败已由 fetchFeed 自己记进 last_error，这里兜一层只为不让一个源掀翻整轮。
      await Promise.all(due.map(feed => limit(() => fetchFeed(feed).catch(() => undefined))));
      await repo.archiveOlderThan(now() - ARCHIVE_AFTER_MS);
    } finally {
      running = false;
    }
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      // 启动立即跑一轮：用户打开应用想看到的是「现在有什么」，不是「等一分钟再说」。
      void runOnce();
      timer = setInterval(() => {
        if (!isVisible()) return;
        void runOnce();
      }, tickMs);
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
