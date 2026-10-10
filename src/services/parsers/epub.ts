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

    // BEV-189：在 TOC 中定位前言/序言章节，其正文将作为 AI 分类的种子文本
    const introHref = await this.findIntroHref(book);

    let totalChars = 0;
    let seedText = '';
    let introText = '';
    let fallbackIntro = '';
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
        if (!introText && introHref && this.hrefMatches(item.href ?? '', introHref)) {
          introText = text.slice(0, 1500);
        }
        if (!fallbackIntro && text.length > 200) {
          fallbackIntro = text.slice(0, 1500);
        }
        item.unload();
      } catch {
        // skip unreadable chapters
      }
    }

    book.destroy();
    const intro = introText || fallbackIntro;
    return { totalChars, seedText: seedText || undefined, introText: intro || undefined };
  }

  /** BEV-189：在 TOC 中查找前言/序言类章节，返回其 href（大小写不敏感；未命中返回 null） */
  private async findIntroHref(book: any): Promise<string | null> {
    try {
      const navigation = await book.loaded.navigation;
      // i18n-exception: 匹配用户内容（EPUB 目录里的中文章节名）
      const keywords = ['introduction', 'preface', 'prologue', '前言', '序言', '引言'];
      const walk = (items: any[]): string | null => {
        for (const item of items) {
          const label = String(item.label ?? '').toLowerCase();
          if (keywords.some(k => label.includes(k))) return item.href ?? null;
          if (item.subitems?.length) {
            const hit = walk(item.subitems);
            if (hit) return hit;
          }
        }
        return null;
      };
      return walk((navigation as any).toc ?? []);
    } catch {
      return null;
    }
  }

  /** spine item.href 与 TOC href 比对（TOC href 可能带锚点/相对前缀） */
  private hrefMatches(itemHref: string, tocHref: string): boolean {
    const clean = (h: string) => h.split('#')[0].replace(/^\.\//, '');
    const a = clean(itemHref);
    const b = clean(tocHref);
    return !!a && !!b && (a === b || a.endsWith(b) || b.endsWith(a));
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
    if (title) lines.push(`书名：${title}`); // i18n-exception: 种子文本落库并喂给 LLM，属数据
    if (author) lines.push(`作者：${author}`); // i18n-exception: 种子文本落库并喂给 LLM，属数据
    const chapterTitles = toc.map(t => t.label).filter(Boolean);
    if (chapterTitles.length > 0) {
      lines.push(`目录：${chapterTitles.join('、')}`); // i18n-exception: 种子文本落库并喂给 LLM，属数据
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
