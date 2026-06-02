import ePub from 'epubjs';
import type { BookParser, ParseSource, QuickParseResult, DeepParseResult } from './base';
import type { TocItem } from '@/types/book';

export class EpubParser implements BookParser {
  readonly supportedExtensions = ['epub'] as const;

  async quickParse(source: ParseSource): Promise<QuickParseResult> {
    const buffer = await this.toBuffer(source);
    const book = ePub(buffer);

    await book.ready;
    const [metadata, navigation, coverUrl] = await Promise.all([
      book.loaded.metadata,
      book.loaded.navigation,
      book.coverUrl(),
    ]);

    const coverData = coverUrl ? await this.blobUrlToBase64(coverUrl) : null;

    const title = this.cleanTitle((metadata as any).title ?? '');
    const author = (metadata as any).creator ?? '';
    const toc = this.normalizeToc((navigation as any).toc ?? []);

    // Build seed text from metadata + TOC titles — no item.load() needed, no ReadableStream risk.
    // Provides enough signal for topic classification and rough summary.
    const seedText = this.buildMetaSeedText(title, author, toc);

    book.destroy();

    return {
      title,
      author,
      language: ((metadata as any).language ?? 'en').toLowerCase().slice(0, 2),
      coverData,
      toc,
      format: 'epub',
      seedText: seedText || undefined,
    };
  }

  async deepParse(source: ParseSource): Promise<DeepParseResult> {
    const buffer = await this.toBuffer(source);
    const book = ePub(buffer);

    await book.ready;
    await book.loaded.spine;

    let totalChars = 0;
    let seedText = '';
    const spine = (book as any).spine;

    for (const item of spine.items as any[]) {
      try {
        await item.load((book as any).load.bind(book));
        const doc = item.document as Document | null;
        const text = doc?.body?.textContent ?? '';
        totalChars += text.length;
        if (!seedText && text.length > 100) {
          seedText = text.slice(0, 2000);
        }
        item.unload();
      } catch {
        // skip unreadable chapters
      }
    }

    book.destroy();
    return { totalChars, seedText: seedText || undefined };
  }

  private async toBuffer(source: ParseSource): Promise<ArrayBuffer> {
    if (source.type === 'file') {
      return source.file.arrayBuffer();
    }
    const { readFile } = await import('@tauri-apps/plugin-fs');
    const bytes = await readFile(source.path);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }

  private async blobUrlToBase64(url: string): Promise<string | null> {
    try {
      const blob = await fetch(url).then(r => r.blob());
      return await new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  private cleanTitle(raw: string): string {
    return raw
      .replace(/\[.*?\]/g, '')
      .replace(/[《》【】]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private buildMetaSeedText(title: string, author: string, toc: TocItem[]): string {
    const lines: string[] = [];
    if (title) lines.push(`书名：${title}`);
    if (author) lines.push(`作者：${author}`);
    const chapterTitles = toc.map(t => t.label).filter(Boolean);
    if (chapterTitles.length > 0) {
      lines.push(`目录：${chapterTitles.join('、')}`);
    }
    return lines.join('\n');
  }

  private normalizeToc(items: any[], depth = 0): TocItem[] {
    if (depth > 2) return [];
    return items.map((item, i) => ({
      id: item.id ?? `toc-${i}`,
      label: (item.label ?? `Chapter ${i + 1}`).trim(),
      href: item.href ?? '',
      subitems: item.subitems?.length
        ? this.normalizeToc(item.subitems, depth + 1)
        : [],
    }));
  }
}
