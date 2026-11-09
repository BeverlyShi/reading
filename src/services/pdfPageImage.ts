/**
 * pdfPageImage —— 把 PDF 的一页渲染成 JPEG（base64），给助手看没有文字层的页（browse_topics read 的 pages）。
 *
 * 在渲染进程里用 pdf.js 画到离屏 canvas（同阅读器 PdfPage 的画法），长边缩到 maxEdge。一次 read 最多连着要 4 页，
 * 打开的文档按路径留 30 秒，同一本连着几页不必每页重读文件；正在画的文档不会被收掉。
 */
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';

// Worker 同 parsers/pdf.ts：public/ 下的静态文件
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

/** 文档闲置多久收掉 */
const KEEP_MS = 30_000;
const JPEG_QUALITY = 0.8;

export interface PdfPageImage {
  mime: string;
  data: string;
  width: number;
  height: number;
}

interface OpenDoc {
  doc: Promise<PDFDocumentProxy>;
  /** 收掉文档要走 loadingTask.destroy() */
  destroy: () => Promise<void>;
  busy: number;
  timer?: ReturnType<typeof setTimeout>;
}

const open = new Map<string, OpenDoc>();

function load(path: string): Pick<OpenDoc, 'doc' | 'destroy'> {
  let task: { destroy: () => Promise<void> } | null = null;
  const doc = (async () => {
    const { readFile } = await import('@/platform');
    const bytes = await readFile(path);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const loading = pdfjsLib.getDocument({ data: buffer });
    task = loading;
    return loading.promise;
  })();
  return { doc, destroy: async () => { await task?.destroy(); } };
}

function acquire(path: string): OpenDoc {
  let entry = open.get(path);
  if (!entry) {
    const loaded = load(path);
    const { doc } = loaded;
    entry = { ...loaded, busy: 0 };
    open.set(path, entry);
    // 打不开就别留着，下次重试
    doc.catch(() => { if (open.get(path)?.doc === doc) open.delete(path); });
  }
  clearTimeout(entry.timer);
  entry.busy += 1;
  return entry;
}

function release(path: string, entry: OpenDoc): void {
  entry.busy -= 1;
  if (entry.busy > 0) return;
  entry.timer = setTimeout(() => {
    if (open.get(path) !== entry || entry.busy > 0) return;
    open.delete(path);
    void entry.destroy().catch(() => {});
  }, KEEP_MS);
}

/** 渲染一页（页码从 1 起）；文件读不了、页码不在、画失败都返回 null */
export async function renderPdfPageImage(path: string, pageNumber: number, maxEdge: number): Promise<PdfPageImage | null> {
  const entry = acquire(path);
  try {
    const doc = await entry.doc;
    if (pageNumber < 1 || pageNumber > doc.numPages) return null;
    const page = await doc.getPage(pageNumber);
    try {
      const natural = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: maxEdge / Math.max(natural.width, natural.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      // 背景默认白色（JPEG 没有透明，不铺底会变黑）
      await page.render({ canvas, viewport }).promise;
      const url = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
      const data = url.slice(url.indexOf(',') + 1);
      if (!data) return null;
      return { mime: 'image/jpeg', data, width: canvas.width, height: canvas.height };
    } finally {
      page.cleanup();
    }
  } catch (err) {
    console.warn('[pdfPageImage] render failed', pageNumber, err);
    return null;
  } finally {
    release(path, entry);
  }
}
