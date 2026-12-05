/**
 * electron/protocol.ts — 两个自定义协议。
 *
 * - asset://localhost/<编码后的绝对路径>：界面里显示本地文件（文章图片、音视频）。地址格式和
 *   Tauri 在 mac 上的 convertFileSrc 一模一样，所以正文里存的老图片地址不用改就能显示。只放行
 *   app 数据目录下的 article_images / canvas_media / agent/attachments（助手附件）/ photos（照片集）、wiki 根下的图片与视频
 *   （主题即文件夹布局的照片集），和界面授权过的音视频文件；支持分段读取
 *   （视频拖进度要用）。
 * - app://bundle/...：打包后的界面（app 里的 renderer/ 目录），给界面一个固定的安全来源。
 */

import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import { getAppDataDir } from '@reading/core/paths';
import { wikiRootFromDb } from './photos/paths';

const allowedMedia = new Set<string>();

/** 界面放行一个音视频文件（原 allow_media_file） */
export function allowMediaFile(p: string): void {
  allowedMedia.add(path.resolve(p));
}

export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'asset',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true },
    },
    {
      scheme: 'app',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.pdf': 'application/pdf',
  '.epub': 'application/epub+zip',
};

function mimeOf(p: string): string {
  return MIME[path.extname(p).toLowerCase()] ?? 'application/octet-stream';
}

async function serveFile(file: string, request: Request): Promise<Response> {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!stat.isFile()) return new Response('Not found', { status: 404 });
  const type = mimeOf(file);
  const range = request.headers.get('range');
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : stat.size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    }
    const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
    return new Response(stream, {
      status: 206,
      headers: {
        'Content-Type': type,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
      },
    });
  }
  const stream = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(stream, {
    headers: { 'Content-Type': type, 'Content-Length': String(stat.size), 'Accept-Ranges': 'bytes' },
  });
}

/** 打包后界面的内容安全策略：照 Tauri 版的 csp，asset 协议换成 asset:，去掉 Tauri 的 ipc 地址 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: asset: https:",
  // https:：订阅里的播客单集直接在线收听（音频地址是播客托管方的公网直链）
  "media-src 'self' blob: asset: https:",
  'frame-src \'self\' blob: http://127.0.0.1:17872 http://127.0.0.1:17873 http://127.0.0.1:17874 http://127.0.0.1:17875 http://127.0.0.1:17876',
  "child-src 'self' blob:",
  "worker-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data: asset:",
].join('; ');

function within(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 系统字体目录：PDF 阅读器（PDFium 后台线程）遇到没内嵌字体的中日韩文字时，按需读一个系统字体来画
 * （见 src/services/pdf/pdfFonts.ts）。只放行这几个目录下的字体文件，只读。
 */
const FONT_EXT = new Set(['.ttf', '.ttc', '.otf', '.otc']);
function systemFontRoots(): string[] {
  if (process.platform === 'darwin') return ['/System/Library/Fonts', '/Library/Fonts'];
  if (process.platform === 'win32') return [path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts')];
  return ['/usr/share/fonts'];
}

export function systemFontAllowed(file: string): boolean {
  const resolved = path.resolve(file);
  return FONT_EXT.has(path.extname(resolved).toLowerCase()) && systemFontRoots().some(root => within(resolved, root));
}

async function assetAllowed(file: string): Promise<boolean> {
  const resolved = path.resolve(file);
  if (allowedMedia.has(resolved)) return true;
  if (systemFontAllowed(resolved)) {
    const real = await fs.realpath(resolved).catch(() => null);
    return !!real && systemFontAllowed(real);
  }
  const data = getAppDataDir();
  const roots = [
    path.join(data, 'article_images'),
    path.join(data, 'canvas_media'),
    path.join(data, 'agent', 'attachments'),
    path.join(data, 'photos'),
  ];
  let real: string;
  try {
    real = await fs.realpath(resolved);
  } catch {
    return false;
  }
  for (const root of roots) {
    const realRoot = await fs.realpath(root).catch(() => root);
    if (within(real, realRoot)) return true;
  }
  // 主题即文件夹：照片集的正片与 Live Photo 的 mov 落在 wiki 的相册文件夹里，只放行图片与视频
  if (WIKI_MEDIA_EXT.has(path.extname(real).toLowerCase())) {
    const wikiRoot = await wikiRootFromDb().catch(() => null);
    if (wikiRoot) {
      const realRoot = await fs.realpath(wikiRoot).catch(() => wikiRoot);
      if (within(real, realRoot)) return true;
    }
  }
  return false;
}

const WIKI_MEDIA_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp', '.svg', '.heic', '.heif', '.tif', '.tiff', '.mov', '.mp4', '.m4v']);

/** asset://localhost/<encodeURIComponent(绝对路径)> → 绝对路径 */
export function assetUrlToPath(url: string): string {
  const u = new URL(url);
  return decodeURIComponent(u.pathname.replace(/^\//, ''));
}

export function registerProtocolHandlers(distDir: string): void {
  protocol.handle('asset', async request => {
    const file = assetUrlToPath(request.url);
    if (!(await assetAllowed(file))) return new Response('Forbidden', { status: 403 });
    return serveFile(file, request);
  });

  protocol.handle('app', async request => {
    const u = new URL(request.url);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.join(distDir, path.normalize(rel));
    if (!within(file, distDir)) return new Response('Forbidden', { status: 403 });
    let res = await serveFile(file, request);
    // 前端路由的深链接：找不到文件就回 index.html
    if (res.status === 404 && !path.extname(rel)) res = await serveFile(path.join(distDir, 'index.html'), request);
    if ((res.headers.get('Content-Type') ?? '').startsWith('text/html')) res.headers.set('Content-Security-Policy', CSP);
    return res;
  });
}
