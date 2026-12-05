/**
 * pdfiumProtocol — 阅读器和 PDFium 后台线程（pdfium.worker.ts）之间的消息格式。
 * 页码一律从 0 起（PDFium 的 index）；尺寸、坐标都是 PDF 点（1/72 英寸），原点在页面左上。
 */

export interface PdfPageSize {
  width: number;
  height: number;
}

/** 一段文字：同一字体同一行连着的字，框是页面坐标（点） */
export interface PdfTextRun {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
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
  | { type: 'text'; runs: PdfTextRun[] }
  | { type: 'search'; pages: number[] }
  | { type: 'close' };

export type PdfWorkerResponse =
  | { id: number; ok: true; result: PdfWorkerResult }
  | { id: number; ok: false; error: string; cancelled?: boolean };
