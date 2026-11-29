/**
 * remoteEbook.ts — 订阅里「整本」条目（外刊一期的 epub / PDF）的下载端。
 *
 * 外刊书籍订阅的一条动态就是一个电子书文件的网址。点开要在阅读器里读，得先落到本地：
 * 文件动辄几 MB 到几十 MB，走主进程直接写盘，不过 IPC 传字节。
 *
 * 落盘位置 <数据目录>/ebooks/<网址哈希>.<epub|pdf>：同一网址永远落同一个文件，已存在且非空就直接返回，
 * 第二次打开同一期是秒开。下完先校验文件头（epub 是 zip：PK\x03\x04；PDF：%PDF-），
 * 不对就删掉报错，半截文件不会占住正式文件名。
 *
 * 下载中按 remote-ebook-progress 事件推进度（{url, received, total}，total 不知道时为 null），
 * 最多每 200ms 一次，开头和下完各补一次，界面上画进度条用。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getAppDataDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { emit } from './ipc';

// 从发请求到整个文件下完一起算，几十 MB 的月刊在慢网上要留够
const DOWNLOAD_TIMEOUT_MS = 300_000;
const MAX_EBOOK_BYTES = 300 * 1024 * 1024;
const USER_AGENT = 'Wenji/1.0';
const PROGRESS_INTERVAL_MS = 200;

export const REMOTE_EBOOK_PROGRESS = 'remote-ebook-progress';

type EbookExt = 'epub' | 'pdf';

const MAGIC: Record<EbookExt, number[]> = {
  epub: [0x50, 0x4b, 0x03, 0x04],
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
};

function ebooksDir(): string {
  return path.join(getAppDataDir(), 'ebooks');
}

/** 网址末尾的扩展名决定格式；别的一律不收 */
function extOf(url: string): EbookExt | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const m = /\.(epub|pdf)$/i.exec(pathname);
  return m ? (m[1].toLowerCase() as EbookExt) : null;
}

/** 网址的稳定文件名：同一网址永远落同一个文件 */
function fileNameFor(url: string, ext: EbookExt): string {
  return `${createHash('sha256').update(url).digest('hex').slice(0, 32)}.${ext}`;
}

async function nonEmptyFile(p: string): Promise<boolean> {
  const stat = await fs.stat(p).catch(() => null);
  return !!stat && stat.isFile() && stat.size > 0;
}

function startsWith(head: number[], magic: number[]): boolean {
  return magic.every((byte, i) => head[i] === byte);
}

registerCommand('download_remote_ebook', async a => {
  const url = String(a.url ?? '').trim();
  const ext = /^https?:\/\//i.test(url) ? extOf(url) : null;
  if (!ext) throw new Error(tr(`不支持的地址: ${url}`, `Unsupported URL: ${url}`));
  const dir = ebooksDir();
  await fs.mkdir(dir, { recursive: true });
  const out = path.join(dir, fileNameFor(url, ext));
  if (await nonEmptyFile(out)) return out;

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(tr(`下载失败：${(e as Error).message}`, `Download failed: ${(e as Error).message}`));
  }
  if (!res.ok) throw new Error(tr(`下载失败：HTTP ${res.status}`, `Download failed: HTTP ${res.status}`));
  const tooLarge = () => new Error(tr(
    `文件过大（超过 ${MAX_EBOOK_BYTES / 1024 / 1024} MB）`,
    `File too large (over ${MAX_EBOOK_BYTES / 1024 / 1024} MB)`,
  ));
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_EBOOK_BYTES) throw tooLarge();
  const total = declared > 0 ? declared : null;
  let lastEmit = 0;
  const report = (received: number, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < PROGRESS_INTERVAL_MS) return;
    lastEmit = now;
    emit(REMOTE_EBOOK_PROGRESS, { url, received, total });
  };
  report(0, true);

  const magic = MAGIC[ext];
  const notEbook = () => new Error(tr('下载到的不是电子书文件', 'The downloaded file is not an ebook'));
  const tmp = `${out}.${process.pid}.${Date.now()}.part`;
  const handle = await fs.open(tmp, 'w');
  let size = 0;
  const head: number[] = [];
  try {
    if (!res.body) throw notEbook();
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_EBOOK_BYTES) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      if (head.length < magic.length) {
        head.push(...value.subarray(0, magic.length - head.length));
        // 开头一到手就判：错误页、登录墙不必整页下完
        if (head.length >= magic.length && !startsWith(head, magic)) {
          await reader.cancel().catch(() => {});
          throw notEbook();
        }
      }
      await handle.write(value);
      report(size);
    }
    report(size, true);
    if (size === 0 || !startsWith(head, magic)) throw notEbook();
  } catch (e) {
    await handle.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
    if (e instanceof Error && e.name === 'TimeoutError') {
      throw new Error(tr('下载超时', 'Download timed out'));
    }
    throw e;
  }
  await handle.close();
  await fs.rename(tmp, out);
  return out;
});
