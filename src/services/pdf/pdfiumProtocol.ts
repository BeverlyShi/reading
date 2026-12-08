/**
 * pdfiumProtocol — 阅读器和 PDFium 后台线程（pdfium.worker.ts）之间的消息格式。
 * 页码一律从 0 起（PDFium 的 index）；尺寸、坐标都是 PDF 点（1/72 英寸），原点在页面左上。
 */

export interface PdfPageSize {
  width: number;
  height: number;
}

/**
 * 一页的字：PDFium 文字页里的每个字（char index）一项，划选、复制、高亮、查找都按这个序号算。
 * PDFium 自己补出来的词间空格、行尾换行也占序号，它们没有框（宽高为 0）。
 */
export interface PdfPageGlyphs {
  /** 所有字的文字首尾相连 */
  text: string;
  /** 第 i 个字是 text 的 [offsets[i], offsets[i+1])，长度 = 字数 + 1 */
  offsets: Uint32Array;
  /** 第 i 个字的框：boxes[4i..4i+3] = x, y, 宽, 高（PDF 点，左上原点）；没有框的宽高为 0 */
  boxes: Float32Array;
}

export type PdfWorkerRequest =
  | { id: number; type: 'open'; docId: string; data: ArrayBuffer }
  | { id: number; type: 'close'; docId: string }
  | { id: number; type: 'render'; docId: string; page: number; scale: number; priority: number }
  | { id: number; type: 'text'; docId: string; page: number; priority: number }
  | { id: number; type: 'search'; docId: string; query: string }
  | { id: number; type: 'cancel'; ids: number[] };

export type PdfWorkerResult =
  | { type: 'open'; pages: PdfPageSize[] }
  | { type: 'render'; bitmap: ImageBitmap; width: number; height: number }
  | { type: 'text'; glyphs: PdfPageGlyphs }
  | { type: 'search'; pages: number[] }
  | { type: 'close' };

export type PdfWorkerResponse =
  | { id: number; ok: true; result: PdfWorkerResult }
  | { id: number; ok: false; error: string; cancelled?: boolean };
