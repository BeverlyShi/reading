/**
 * updater.ts — 自动更新（批 2）
 *
 * 清单放在 R2（`https://dl.readingwiki.com/latest/latest.json`，地址与公钥见
 * src-tauri/tauri.conf.json 的 plugins.updater）：仓库是 private，GitHub Releases
 * 的附件外人下不了，更新源只能走 R2。
 *
 * 守卫：只在 Tauri 壳里且非开发态才真去查。浏览器预览没有 IPC，开发态查了也没意义
 * （装的是 dev 构建，装不上去），一律直接当「已是最新」。
 */

import type { Update } from '@tauri-apps/plugin-updater';
import { isTauri } from './env';
import { logError } from './errorLogSink';

/** 手动检查要区分「已是最新」和「查不动」，所以比 checkForUpdate 多带一层结果 */
export type UpdateCheckResult =
  | { status: 'latest' }
  | { status: 'available'; update: Update }
  | { status: 'error'; error: unknown };

/** 能不能真去查：浏览器预览与 pnpm dev 都不查 */
function updaterEnabled(): boolean {
  return isTauri() && !import.meta.env.DEV;
}

/**
 * 查一次更新，带结果类型。
 * 网络不通、清单格式不对、签名校验不过都归到 'error'，同时记一条错误日志。
 */
export async function checkForUpdateResult(): Promise<UpdateCheckResult> {
  if (!updaterEnabled()) return { status: 'latest' };

  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check();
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
  let downloaded = 0;
  let total = 0;

  await update.downloadAndInstall(event => {
    switch (event.event) {
      case 'Started':
        total = event.data.contentLength ?? 0;
        onProgress(downloaded, total);
        break;
      case 'Progress':
        downloaded += event.data.chunkLength;
        onProgress(downloaded, total);
        break;
      case 'Finished':
        onProgress(total || downloaded, total || downloaded);
        break;
    }
  });
}

/** 装完重启进新版本（Windows 的 NSIS passive 安装会自己重启，这里主要给 macOS 用） */
export async function relaunchApp(): Promise<void> {
  const { relaunch } = await import('@tauri-apps/plugin-process');
  await relaunch();
}

/** 当前版本号：非 Tauri 环境没有 app API，退回构建时注入的包版本 */
export async function getAppVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    return await getVersion();
  } catch {
    return null;
  }
}
