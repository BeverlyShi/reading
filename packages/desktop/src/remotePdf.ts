/**
 * remotePdf.ts — 网址导入 PDF 的下载端。
 *
 * 界面识别出「这个网址是 PDF」后，交给主进程把文件抓到本地，再按本地 PDF 的口径落库、用 PDF
 * 阅读器打开。走主进程是因为 PDF 动辄几十 MB，过 IPC 传字节不划算，且要落盘到数据目录。
 *
 * 落盘位置 <数据目录>/pdfs/<网址哈希>.pdf：同一网址重导复用同一个文件，已存在且非空就直接返回
 * （与 articleImages 的幂等口径一致）。内容不是 PDF 时抛 NOT_PDF，界面据此退回网页解析。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getAppDataDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';

// 从发请求到整个文件下完一起算，大文件慢网要留够
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MAX_PDF_BYTES = 300 * 1024 * 1024;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const PDF_MAGIC = '%PDF-';

function pdfsDir(): string {
  return path.join(getAppDataDir(), 'pdfs');
}

/** 网址的稳定文件名：同一网址永远落同一个文件 */
function fileNameFor(url: string): string {
  return `${createHash('sha256').update(url).digest('hex').slice(0, 32)}.pdf`;
}

async function nonEmptyFile(p: string): Promise<boolean> {
  const stat = await fs.stat(p).catch(() => null);
  return !!stat && stat.isFile() && stat.size > 0;
}

function tooLarge(): Error {
  return new Error(tr(
    `PDF 过大（超过 ${MAX_PDF_BYTES / 1024 / 1024} MB）`,
    `PDF too large (over ${MAX_PDF_BYTES / 1024 / 1024} MB)`,
  ));
}

registerCommand('download_remote_pdf', async a => {
  const url = String(a.url ?? '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error(tr(`不支持的地址: ${url}`, `Unsupported URL: ${url}`));
  const dir = pdfsDir();
  await fs.mkdir(dir, { recursive: true });
  const out = path.join(dir, fileNameFor(url));
  if (await nonEmptyFile(out)) return out;

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(tr(`下载 PDF 失败: ${(e as Error).message}`, `Failed to download PDF: ${(e as Error).message}`));
  }
  if (!res.ok) throw new Error(tr(`下载 PDF 失败：HTTP ${res.status}`, `Failed to download PDF: HTTP ${res.status}`));
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_PDF_BYTES) throw tooLarge();

  // 先写临时文件、校验完再改名：半截下载或非 PDF 内容不会占住正式文件名，下次重导才会重下
  const tmp = `${out}.${process.pid}.${Date.now()}.part`;
  const handle = await fs.open(tmp, 'w');
  let size = 0;
  let head = '';
  try {
    if (!res.body) throw new Error(tr('PDF 内容为空', 'PDF is empty'));
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_PDF_BYTES) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      if (head.length < PDF_MAGIC.length) {
        head += Buffer.from(value.subarray(0, PDF_MAGIC.length - head.length)).toString('latin1');
        // 开头一到手就判：网页（登录墙、错误页）不必整页下完
        if (head.length >= PDF_MAGIC.length && head !== PDF_MAGIC) {
          await reader.cancel().catch(() => {});
          throw new Error('NOT_PDF');
        }
      }
      await handle.write(value);
    }
    if (size === 0) throw new Error(tr('PDF 内容为空', 'PDF is empty'));
    if (head !== PDF_MAGIC) throw new Error('NOT_PDF');
  } catch (e) {
    await handle.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
    if (e instanceof Error && e.name === 'TimeoutError') {
      throw new Error(tr('下载 PDF 超时', 'PDF download timed out'));
    }
    throw e;
  }
  await handle.close();
  await fs.rename(tmp, out);
  return out;
});

/**
 * 只删 pdfs/ 目录里的文件：本地选择导入的 PDF 指向用户自己的原文件，绝不能动。
 * 给 url 不给 path：按网址算出下载件的位置（主题即文件夹布局下 file_path 已改指 wiki 里的副本，下载件只能这样找）。
 */
registerCommand('remove_downloaded_pdf', async a => {
  const dir = path.resolve(pdfsDir());
  const target = a.path ? path.resolve(String(a.path)) : path.join(dir, fileNameFor(String(a.url ?? '')));
  if (path.dirname(target) !== dir) {
    throw new Error(tr(`不能删除这个文件：${target}`, `Can't delete this file: ${target}`));
  }
  await fs.rm(target, { force: true });
});
