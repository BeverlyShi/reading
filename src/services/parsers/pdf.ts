import * as pdfjsLib from 'pdfjs-dist';
import type { BookParser, ParseSource, QuickParseResult, DeepParseResult } from './base';

// Worker served from public/ as a static asset — avoids Vite @fs 403 in worktree/symlinked node_modules
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export class PdfParser implements BookParser {
  readonly supportedExtensions = ['pdf'] as const;

  async quickParse(source: ParseSource): Promise<QuickParseResult> {
    const buffer = await this.toBuffer(source);
    const loadingTask = pdfjsLib.getDocument({ data: buffer });
    const pdfDoc = await loadingTask.promise;
    const metadata = await pdfDoc.getMetadata().catch(() => ({ info: {} }));
    await loadingTask.destroy();

    const info = (metadata.info as Record<string, unknown>) ?? {};
    return {
      title: String(info['Title'] ?? ''),
      author: String(info['Author'] ?? ''),
      language: String(info['Language'] ?? 'en').toLowerCase().slice(0, 2) || 'en',
      coverData: null,
      toc: [],
      format: 'pdf',
    };
  }

  async deepParse(source: ParseSource): Promise<DeepParseResult> {
    const buffer = await this.toBuffer(source);
    const loadingTask = pdfjsLib.getDocument({ data: buffer });
    const pdfDoc = await loadingTask.promise;
    const numPages = pdfDoc.numPages;

    // 逐页记录，空白页也留一行（页码才对得上）；rawText 只拼有字的页。
    // 每页都抽：封面是整页图片的 PDF 后面照样有字，不能只看第一页
    const pages: Array<{ page: number; text: string }> = [];
    for (let i = 1; i <= numPages; i++) {
      pages.push({ page: i, text: await this.pageText(pdfDoc, i) });
    }

    await loadingTask.destroy();
    const texts = pages.map(p => p.text).filter(Boolean);
    // 一页字都没有才算扫描版；页数照样记满，助手据此按页转图片读
    if (texts.length === 0) return { totalChars: 0, scanError: 'SCANNED_PDF', pages };
    const totalChars = texts.reduce((sum, text) => sum + text.length, 0);
    return { totalChars, rawText: texts.join('\n\n'), pages };
  }

  /** 一页的文字（空白折成单个空格、去首尾空白）；这一页读不出来记成空串，不中断整本 */
  private async pageText(pdfDoc: pdfjsLib.PDFDocumentProxy, pageNumber: number): Promise<string> {
    try {
      const page = await pdfDoc.getPage(pageNumber);
      const content = await page.getTextContent();
      page.cleanup();
      return content.items
        .map((item) => ('str' in item ? (item as { str: string }).str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    } catch {
      return '';
    }
  }

  private async toBuffer(source: ParseSource): Promise<ArrayBuffer> {
    if (source.type === 'file') {
      return source.file.arrayBuffer();
    }
    const { readFile } = await import('@/platform');
    const bytes = await readFile(source.path);
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
  }
}
