/**
 * errorLogSink.ts — 开发态全局报错日志落盘 (BEV-349)
 *
 * 设计约束：
 *  - 只在 dev + Tauri 环境下激活；pnpm dev（纯浏览器）下 no-op；生产构建 tree-shake。
 *  - 捕获五类错误：window.error (JS 异常)、resource error (资源加载)、unhandledrejection、console.error 拦截、React ErrorBoundary。
 *  - 落点：$APPDATA/dev-logs/error-log/，一个会话一个文件（会话启动时戳时间）。
 *  - 格式：NDJSON（每行一个 JSON 记录）。
 *  - 队列串行化 append，保证行记录完整性（无交错/半行）。
 *  - 动态 import @tauri-apps/plugin-fs，避免在纯浏览器环境下被迫 polyfill。
 *  - 防递归：sink 自身失败时的报错不许再进 console.error 拦截循环。
 */

import { isTauri } from './env';

// ── 全局状态 ──

/** 当前会话的日志文件绝对路径（懒初始化） */
let currentSessionFile: string | null = null;

/** append 队列：Promise 链保证串行写入 */
let appendQueue: Promise<void> = Promise.resolve();

/** 防递归标志：sink 内部操作中设置，避免 console.error 拦截循环 */
let isInSinkOperation = false;

/** 是否已安装全局错误处理器（幂等） */
let handlersInstalled = false;

/** 原始 console.error 函数（拦截时保存） */
let originalConsoleError: typeof console.error | null = null;

// ── Window 全局挂载 ──

declare global {
  interface Window {
    /** 开关文件落盘（独立于 console，默认开）；可在控制台敲 `window.__errorLogSink = false` 禁用 */
    __errorLogSink?: boolean;
    /** 当前文件绝对路径（只读，方便复制）*/
    __errorLogFile?: string;
  }
}

// ── 内部工具 ──

/** 总开关：DEV && Tauri && 未被运行时关闭 */
function sinkEnabled(): boolean {
  return import.meta.env.DEV && isTauri() && window.__errorLogSink !== false;
}

// ── 记录类型 ──

interface ErrorRecord {
  ts: string; // ISO 时间戳
  kind: 'error' | 'unhandledrejection' | 'console.error' | 'react-boundary' | 'resource';
  message: string;
  stack?: string | null; // 可空
  route: string; // window.location.hash || window.location.pathname
  componentStack?: string | null; // React ErrorBoundary 专用
  target?: string; // 资源加载错误的 src/href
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
    const isoTime = now.toISOString();
    const filename = `error-log-${isoTime.replace(/[:.]/g, '-')}.ndjson`;

    // 确保目录存在
    const logDir = 'dev-logs/error-log';
    try {
      await mkdir(logDir, { baseDir: BaseDirectory.AppData, recursive: true });
    } catch (e) {
      // 目录可能已存在，忽略错误
      console.warn(`[errorLogSink] mkdir failed (may already exist):`, e);
    }

    // 写入用相对路径（配 baseDir: AppData）；展示用真实绝对路径
    currentSessionFile = `${logDir}/${filename}`;
    const absPath = await join(await appDataDir(), logDir, filename);

    // 打印真实绝对路径到控制台（方便用户找文件）
    if (!isInSinkOperation && originalConsoleError) {
      originalConsoleError(`[errorLogSink] Error log enabled, writing to:\n  ${absPath}\n`);
    }

    // 挂到 window，方便用户复制
    if (typeof window !== 'undefined') {
      window.__errorLogFile = absPath;
    }

    return currentSessionFile;
  } catch (e) {
    if (!isInSinkOperation && originalConsoleError) {
      originalConsoleError('[errorLogSink] Init failed; sink disabled:', e);
    }
    // 失败后禁用 sink
    if (typeof window !== 'undefined') {
      window.__errorLogSink = false;
    }
    throw e;
  }
}

/** 追加一行 JSON 到日志文件（通过队列保证串行） */
async function appendLine(record: ErrorRecord): Promise<void> {
  if (!sinkEnabled()) return;

  appendQueue = appendQueue.then(async () => {
    try {
      isInSinkOperation = true;
      const { writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
      const filepath = await ensureSessionFile();
      if (!filepath) return;

      const line = JSON.stringify(record) + '\n';

      await writeTextFile(filepath, line, {
        baseDir: BaseDirectory.AppData,
        append: true,
        create: true,
      });
    } catch (e) {
      // 失败后禁用 sink 以避免频繁错误
      if (typeof window !== 'undefined') {
        window.__errorLogSink = false;
      }
    } finally {
      isInSinkOperation = false;
    }
  });

  // 等待本行写入完成（火就走，但队列要串）
  await appendQueue;
}

/** 序列化错误对象或任意值为字符串（容错循环引用、超长内容） */
function serializeValue(value: unknown, maxLen: number = 8192): string {
  try {
    if (value === null || value === undefined) {
      return String(value);
    }

    if (typeof value === 'string') {
      return value.length > maxLen ? value.slice(0, maxLen) + '…' : value;
    }

    if (value instanceof Error) {
      return value.message || 'Unknown Error';
    }

    if (typeof value === 'object') {
      try {
        const json = JSON.stringify(value);
        return json.length > maxLen ? json.slice(0, maxLen) + '…' : json;
      } catch {
        // 循环引用或无法序列化的对象，用 toString
        const str = String(value);
        return str.length > maxLen ? str.slice(0, maxLen) + '…' : str;
      }
    }

    return String(value);
  } catch {
    return '<unserializable value>';
  }
}

/** 获取当前路由路径 */
function getCurrentRoute(): string {
  if (typeof window === 'undefined') return '';
  return window.location.hash || window.location.pathname || '';
}

// ── Sink 打点函数 ──

/**
 * 记录错误（供 ErrorBoundary 调用）
 */
export async function logError(record: Omit<ErrorRecord, 'ts' | 'route'>): Promise<void> {
  if (!sinkEnabled()) return;

  const fullRecord: ErrorRecord = {
    ts: new Date().toISOString(),
    route: getCurrentRoute(),
    ...record,
  };

  await appendLine(fullRecord);
}

/**
 * 安装全局错误处理器（幂等）
 *  - window 'error' 事件：未捕获 JS 异常
 *  - window 'unhandledrejection' 事件：Promise rejection
 *  - console.error 拦截：包一层，先原样调用，再序列化落盘
 */
export function installGlobalErrorHandlers(): void {
  if (!sinkEnabled() || handlersInstalled) return;

  handlersInstalled = true;

  // 保存原始 console.error
  originalConsoleError = console.error;

  // ── 1. 捕获未捕获的 JS 异常与资源加载错误 ──
  if (typeof window !== 'undefined') {
    window.addEventListener(
      'error',
      (event: Event) => {
        isInSinkOperation = true;
        try {
          if (event instanceof ErrorEvent) {
            // 脚本错误（JS 异常）
            void logError({
              kind: 'error',
              message: event.message || 'Unknown error',
              stack: event.error?.stack || undefined,
            });
          } else {
            // 资源加载错误（img/link/script 等）
            const target = (event.target as HTMLElement & { src?: string; href?: string });
            void logError({
              kind: 'resource',
              message: 'Resource failed to load',
              target: target?.src || target?.href || undefined,
            });
          }
        } finally {
          isInSinkOperation = false;
        }
      },
      true
    );

    // ── 2. 捕获未处理的 Promise rejection ──
    window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
      isInSinkOperation = true;
      try {
        const reason = event.reason;
        const message =
          reason instanceof Error
            ? reason.message || 'Unknown rejection'
            : serializeValue(reason, 500);

        void logError({
          kind: 'unhandledrejection',
          message,
          stack: reason instanceof Error ? reason.stack : undefined,
        });
      } finally {
        isInSinkOperation = false;
      }
    });
  }

  // ── 3. 拦截 console.error ──
  console.error = function (...args: unknown[]): void {
    // 先原样调用原始 console.error（行为零变化）
    if (originalConsoleError) {
      originalConsoleError.apply(console, args);
    }

    // 再序列化参数落盘
    if (!isInSinkOperation) {
      isInSinkOperation = true;
      try {
        const message = args
          .map((arg) => serializeValue(arg, 500))
          .join(' ');

        void logError({
          kind: 'console.error',
          message,
        });
      } finally {
        isInSinkOperation = false;
      }
    }
  };
}

/**
 * 重置 sink 状态（用于测试或手动清理）
 */
export function resetErrorLogSink(): void {
  currentSessionFile = null;
  appendQueue = Promise.resolve();
  handlersInstalled = false;
  isInSinkOperation = false;
  if (originalConsoleError) {
    console.error = originalConsoleError;
    originalConsoleError = null;
  }
}
