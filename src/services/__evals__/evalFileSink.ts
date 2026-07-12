/**
 * evalFileSink.ts — BEV-329 ReAct Evals 结果 JSON 落盘
 *
 * 落点：$APPDATA/dev-logs/react-evals/react-evals-{ISO时戳}.json
 * 只在 dev + Tauri 环境下激活；纯浏览器 dev 下 no-op；生产 tree-shake。
 */

import { isTauri } from '../env';
import type { EvalReport } from './runReactEvals';

export interface EvalReportMeta {
  bookId?: string;
  startedAt: string;
  finishedAt: string;
  error?: string;
}

export interface EvalReportFile {
  meta: EvalReportMeta;
  reports: EvalReport[];
}

/**
 * 总开关：DEV && Tauri
 */
function sinkEnabled(): boolean {
  return import.meta.env.DEV && isTauri();
}

/**
 * 写入 Evals 结果到 JSON 文件。
 */
export async function writeEvalReport(
  reports: EvalReport[],
  meta: EvalReportMeta,
): Promise<void> {
  if (!sinkEnabled()) return;

  try {
    const { writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const { appDataDir, join } = await import('@tauri-apps/api/path');

    const isoTime = meta.finishedAt;
    const filename = `react-evals-${isoTime.replace(/[:.]/g, '-')}.json`;

    const logDir = 'dev-logs/react-evals';

    // 确保目录存在
    try {
      const { mkdir } = await import('@tauri-apps/plugin-fs');
      await mkdir(logDir, { baseDir: BaseDirectory.AppData, recursive: true });
    } catch (e) {
      // 目录可能已存在，继续
      console.warn(`[evalFileSink] mkdir 失败（可能已存在）:`, e);
    }

    const data: EvalReportFile = { meta, reports };
    const json = JSON.stringify(data, null, 2);

    const relPath = `${logDir}/${filename}`;
    await writeTextFile(relPath, json, {
      baseDir: BaseDirectory.AppData,
      create: true,
    });

    const absPath = await join(await appDataDir(), relPath);
    // eslint-disable-next-line no-console
    console.log(`\n[evalFileSink] ReAct Evals 结果落盘至：\n  ${absPath}\n`);
  } catch (e) {
    // dev-only，失败不抛，仅 warn
    console.warn('[evalFileSink] 写入失败:', e);
  }
}
