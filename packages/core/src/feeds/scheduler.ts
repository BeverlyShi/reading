/**
 * feed/scheduler.ts — 前台轮询调度（技术方案 §5.1 / §5.4）。
 *
 * 2026-12（架构 v2 任务 B2）起跑在知识库服务里：界面关着、窗口在后台，到期的源照样拉。
 * 每 tick 做两件事——把到期的源最多 4 个并发拉一遍，顺带跑一次 14 天归档 sweep。
 * 并发上限不是性能考量，是别在用户点开收件箱的瞬间同时打 30 个站。
 */
import type { Feed } from './types.js';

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

/** 最多 limit 个一起跑（同 p-limit，core 不为它多一个依赖） */
async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export function createFeedScheduler(options: FeedSchedulerOptions): FeedScheduler {
  const { repo, fetchFeed } = options;
  const now = options.now ?? Date.now;
  const concurrency = options.concurrency ?? 4;
  const tickMs = options.tickMs ?? 60000;

  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;

  async function round(): Promise<void> {
    const due = await repo.listDueFeeds(now());
    // 单源失败已由 fetchFeed 自己记进 last_error，这里兜一层只为不让一个源掀翻整轮。
    await runLimited(due, concurrency, feed => fetchFeed(feed).then(() => undefined, () => undefined));
    await repo.archiveOlderThan(now() - ARCHIVE_AFTER_MS);
  }

  /** 上一轮还没跑完就别叠一轮（慢源 15s 超时叠上 60s 的 tick 会越排越多），等的人拿到的是正在跑的那一轮 */
  function runOnce(): Promise<void> {
    running ??= round().finally(() => { running = null; });
    return running;
  }

  /** 定时器里跑：库关了、读不动都只是这一轮作罢，别成了进程级的未处理拒绝 */
  const tick = () => { runOnce().catch(() => undefined); };

  return {
    runOnce,
    start() {
      if (timer) return;
      // 启动立即跑一轮：用户打开应用想看到的是「现在有什么」，不是「等一分钟再说」。
      tick();
      timer = setInterval(tick, tickMs);
      // 服务进程里不为它多撑一口气：别的都关了就该退出
      (timer as { unref?: () => void }).unref?.();
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
