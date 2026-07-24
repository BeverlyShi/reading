import { isTauri } from '../env';
import type { InvestmentCoverageRunFile } from './runInvestmentCoverageEvals';

let currentFile: string | null = null;

declare global {
  interface Window {
    __investmentCoverageEvalFile?: string;
  }
}

export async function writeInvestmentCoverageRun(data: InvestmentCoverageRunFile): Promise<string | null> {
  if (!import.meta.env.DEV || !isTauri()) return null;

  try {
    const { mkdir, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const { appDataDir, join } = await import('@tauri-apps/api/path');
    const logDir = 'dev-logs/investment-coverage-evals';

    await mkdir(logDir, { baseDir: BaseDirectory.AppData, recursive: true }).catch(() => {});
    if (!currentFile) {
      const stamp = data.meta.startedAt.replace(/[:.]/g, '-');
      currentFile = `${logDir}/investment-coverage-${stamp}.json`;
    }

    await writeTextFile(currentFile, JSON.stringify(data, null, 2), {
      baseDir: BaseDirectory.AppData,
      create: true,
    });
    const absolute = await join(await appDataDir(), currentFile);
    if (typeof window !== 'undefined') window.__investmentCoverageEvalFile = absolute;
    return absolute;
  } catch (error) {
    console.warn('[Investment Coverage] 写入报告失败:', error);
    return null;
  }
}

export function resetInvestmentCoverageSink(): void {
  currentFile = null;
}
