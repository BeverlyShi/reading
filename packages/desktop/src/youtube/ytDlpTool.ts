/**
 * youtube/ytDlpTool.ts — 按需下载、校验并定期更新 yt-dlp（「在 app 里播放」YouTube 用它取视频流）。
 *
 * 不打进安装包（YouTube 一改它就要跟着更新）：第一次用时从 yt-dlp 官方 GitHub 发布页下最新版，
 * 对照同一发布页的 SHA2-256SUMS 校验后解到 <userData>/tools/yt-dlp/<版本>/。
 * 用「目录版」压缩包而不是单文件版：单文件版每次启动都要先把自己解到临时目录，macOS 上每次约 30 秒；
 * 目录版只有装好后第一次启动慢（系统检查新文件），装完顺手空跑一次把这段时间吃掉，之后 0.3 秒起。
 * 之后每 3 天最多查一次新版本（后台进行，不挡播放），有新版就装到新目录、切过去、删旧目录。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { emit } from '../ipc';
import { sha256For, ytDlpArchive } from './streamUtils';

const RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const UPDATE_EVERY_MS = 3 * 24 * 3600_000;
const UA = 'ReadingWiki';

interface ToolMeta {
  sha256: string;
  /** 相对 tools/yt-dlp 的可执行文件路径 */
  exe: string;
  checkedAt: number;
}

/** 界面上的安装进度（事件 youtube-tool-progress）：下载字节数 → 校验 → 解压 → 首次启动检查 */
export type ToolPhase = 'download' | 'verify' | 'unpack' | 'first-run';
export interface ToolProgress {
  phase: ToolPhase;
  received: number;
  /** 0 = 服务器没给长度 */
  total: number;
}

let lastProgress: ToolProgress | null = null;

function report(progress: ToolProgress): void {
  lastProgress = progress;
  emit('youtube-tool-progress', progress);
}

/** 界面晚打开（安装已经在进行）时先拿一次当前进度 */
export function currentToolProgress(): ToolProgress | null {
  return installing ? lastProgress : null;
}

let installing: Promise<string> | null = null;
let updating: Promise<void> | null = null;

function rootDir(): string {
  return path.join(app.getPath('userData'), 'tools', 'yt-dlp');
}

function metaPath(): string {
  return path.join(rootDir(), 'meta.json');
}

function archiveOrThrow(): { archive: string; exe: string } {
  const spec = ytDlpArchive(process.platform, process.arch);
  if (!spec) throw new Error(`yt-dlp is not available for ${process.platform}-${process.arch}`);
  return spec;
}

async function readMeta(): Promise<ToolMeta | null> {
  try {
    const meta = JSON.parse(await readFile(metaPath(), 'utf8')) as ToolMeta;
    return meta.sha256 && meta.exe && existsSync(path.join(rootDir(), meta.exe)) ? meta : null;
  } catch {
    return null;
  }
}

function run(file: string, args: string[], timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true }, err => (err ? reject(err) : resolve()));
  });
}

async function fetchOk(url: string): Promise<Response> {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

async function latestSha256(archive: string): Promise<string> {
  const sums = await (await fetchOk(`${RELEASE_BASE}/SHA2-256SUMS`)).text();
  const sha = sha256For(sums, archive);
  if (!sha) throw new Error(`SHA2-256SUMS has no entry for ${archive}`);
  return sha;
}

async function unzip(zipFile: string, dest: string): Promise<void> {
  if (process.platform === 'darwin') await run('ditto', ['-x', '-k', zipFile, dest], 300_000);
  else if (process.platform === 'win32') await run('tar', ['-xf', zipFile, '-C', dest], 300_000);
  else await run('unzip', ['-q', '-o', zipFile, '-d', dest], 300_000);
}

/** 边下边报进度（每 250ms 最多一次）；showProgress=false 是后台更新，不打扰界面 */
async function downloadWithProgress(url: string, showProgress: boolean): Promise<Buffer> {
  const res = await fetchOk(url);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let lastAt = 0;
  if (showProgress) report({ phase: 'download', received: 0, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    const now = Date.now();
    if (showProgress && now - lastAt >= 250) {
      lastAt = now;
      report({ phase: 'download', received, total });
    }
  }
  if (showProgress) report({ phase: 'download', received, total: total || received });
  return Buffer.concat(chunks);
}

/** 下载、校验、解压到以校验和命名的新目录，试跑一次，成功才把 meta 切过去，再删掉旧目录 */
async function install(expectedSha: string, showProgress: boolean): Promise<string> {
  const { archive, exe } = archiveOrThrow();
  const root = rootDir();
  await mkdir(root, { recursive: true });
  const bytes = await downloadWithProgress(`${RELEASE_BASE}/${archive}`, showProgress);
  const step = (phase: ToolPhase) => { if (showProgress) report({ phase, received: bytes.length, total: bytes.length }); };
  step('verify');
  if (createHash('sha256').update(bytes).digest('hex') !== expectedSha) {
    throw new Error('Downloaded yt-dlp failed the checksum');
  }
  const version = expectedSha.slice(0, 12);
  const dir = path.join(root, version);
  const zipFile = path.join(root, `${version}.zip`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(zipFile, bytes);
    step('unpack');
    await unzip(zipFile, dir);
  } finally {
    await rm(zipFile, { force: true });
  }
  const exePath = path.join(dir, exe);
  if (!existsSync(exePath)) throw new Error(`yt-dlp archive has no ${exe}`);
  // 试跑：确认能起来；macOS 第一次启动要检查新文件约 30 秒，放在这里而不是第一次取流时
  step('first-run');
  await run(exePath, ['--version'], 180_000);
  await writeFile(metaPath(), JSON.stringify({ sha256: expectedSha, exe: path.join(version, exe), checkedAt: Date.now() } satisfies ToolMeta));
  // 旧版本目录：正在跑的进程已经把文件打开了，删掉不影响（Windows 上删不掉就留到下次）
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== version) await rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => {});
  }
  return exePath;
}

function updateInBackground(meta: ToolMeta): void {
  if (updating || installing || Date.now() - meta.checkedAt < UPDATE_EVERY_MS) return;
  updating = (async () => {
    const sha = await latestSha256(archiveOrThrow().archive);
    if (sha === meta.sha256) {
      await writeFile(metaPath(), JSON.stringify({ ...meta, checkedAt: Date.now() } satisfies ToolMeta));
    } else {
      await install(sha, false);
    }
  })()
    .catch(() => { /* 下次再查；旧版照用 */ })
    .finally(() => { updating = null; });
}

/** 已经装好就直接回可执行文件路径（顺手在后台查更新）；没装就现在下载安装 */
export async function ensureYtDlp(): Promise<string> {
  const meta = await readMeta();
  if (meta) {
    updateInBackground(meta);
    return path.join(rootDir(), meta.exe);
  }
  installing ??= (async () => install(await latestSha256(archiveOrThrow().archive), true))().finally(() => {
    installing = null;
    lastProgress = null;
  });
  return installing;
}

export async function isYtDlpInstalled(): Promise<boolean> {
  return ytDlpArchive(process.platform, process.arch) !== null && (await readMeta()) !== null;
}
