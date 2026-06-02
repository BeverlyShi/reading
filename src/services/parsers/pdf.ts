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

    // Detect scanned PDF: check first page for any extractable text
    const firstPage = await pdfDoc.getPage(1);
    const firstContent = await firstPage.getTextContent();
    firstPage.cleanup();

    const hasText = firstContent.items.some(
      (item) => 'str' in item && (item as { str: string }).str.trim().length > 0,
    );
    if (!hasText) {
      await loadingTask.destroy();
      return { totalChars: 0, scanError: 'SCANNED_PDF' };
    }

    const pages: string[] = [];
    let totalChars = 0;

    for (let i = 1; i <= numPages; i++) {
      try {
        const page = await pdfDoc.getPage(i);
        const content = await page.getTextContent();
        const pageText = content.items
          .map((item) => ('str' in item ? (item as { str: string }).str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (pageText) {
          pages.push(pageText);
          totalChars += pageText.length;
        }
        page.cleanup();
      } catch {
        // skip unreadable pages
      }
    }

    await loadingTask.destroy();
    return { totalChars, rawText: pages.join('\n\n') };
  }

  private async toBuffer(source: ParseSource): Promise<ArrayBuffer> {
    if (source.type === 'file') {
      return source.file.arrayBuffer();
    }
    const { readFile } = await import('@tauri-apps/plugin-fs');
    const bytes = await readFile(source.path);
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
  }
}
