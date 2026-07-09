/**
 * spikeFileSink.ts — BEV-319 spike 结果 NDJSON 落盘（仿 aiChatTraceSink 模式）
 *
 * 落点：$APPDATA/dev-logs/struct-spike/struct-spike-{ISO时戳}.ndjson
 * 只在 dev + Tauri 环境下激活；纯浏览器 dev 下 no-op；生产 tree-shake。
 */

import { isTauri } from '../../env';

let currentSessionFile: string | null = null;
let appendQueue: Promise<void> = Promise.resolve();

declare global {
  interface Window {
    /** spike 结果文件绝对路径 */
    __spikeResultFile?: string;
  }
}

/**
 * 总开关：DEV && Tauri
 */
function sinkEnabled(): boolean {
  return import.meta.env.DEV && isTauri();
}

/**
 * 初始化会话文件。
 */
async function ensureSessionFile(): Promise<string> {
  if (currentSessionFile) return currentSessionFile;

  try {
    const { mkdir, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const { appDataDir, join } = await import('@tauri-apps/api/path');

    const now = new Date();
    const isoTime = now.toISOString();
    const filename = `struct-spike-${isoTime.replace(/[:.]/g, '-')}.ndjson`;

    const logDir = 'dev-logs/struct-spike';
    try {
      await mkdir(logDir, { baseDir: BaseDirectory.AppData, recursive: true });
    } catch (e) {
      // 目录可能已存在
      console.warn(`[spikeFileSink] mkdir 失败（可能已存在）:`, e);
    }

    currentSessionFile = `${logDir}/${filename}`;
    const absPath = await join(await appDataDir(), logDir, filename);

    console.log(`\n[spikeFileSink] spike 结果落盘至：\n  ${absPath}\n`);

    if (typeof window !== 'undefined') {
      window.__spikeResultFile = absPath;
    }

    return currentSessionFile;
  } catch (e) {
    console.error('[spikeFileSink] 初始化失败:', e);
    throw e;
  }
}

/**
 * 追加一行 JSON 到文件（队列保证串行）。
 */
async function appendLine(record: unknown): Promise<void> {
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
      console.error('[spikeFileSink] append 失败:', e);
    }
  });

  await appendQueue;
}

/**
 * 追加一条结果记录。
 */
export async function appendSpikeResult(record: unknown): Promise<void> {
  await appendLine(record);
}

/**
 * 重置状态（用于测试）。
 */
export function resetSpikeSink(): void {
  currentSessionFile = null;
  appendQueue = Promise.resolve();
}
