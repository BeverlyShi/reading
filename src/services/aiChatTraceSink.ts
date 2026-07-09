/**
 * aiChatTraceSink.ts — 对话 Agent 开发态 trace 的 NDJSON 文件落盘 sink（BEV-315）
 *
 * 设计约束：
 *  - 只在 dev + Tauri 环境下激活；pnpm dev（纯浏览器）下 no-op；生产构建 tree-shake。
 *  - sink 是旁路，不阻塞主循环；文件写入 fire-and-forget。
 *  - 落点：$APPDATA/dev-logs/chat-trace/，一个会话一个文件（会话启动时戳时间）。
 *  - 格式：NDJSON（每行一个 JSON 记录），记录包含 ts、turn、phase、kind 及各打点类型特定字段。
 *  - 队列串行化 append，保证行记录完整性（无交错/半行）。
 *  - 动态 import @tauri-apps/plugin-fs，避免在纯浏览器环境下被迫 polyfill。
 */

import type { SemanticSearchHit } from './semanticSearchService';
import { isTauri } from './env';

// ── 全局状态 ──

/** 当前会话的日志文件绝对路径（懒初始化） */
let currentSessionFile: string | null = null;

/** turn 计数（从 0 开始，每次提问 +1）*/
let turnCounter = 0;

/** append 队列：Promise 链保证串行写入 */
let appendQueue: Promise<void> = Promise.resolve();

// ── Window 全局挂载 ──

declare global {
  interface Window {
    /** 开关文件落盘（独立于 console，默认开）；可在控制台敲 `window.__chatTraceSink = false` 禁用 */
    __chatTraceSink?: boolean;
    /** 当前文件绝对路径（只读，方便复制）*/
    __chatTraceFile?: string;
  }
}

// ── 内部工具 ──

/** 总开关：DEV && Tauri && 未被运行时关闭 */
function sinkEnabled(): boolean {
  return (
    import.meta.env.DEV &&
    isTauri() &&
    (typeof window === 'undefined' || window.__chatTraceSink !== false)
  );
}

// ── 记录类型 ──

interface TraceRecord {
  ts: string; // ISO 时间戳
  turn: number; // 提问序号（自增）
  phase: 'probe' | 'answer' | null; // 当前阶段（暂时都填 null）
  kind: 'turn_start' | 'route' | 'retrieval' | 'final' | 'exit' | 'gate'; // 打点类型
  userMsg?: string; // kind=turn_start
  query?: string; // kind=retrieval：模型检索词（不截断）
  crossBook?: boolean; // kind=retrieval/route
  targetBookId?: string; // kind=route
  hits?: Array<{ chunkId: string; score: number; bookId: string; preview: string }>; // kind=retrieval
  content?: string; // kind=final：前 500 字
  reason?: string; // kind=exit：退出原因
  // kind=gate 的字段
  gateWhere?: 'direct' | 'answer'; // 守门发生位置（直接作答/作答环）
  gateWouldIntercept?: boolean; // 若守门开启会拦此条
  gateClaimsBookBacking?: boolean; // 正文声称书背书
  gateHasCitationMarkers?: boolean; // 正文含 [段落 N] 标记
  gateSearchedThisTurn?: boolean; // 本轮发生过检索
  gateResearchRounds?: number; // 研究轮数
}

/** 初始化会话文件：仅第一次调用时生成时间戳文件名，后续复用 */
async function ensureSessionFile(): Promise<string> {
  if (currentSessionFile) return currentSessionFile;

  try {
    // 动态 import，避免在纯浏览器环境下报错
    const { mkdir, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const { appDataDir, join } = await import('@tauri-apps/api/path');

    // 生成会话文件名：ISO 时间戳去掉 : 和 .（合法化文件名）
    const now = new Date();
    const isoTime = now.toISOString(); // e.g. "2026-07-08T16:05:00.123Z"
    const filename = `chat-trace-${isoTime.replace(/[:.]/g, '-')}.ndjson`;

    // 确保目录存在
    const logDir = 'dev-logs/chat-trace';
    try {
      await mkdir(logDir, { baseDir: BaseDirectory.AppData, recursive: true });
    } catch (e) {
      // 目录可能已存在，忽略错误
      console.warn(`[chatTraceSink] mkdir 失败（可能已存在）:`, e);
    }

    // 写入用相对路径（配 baseDir: AppData）；展示用真实绝对路径（用户要能照着找到文件）
    currentSessionFile = `${logDir}/${filename}`;
    const absPath = await join(await appDataDir(), logDir, filename);

    // 打印真实绝对路径到控制台（方便用户找文件）
    console.log(`\n[chatTraceSink] 对话 trace 已启用，日志落盘至：\n  ${absPath}\n`);

    // 挂到 window，方便用户复制
    if (typeof window !== 'undefined') {
      window.__chatTraceFile = absPath;
    }

    return currentSessionFile;
  } catch (e) {
    console.error('[chatTraceSink] 初始化失败，sink 禁用:', e);
    // 失败后禁用 sink
    if (typeof window !== 'undefined') {
      window.__chatTraceSink = false;
    }
    throw e;
  }
}

/** 追加一行 JSON 到日志文件（通过队列保证串行） */
async function appendLine(record: TraceRecord): Promise<void> {
  if (!sinkEnabled()) return;

  appendQueue = appendQueue.then(async () => {
    try {
      const { writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
      const filepath = await ensureSessionFile();
      const line = JSON.stringify(record) + '\n';

      await writeTextFile(filepath, line, {
        baseDir: BaseDirectory.AppData,
        append: true,
        create: true,
      });
    } catch (e) {
      console.error('[chatTraceSink] append 失败:', e);
      // 失败后禁用 sink 以避免频繁错误
      if (typeof window !== 'undefined') {
        window.__chatTraceSink = false;
      }
    }
  });

  // 等待本行写入完成（火就走，但队列要串）
  await appendQueue;
}

/** 截取字符串前 N 字 */
function truncate(text: string | null | undefined, maxLen: number): string {
  if (!text) return '';
  const t = (text ?? '').trim();
  return t.length <= maxLen ? t : t.slice(0, maxLen) + '…';
}

// ── Sink 打点函数 ──

/**
 * 一次提问开始：turn 计数 +1
 */
export async function sinkTurnStart(userMsg: string): Promise<void> {
  if (!sinkEnabled()) return;

  turnCounter += 1;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'turn_start',
    userMsg: truncate(userMsg, 500),
  };

  await appendLine(record);
}

/**
 * 路由决策：跨书/单书 + 目标书 ID
 */
export async function sinkRoute(crossBook: boolean, targetBookId: string): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'route',
    crossBook,
    targetBookId,
  };

  await appendLine(record);
}

/**
 * 语义检索：query + hits
 */
export async function sinkRetrieval(
  query: string,
  hits: SemanticSearchHit[],
  crossBook: boolean,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'retrieval',
    query: truncate(query, 99999), // query 不截断（诊断核心）
    crossBook,
    hits: hits.map((h) => ({
      chunkId: h.chunk.id,
      score: h.score,
      bookId: h.chunk.bookId,
      preview: truncate(h.chunk.text, 300),
    })),
  };

  await appendLine(record);
}

/**
 * 最终答案
 */
export async function sinkFinal(content: string): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'final',
    content: truncate(content, 500),
  };

  await appendLine(record);
}

/**
 * 循环退出原因
 */
export async function sinkExit(reason: string): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'exit',
    reason: truncate(reason, 200),
  };

  await appendLine(record);
}

/**
 * BEV-313 D6：守门信号（放行/拦截都记）
 */
export async function sinkGate(
  where: 'direct' | 'answer',
  wouldIntercept: boolean,
  claimsBookBacking: boolean,
  hasCitationMarkers: boolean,
  searchedThisTurn: boolean,
  researchRounds: number,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'gate',
    gateWhere: where,
    gateWouldIntercept: wouldIntercept,
    gateClaimsBookBacking: claimsBookBacking,
    gateHasCitationMarkers: hasCitationMarkers,
    gateSearchedThisTurn: searchedThisTurn,
    gateResearchRounds: researchRounds,
  };

  await appendLine(record);
}

/**
 * 重置 sink 状态（用于测试或手动清理）
 */
export function resetSink(): void {
  currentSessionFile = null;
  turnCounter = 0;
  appendQueue = Promise.resolve();
}
