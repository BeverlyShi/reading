/**
 * pdfium.worker — PDF 的解析、画页、抽文字、查找全在这条后台线程里做，界面线程只负责贴图。
 *
 * 引擎是 PDFium（Chrome 自带的 PDF 引擎）编成的 WebAssembly（@embedpdf/engines 的 direct engine，
 * 在本线程里直接调）。PDFium 一次只能做一件事，请求排队：数字小的优先级先做（看得见的页 0、预画 1、缩略图 2），
 * 同一优先级后来的先做（滚得快时最新的视野最要紧）；界面滚走了的请求发 cancel 从队里撤掉，
 * 已经在画的那一页画完照样回，界面那边丢掉。
 *
 * 画好的像素在这里转成 ImageBitmap 再转交（transfer，不拷贝）给界面，界面贴到 canvas 上几乎不花时间。
 */

import { createPdfiumEngine } from '@embedpdf/engines/pdfium-direct-engine';
import type { PdfDocumentObject } from '@embedpdf/models';
import wasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import { fontPlatform, readSync, systemFontFallback } from './pdfFonts';
import type { PdfPageGlyphs, PdfWorkerRequest, PdfWorkerResponse, PdfWorkerResult } from './pdfiumProtocol';

type Engine = Awaited<ReturnType<typeof createPdfiumEngine>>;
type QueuedRequest = Exclude<PdfWorkerRequest, { type: 'cancel' }>;

interface Job {
  req: QueuedRequest;
  priority: number;
  seq: number;
}

const ctx = self as unknown as {
  postMessage(message: PdfWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<PdfWorkerRequest>) => void) | null;
};

let enginePromise: Promise<Engine> | null = null;
function engine(): Promise<Engine> {
  // 没内嵌的中日韩字体借系统字体画（不走默认的 CDN：本地应用不该偷偷联网）
  enginePromise ??= createPdfiumEngine(new URL(wasmUrl, self.location.href).href, {
    fontFallback: systemFontFallback(fontPlatform(self.navigator.userAgent), readSync),
  });
  return enginePromise;
}

const docs = new Map<string, PdfDocumentObject>();
const queue: Job[] = [];
let seq = 0;
let running = false;

function priorityOf(req: QueuedRequest): number {
  if (req.type === 'render' || req.type === 'text') return req.priority;
  return -1; // 开 / 关 / 查找：跟在用户动作后面，插到最前
}

function enqueue(req: QueuedRequest) {
  queue.push({ req, priority: priorityOf(req), seq: seq++ });
  void pump();
}

/** 下一个要做的：优先级最小的；同级里最新的 */
function takeNext(): Job | undefined {
  let best = -1;
  for (let i = 0; i < queue.length; i++) {
    const job = queue[i];
    const cur = best === -1 ? undefined : queue[best];
    if (!cur || job.priority < cur.priority || (job.priority === cur.priority && job.seq > cur.seq)) best = i;
  }
  return best === -1 ? undefined : queue.splice(best, 1)[0];
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (let job = takeNext(); job; job = takeNext()) {
      const { req } = job;
      try {
        const { result, transfer } = await handle(req);
        ctx.postMessage({ id: req.id, ok: true, result }, transfer);
      } catch (error) {
        ctx.postMessage({ id: req.id, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  } finally {
    running = false;
  }
}

function docOf(docId: string): PdfDocumentObject {
  const doc = docs.get(docId);
  if (!doc) throw new Error(`PDF not open: ${docId}`);
  return doc;
}

async function handle(req: QueuedRequest): Promise<{ result: PdfWorkerResult; transfer?: Transferable[] }> {
  const pdf = await engine();
  switch (req.type) {
    case 'open': {
      const doc = await pdf.openDocumentBuffer({ id: req.docId, content: req.data }).toPromise();
      docs.set(req.docId, doc);
      return { result: { type: 'open', pages: doc.pages.map(page => ({ width: page.size.width, height: page.size.height })) } };
    }
    case 'close': {
      const doc = docs.get(req.docId);
      docs.delete(req.docId);
      if (doc) await pdf.closeDocument(doc).toPromise();
      // 这份文档还排着的活都作废
      for (let i = queue.length - 1; i >= 0; i--) {
        const job = queue[i].req;
        if (job.type !== 'open' && job.type !== 'close' && job.docId === req.docId) {
          queue.splice(i, 1);
          ctx.postMessage({ id: job.id, ok: false, error: 'closed', cancelled: true });
        }
      }
      return { result: { type: 'close' } };
    }
    case 'render': {
      const doc = docOf(req.docId);
      const page = doc.pages[req.page];
      if (!page) throw new Error(`No page ${req.page}`);
      const raw = await pdf.renderPageRaw(doc, page, { scaleFactor: req.scale, dpr: 1, withAnnotations: true }).toPromise();
      const bitmap = await createImageBitmap(new ImageData(raw.data, raw.width, raw.height));
      return { result: { type: 'render', bitmap, width: raw.width, height: raw.height }, transfer: [bitmap] };
    }
    case 'text': {
      const doc = docOf(req.docId);
      const page = doc.pages[req.page];
      if (!page) throw new Error(`No page ${req.page}`);
      const glyphs = await readGlyphs(pdf, doc, req.page);
      return { result: { type: 'text', glyphs }, transfer: [glyphs.offsets.buffer, glyphs.boxes.buffer] };
    }
    case 'search': {
      const doc = docOf(req.docId);
      const found = await pdf.searchAllPages(doc, req.query).toPromise();
      const pages = [...new Set(found.results.map(hit => hit.pageIndex))].sort((a, b) => a - b);
      return { result: { type: 'search', pages } };
    }
  }
}

/**
 * 一页的字：框来自 getPageGlyphs（宽松框：含字体的上下伸，正好当选区 / 高亮的高度），
 * 文字逐字取（getTextSlices 一字一片），这样字的序号和文字一一对得上，补出来的空格、换行也在。
 */
async function readGlyphs(pdf: Engine, doc: PdfDocumentObject, index: number): Promise<PdfPageGlyphs> {
  const page = doc.pages[index];
  const glyphs = await pdf.getPageGlyphs(doc, page).toPromise();
  const count = glyphs.length;
  const boxes = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const g = glyphs[i];
    // 没有框的字（补出来的空格 / 换行）getPageGlyphs 留空位
    if (!g || g.isEmpty) continue;
    boxes[i * 4] = g.origin.x;
    boxes[i * 4 + 1] = g.origin.y;
    boxes[i * 4 + 2] = g.size.width;
    boxes[i * 4 + 3] = g.size.height;
  }
  const slices = Array.from({ length: count }, (_, charIndex) => ({ pageIndex: index, charIndex, charCount: 1 }));
  const chars = count > 0 ? await pdf.getTextSlices(doc, slices).toPromise() : [];
  const offsets = new Uint32Array(count + 1);
  let text = '';
  for (let i = 0; i < count; i++) {
    offsets[i] = text.length;
    text += chars[i] ?? '';
  }
  offsets[count] = text.length;
  return { text, offsets, boxes };
}

ctx.onmessage = event => {
  const req = event.data;
  if (req.type === 'cancel') {
    const ids = new Set(req.ids);
    for (let i = queue.length - 1; i >= 0; i--) {
      if (ids.has(queue[i].req.id)) {
        const [job] = queue.splice(i, 1);
        ctx.postMessage({ id: job.req.id, ok: false, error: 'cancelled', cancelled: true });
      }
    }
    return;
  }
  enqueue(req);
};
