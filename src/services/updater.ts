/**
 * updater.ts — 自动更新（批 2）
 *
 * 清单放在 R2（`https://dl.readingwiki.com/latest/` 下的 latest-mac.yml / latest.yml，主进程
 * packages/desktop/src/updater.ts 去查）：仓库是 private，GitHub Releases 的附件外人下不了，更新源只能走 R2。
 *
 * 守卫：只在桌面壳里且非开发态才真去查。浏览器预览没有 IPC，开发态查了也没意义
 * （装的是 dev 构建，装不上去），一律直接当「已是最新」。
 */

import { checkUpdate, getAppVersion as platformAppVersion, relaunch, type AppUpdate as Update } from '@/platform';
import { isDesktop } from './env';
import { logError } from './errorLogSink';

/** 手动检查要区分「已是最新」和「查不动」，所以比 checkForUpdate 多带一层结果 */
export type UpdateCheckResult =
  | { status: 'latest' }
  | { status: 'available'; update: Update }
  | { status: 'error'; error: unknown };

/** 能不能真去查：浏览器预览与 pnpm dev 都不查 */
function updaterEnabled(): boolean {
  return isDesktop() && !import.meta.env.DEV;
}

/**
 * 查一次更新，带结果类型。
 * 网络不通、清单格式不对、签名校验不过都归到 'error'，同时记一条错误日志。
 */
export async function checkForUpdateResult(): Promise<UpdateCheckResult> {
  if (!updaterEnabled()) return { status: 'latest' };

  try {
    const update = await checkUpdate();
    return update ? { status: 'available', update } : { status: 'latest' };
  } catch (error) {
    void logError({
      kind: 'error',
      message: `[updater] Update check failed: ${error instanceof Error ? error.message : String(error)}`,
      stack: error instanceof Error ? error.stack : undefined,
    });
    return { status: 'error', error };
  }
}

/** 启动时的静默检查用这个：没有新版或查失败都返回 null */
export async function checkForUpdate(): Promise<Update | null> {
  const result = await checkForUpdateResult();
  return result.status === 'available' ? result.update : null;
}

/**
 * 下载并安装。onProgress 的 total 在服务端没给 Content-Length 时为 0，
 * UI 那边据此退回不确定态。
 */
export async function downloadAndInstall(
  update: Update,
  onProgress: (downloaded: number, total: number) => void,
): Promise<void> {
  await update.downloadAndInstall(onProgress);
}

/** 装完重启进新版本（Windows 的 NSIS passive 安装会自己重启，这里主要给 macOS 用） */
export async function relaunchApp(): Promise<void> {
  await relaunch();
}

/** 当前版本号：非桌面环境没有 app API，退回构建时注入的包版本 */
export async function getAppVersion(): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await platformAppVersion();
  } catch {
    return null;
  }
}
