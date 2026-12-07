/**
 * paths.ts — 用户数据目录解析。
 *
 * 默认指向 Tauri 时代的目录（bundle id `com.tauri-app.reading-sby`），换壳后原地沿用，
 * 用户数据零迁移。`READING_DATA_DIR` 优先，供测试与多库并行调试。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Tauri identifier，同时是 Electron 阶段 userData 要指向的目录名。 */
export const APP_IDENTIFIER = 'com.tauri-app.reading-sby';

export function getAppDataDir(): string {
  const override = process.env.READING_DATA_DIR;
  if (override && override.trim()) return override.trim();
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

/** 浏览器插件导入通道的 token 文件。 */
export function extensionTokenPath(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'extension_token.txt');
}

/** 文章图片本地化目录。 */
export function articleImagesDir(dataDir?: string): string {
  return join(dataDir ?? getAppDataDir(), 'article_images');
}
