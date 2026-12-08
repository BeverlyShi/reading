/**
 * pdfiumClient — 界面这边用 PDFium 后台线程的入口：开文档、按页要图 / 要文字、查找、关文档。
 * 整个应用共用一条后台线程（PDFium 的 wasm 只加载一次），第一次用到时才起。
 *
 * 每个请求回一个 PdfRequest：promise 拿结果，cancel() 撤掉还没开始做的（滚走了的页、换了倍数的旧图）。
 * 撤掉的请求 promise 以 PdfCancelled 拒绝，调用方忽略即可。
 */

import type { PdfPageGlyphs, PdfPageSize, PdfWorkerRequest, PdfWorkerResponse, PdfWorkerResult } from './pdfiumProtocol';

export type { PdfPageGlyphs, PdfPageSize } from './pdfiumProtocol';

export class PdfCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'PdfCancelled';
  }
}

export interface PdfRequest<T> {
  promise: Promise<T>;
  cancel(): void;
}

/** 画页的优先级：看得见的页最先，前后预画其次，缩略图最后 */
export const PRIORITY_VISIBLE = 0;
export const PRIORITY_NEARBY = 1;
export const PRIORITY_THUMB = 2;

type Pending = { resolve(result: PdfWorkerResult): void; reject(error: Error): void };
type Payload = PdfWorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./pdfium.worker.ts', import.meta.url), { type: 'module', name: 'pdfium' });
  worker.onmessage = (event: MessageEvent<PdfWorkerResponse>) => {
    const res = event.data;
    const p = pending.get(res.id);
    if (!p) {
      // 界面已经不要了（撤掉后才画完的那张）：图得手动放掉
      if (res.ok && res.result.type === 'render') res.result.bitmap.close();
      return;
    }
    pending.delete(res.id);
    if (res.ok) p.resolve(res.result);
    else p.reject(res.cancelled ? new PdfCancelled() : new Error(res.error));
  };
  worker.onerror = event => {
    // 后台线程崩了：手上的请求全部失败，下次用到时重起一条
    const error = new Error(event.message || 'PDF worker crashed');
    for (const p of pending.values()) p.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

function send<T>(payload: Payload, pick: (result: PdfWorkerResult) => T, transfer: Transferable[] = []): PdfRequest<T> {
  const id = nextId++;
  const w = getWorker();
  let settled = false;
  const promise = new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: result => { settled = true; resolve(pick(result)); },
      reject: error => { settled = true; reject(error); },
    });
  });
  w.postMessage({ ...payload, id } as PdfWorkerRequest, transfer);
  return {
    promise,
    cancel() {
      if (settled) return;
      settled = true;
      const p = pending.get(id);
      pending.delete(id);
      p?.reject(new PdfCancelled());
      w.postMessage({ type: 'cancel', ids: [id], id: nextId++ } satisfies PdfWorkerRequest);
    },
  };
}

function expect<K extends PdfWorkerResult['type']>(type: K) {
  return (result: PdfWorkerResult) => {
    if (result.type !== type) throw new Error(`Unexpected PDF worker reply: ${result.type}`);
    return result as Extract<PdfWorkerResult, { type: K }>;
  };
}

let docSeq = 0;

/** 一份打开的 PDF。用完调 close()（阅读器卸载时） */
export interface PdfDocHandle {
  readonly pages: readonly PdfPageSize[];
  /** 按 scale（CSS 像素 / PDF 点，已乘上屏幕倍数）画第 page 页（从 0 起） */
  render(page: number, scale: number, priority: number): PdfRequest<ImageBitmap>;
  /** 第 page 页的字（序号、文字、框），划选 / 复制 / 高亮 / 查找都用它 */
  text(page: number, priority: number): PdfRequest<PdfPageGlyphs>;
  /** 含这个词的页（从 0 起，升序），不分大小写 */
  search(query: string): PdfRequest<number[]>;
  close(): void;
}

/** data 会转交给后台线程，调用后这边的 ArrayBuffer 就空了 */
export async function openPdf(data: ArrayBuffer): Promise<PdfDocHandle> {
  const docId = `pdf-${++docSeq}`;
  const opened = await send({ type: 'open', docId, data }, expect('open'), [data]).promise;
  let closed = false;
  return {
    pages: opened.pages,
    render: (page, scale, priority) => {
      const req = send({ type: 'render', docId, page, scale, priority }, expect('render'));
      return { promise: req.promise.then(result => result.bitmap), cancel: req.cancel };
    },
    text: (page, priority) => {
      const req = send({ type: 'text', docId, page, priority }, expect('text'));
      return { promise: req.promise.then(result => result.glyphs), cancel: req.cancel };
    },
    search: query => {
      const req = send({ type: 'search', docId, query }, expect('search'));
      return { promise: req.promise.then(result => result.pages), cancel: req.cancel };
    },
    close: () => {
      if (closed) return;
      closed = true;
      void send({ type: 'close', docId }, expect('close')).promise.catch(() => {});
    },
  };
}
