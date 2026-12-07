/**
 * paths.ts — 用户数据目录解析。
 *
 * 默认指向 Tauri 时代的目录（bundle id `com.tauri-app.reading-sby`），换壳后原地沿用，
 * 用户数据零迁移。`READING_DATA_DIR` 优先，供测试与多库并行调试：`pnpm dev:branch` 给每个
 * worktree 设一份自己的（真实库的快照），开发版不再和正式版共用一个库。
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * 数据目录名。沿用换壳前 Tauri 的 bundle id，名字里带 tauri 但**不能改**：改了用户的库、wiki 设置、
 * 钥匙串之外的一切本地数据都会找不到。
 */
export const APP_IDENTIFIER = 'com.tauri-app.reading-sby';

export function getAppDataDir(): string {
  const override = process.env.READING_DATA_DIR;
  if (override && override.trim()) return override.trim();
  return defaultAppDataDir();
}

/** 不看 READING_DATA_DIR 的那个目录：正式版用的、用户真实的数据目录 */
export function defaultAppDataDir(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', APP_IDENTIFIER);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    return join(appData, APP_IDENTIFIER);
  }
  const xdg = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return join(xdg, APP_IDENTIFIER);
}

/** 主库文件（`sqlite:reading-sby.db` 在 tauri-plugin-sql 下就落在数据目录根）。 */
export function dbPath(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'reading-sby.db');
}

/** 数据库备份目录：手动备份（system.backup、整理成主题文件夹之前那一份）直接放这里，不自动清理。 */
export function backupsDir(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'backups');
}

/** 每日自动备份（保留 7 日 + 4 周，见 service/node/backups.ts）。 */
export function dailyBackupsDir(dataDir?: string): string {
  return join(backupsDir(dataDir), 'daily');
}

/** schema 迁移前的自动备份（保留最近 3 份，见 service/node/backups.ts）。 */
export function preMigrationBackupsDir(dataDir?: string): string {
  return join(backupsDir(dataDir), 'pre-migration');
}

/** 从备份恢复之前，把当时的库备份到这里（「反悔」用，保留最近 5 份，见 service/node/restore.ts）。 */
export function preRestoreBackupsDir(dataDir?: string): string {
  return join(backupsDir(dataDir), 'pre-restore');
}

/** 浏览器插件导入通道的 token 文件。 */
export function extensionTokenPath(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'extension_token.txt');
}

/** 文章图片本地化目录。 */
export function articleImagesDir(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'article_images');
}

/** 这个目录是不是用户真实的数据目录（评测脚本、开发快照据此拒绝或提醒） */
export function isRealAppDataDir(dir: string): boolean {
  return resolve(dir) === resolve(defaultAppDataDir());
}

/**
 * 数据目录的实例锁（见 db/lock.ts）：同一时刻只有一个进程能写这份数据。
 * 内容是持锁进程的 JSON（进程号、启动时间、版本、身份）。
 */
export function dataLockPath(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'reading.lock');
}
