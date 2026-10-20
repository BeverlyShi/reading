/**
 * updater.ts — 打包后的自动更新（开发态不启用：查更新一律当「已是最新」）。
 *
 * 清单在 R2（https://dl.readingwiki.com/latest/，WENJI_UPDATE_URL 可换成测试地址），由 electron-builder 生成、
 * 发版流水线改写后上传。
 * - Mac：没有正式签名，用不了 electron-updater（它靠 Squirrel.Mac，要求签名）。自己做：读 latest-mac.yml →
 *   下载 zip 并核对 sha512 → ditto 解压 → 用户点重启时起一个独立脚本，等本进程退出后把新 .app 换到原路径再打开。
 *   不在 .app 里跑、或原路径不可写（只读卷、App Translocation）就不自更新，界面改为「去官网下载」。
 * - Windows：electron-updater（generic provider，同一地址），不自动下载、退出时不自动装，按界面节奏来。
 *
 * 界面经预加载桥 app.checkUpdate / app.downloadUpdate 调这里，下载进度推事件 update-progress；
 * 重启走 wenji:app:relaunch（ipc.ts），有下好的更新就先装。
 */

import { execFile, spawn } from 'node:child_process';
import { createWriteStream, openSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { app, ipcMain, net, type WebContents } from 'electron';
import type { AppUpdater } from 'electron-updater';
import { tr } from '@reading/core/uiLang';
import {
  compareVersions,
  macInstallScript,
  parseUpdateManifest,
  pickZip,
  selfInstallTarget,
  sha512Matches,
  type ManifestFile,
} from './updateManifest';

const DEFAULT_FEED = 'https://dl.readingwiki.com/latest/';
/** 官网下载按钮用的固定名（发版 promote 写进 latest/） */
const MAC_DMG_NAME = 'ReadingWiki-macOS.dmg';

const execFileAsync = promisify(execFile);

/** 给界面的检查结果；manualDownloadUrl 有值 = 这台机器上不能自己装，给「去下载」 */
export interface UpdateCheckInfo {
  version: string;
  notes?: string;
  manualDownloadUrl?: string;
}

interface MacPending {
  version: string;
  zip: ManifestFile;
  zipUrl: string;
  bundle: string;
}

/** 清单目录地址，保证以 / 结尾（相对文件名按它拼） */
function feedUrl(): string {
  const raw = process.env.WENJI_UPDATE_URL?.trim() || DEFAULT_FEED;
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function sendProgress(sender: WebContents, downloaded: number, total: number): void {
  if (!sender.isDestroyed()) sender.send('wenji:event', 'update-progress', { downloaded, total });
}

// ── Mac ──────────────────────────────────────────────────────────────────

let macPending: MacPending | null = null;
/** 下好、解压好的新 .app，等用户点重启 */
let macReady: { newApp: string; bundle: string } | null = null;

function macSelfInstallTarget(): Promise<string | null> {
  return selfInstallTarget(process.execPath, p => fs.access(p, fs.constants.W_OK).then(() => true, () => false));
}

async function fetchText(url: string): Promise<string> {
  const res = await net.fetch(url, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.text();
}

async function macCheck(): Promise<UpdateCheckInfo | null> {
  const base = feedUrl();
  const manifest = parseUpdateManifest(await fetchText(new URL('latest-mac.yml', base).href));
  if (compareVersions(manifest.version, app.getVersion()) <= 0) return null;
  const zip = pickZip(manifest);
  if (!zip) throw new Error(tr('更新清单里没有 Mac 安装包', 'No Mac package in the update manifest'));
  const info: UpdateCheckInfo = { version: manifest.version, ...(manifest.releaseNotes ? { notes: manifest.releaseNotes } : {}) };
  const bundle = await macSelfInstallTarget();
  if (!bundle) {
    macPending = null;
    return { ...info, manualDownloadUrl: new URL(MAC_DMG_NAME, base).href };
  }
  macPending = { version: manifest.version, zip, zipUrl: new URL(zip.url, base).href, bundle };
  return info;
}

async function macDownload(sender: WebContents): Promise<void> {
  const pending = macPending;
  if (!pending) throw new Error(tr('请先检查更新', 'Check for updates first'));
  macReady = null;

  const workDir = path.join(app.getPath('temp'), 'ReadingWiki-update');
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(workDir, { recursive: true });
  const zipPath = path.join(workDir, 'update.zip');

  const res = await net.fetch(pending.zipUrl, { cache: 'no-store' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}: ${pending.zipUrl}`);
  const total = Number(res.headers.get('content-length')) || pending.zip.size || 0;
  let downloaded = 0;
  let lastSent = 0;
  const hash = createHash('sha512');
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      downloaded += chunk.length;
      hash.update(chunk);
      // 进度最多每 100ms 推一次，别把 IPC 刷爆
      const now = Date.now();
      if (now - lastSent > 100) {
        lastSent = now;
        sendProgress(sender, downloaded, total);
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, createWriteStream(zipPath));
  sendProgress(sender, downloaded, total);

  if (!sha512Matches(hash.digest('base64'), pending.zip.sha512)) {
    await fs.rm(workDir, { recursive: true, force: true });
    throw new Error(tr('安装包校验失败（sha512 不一致），请重试', 'Package verification failed (sha512 mismatch). Please try again.'));
  }

  const extractDir = path.join(workDir, 'app');
  await execFileAsync('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir]);
  await fs.rm(zipPath, { force: true });
  const appName = (await fs.readdir(extractDir)).find(name => name.endsWith('.app'));
  if (!appName) throw new Error(tr('安装包里没有找到 app', 'No app found in the package'));
  macReady = { newApp: path.join(extractDir, appName), bundle: pending.bundle };
}

/** 起替换脚本并退出；脚本等本进程退出后再动 .app */
async function macInstall(): Promise<boolean> {
  const ready = macReady;
  if (!ready) return false;
  // 下载之后到现在目录权限可能变了，再确认一次；不行就退回普通重启（界面下次查更新会给「去下载」）
  if ((await macSelfInstallTarget()) !== ready.bundle) return false;
  const script = path.join(app.getPath('temp'), 'ReadingWiki-update-install.sh');
  await fs.writeFile(script, macInstallScript(), { mode: 0o755 });
  const log = openSync(path.join(app.getPath('temp'), 'ReadingWiki-update-install.log'), 'w');
  const child = spawn('/bin/sh', [script, String(process.pid), ready.newApp, ready.bundle], {
    detached: true,
    stdio: ['ignore', log, log],
    env: process.env,
  });
  child.unref();
  app.quit();
  return true;
}

// ── Windows ──────────────────────────────────────────────────────────────

let winUpdater: AppUpdater | null = null;
let winReady = false;

async function windowsUpdater(): Promise<AppUpdater> {
  if (winUpdater) return winUpdater;
  const { autoUpdater } = await import('electron-updater');
  autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl() });
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  winUpdater = autoUpdater;
  return autoUpdater;
}

function notesText(notes: unknown): string | undefined {
  if (typeof notes === 'string') return notes.trim() || undefined;
  if (Array.isArray(notes)) {
    const text = notes.map(n => (n && typeof n === 'object' && 'note' in n ? String(n.note ?? '') : '')).filter(Boolean).join('\n\n');
    return text || undefined;
  }
  return undefined;
}

async function windowsCheck(): Promise<UpdateCheckInfo | null> {
  const updater = await windowsUpdater();
  const result = await updater.checkForUpdates();
  if (!result?.isUpdateAvailable) return null;
  const notes = notesText(result.updateInfo.releaseNotes);
  return { version: result.updateInfo.version, ...(notes ? { notes } : {}) };
}

async function windowsDownload(sender: WebContents): Promise<void> {
  const updater = await windowsUpdater();
  winReady = false;
  const onProgress = (p: { transferred: number; total: number }) => sendProgress(sender, p.transferred, p.total);
  updater.on('download-progress', onProgress);
  try {
    await updater.downloadUpdate();
    winReady = true;
  } finally {
    updater.off('download-progress', onProgress);
  }
}

// ── 对外 ─────────────────────────────────────────────────────────────────

export function registerUpdater(): void {
  ipcMain.handle('wenji:update:check', async (): Promise<UpdateCheckInfo | null> => {
    if (!app.isPackaged) return null;
    if (process.platform === 'darwin') return macCheck();
    if (process.platform === 'win32') return windowsCheck();
    return null;
  });
  ipcMain.handle('wenji:update:download', async e => {
    if (!app.isPackaged) throw new Error(tr('开发版不支持更新', 'Updates are not available in development builds'));
    if (process.platform === 'darwin') return macDownload(e.sender);
    if (process.platform === 'win32') return windowsDownload(e.sender);
    throw new Error(tr('这个系统不支持自动更新', 'Automatic updates are not supported on this system'));
  });
}

/**
 * 有下好的更新就装上并退出（Mac 起替换脚本、Windows 交给 NSIS 安装器后自动重开），返回 true；
 * 没有返回 false，调用方照常重启。
 */
export async function installDownloadedUpdate(): Promise<boolean> {
  if (!app.isPackaged) return false;
  if (process.platform === 'darwin') return macInstall();
  if (process.platform === 'win32' && winReady && winUpdater) {
    winUpdater.quitAndInstall(false, true);
    return true;
  }
  return false;
}
