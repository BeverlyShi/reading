/**
 * errorLogSink.ts — 全局报错日志 (BEV-349)
 *
 * 设计约束：
 *  - 桌面壳里（正式版、开发版）都捕获，交给 diagSink 写进本地诊断日志（滚动保留，设置里可导出）；
 *    开发版另外照旧逐会话落一份 dev-logs/error-log/（下面几条说的是这份）。pnpm dev（纯浏览器）下 no-op。
 *  - 捕获五类错误：window.error (JS 异常)、resource error (资源加载)、unhandledrejection、console.error 拦截、React ErrorBoundary。
 *  - 落点：$APPDATA/dev-logs/error-log/，一个会话一个文件（会话启动时戳时间）。
 *  - 格式：NDJSON（每行一个 JSON 记录）。
 *  - 队列串行化 append，保证行记录完整性（无交错/半行）。
 *  - 经平台层 appendAppDataFile 落盘（动态 import，纯浏览器环境不加载）。
 *  - 防递归：sink 自身失败时的报错不许再进 console.error 拦截循环。
 */

import { isDesktop } from './env';
import { diagRecord } from './diagSink';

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

/** 开发版逐会话文件的开关：DEV && 桌面壳 && 未被运行时关闭 */
function sinkEnabled(): boolean {
  return import.meta.env.DEV && isDesktop() && window.__errorLogSink !== false;
}

/** 捕获开关：桌面壳里正式版也捕获（送诊断日志），纯浏览器不装 */
function captureEnabled(): boolean {
  return isDesktop() && window.__errorLogSink !== false;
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

/** 会话文件的相对路径（相对 app 数据目录）：仅第一次调用时生成时间戳文件名，后续复用 */
function ensureSessionFile(): string {
  if (currentSessionFile) return currentSessionFile;
  // ISO 时间戳去掉 : 和 .（合法化文件名）
  const filename = `error-log-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`;
  currentSessionFile = `dev-logs/error-log/${filename}`;
  return currentSessionFile;
}

/** 第一次写成功后打印并挂出绝对路径（方便用户找文件） */
function announceFile(absPath: string): void {
  if (typeof window === 'undefined' || window.__errorLogFile) return;
  window.__errorLogFile = absPath;
  if (!isInSinkOperation && originalConsoleError) {
    originalConsoleError(`[errorLogSink] Error log enabled, writing to:\n  ${absPath}\n`);
  }
}

/** 追加一行 JSON 到日志文件（通过队列保证串行） */
async function appendLine(record: ErrorRecord): Promise<void> {
  if (!sinkEnabled()) return;

  appendQueue = appendQueue.then(async () => {
    try {
      isInSinkOperation = true;
      const { appendAppDataFile } = await import('@/platform');
      const line = JSON.stringify(record) + '\n';
      announceFile(await appendAppDataFile(ensureSessionFile(), line));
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
  if (!captureEnabled()) return;
  // 诊断日志：只留消息和堆栈的前段（diagSink 按页面类型标注，不记路由里的文件路径）
  diagRecord({
    kind: record.kind,
    message: record.message.slice(0, 500),
    stack: record.stack?.slice(0, 2000) ?? undefined,
    componentStack: record.componentStack?.slice(0, 1000) ?? undefined,
  });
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
  if (!captureEnabled() || handlersInstalled) return;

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
  if (typeof window !== 'undefined') delete window.__errorLogFile;
  appendQueue = Promise.resolve();
  handlersInstalled = false;
  isInSinkOperation = false;
  if (originalConsoleError) {
    console.error = originalConsoleError;
    originalConsoleError = null;
  }
}
