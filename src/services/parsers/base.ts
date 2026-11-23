import type { TocItem } from '@/types/book';

/** 浏览器插件送来的一篇网页正文（Rust extension_server 原样转发，字段口径一致） */
export interface ExtensionPayload {
  url: string;
  title: string;
  /** YouTube imports may have no description; ordinary article imports still require HTML. */
  html: string;
  siteName?: string;
  capturedAt?: number;
  /**
   * 正文已经是整理好的成品（订阅里的 X 条目：串推已按顺序拼好），parser 照单收下。
   * 不带它时 X 链接会改走推文提取 / fxtwitter 单条接口，串推只剩第一条。
   */
  prebuilt?: boolean;
}

export type ParseSource =
  | { type: 'path'; path: string }
  | { type: 'file'; file: File; path: string }
  // 插件导入：正文由浏览器就地抽好随 payload 送达，parser 不再触网。
  // path 仍是原文 URL——既有代码（查重、source_url 写入）都按 path 走，保持不变
  | { type: 'extension'; path: string; extensionPayload: ExtensionPayload };

export interface QuickParseResult {
  title: string;
  author: string;
  language: string;
  coverData: string | null;
  toc: TocItem[];
  format: 'epub' | 'pdf' | 'article' | 'transcript';
  rawText?: string;  // set by ArticleParser: full text extracted during quickParse
  seedText?: string; // set by EpubParser: title + author + TOC titles (no item.load() needed)
  mediaPath?: string; // set by MediaParser (BEV-214): 原视频/音频文件路径，落 books.media_path
}

export interface DeepParseResult {
  totalChars: number;
  rawText?: string;   // set by PdfParser: full text extracted during deepParse
  seedText?: string;  // set by EpubParser: first chapter text (≤2000 chars) for lightweight AI
  scanError?: string; // set by PdfParser: 'SCANNED_PDF' when no text layer found
  introText?: string; // set by EpubParser (BEV-189): 前言/序言章节正文前 1500 字
  /** set by PdfParser：逐页文字，page 从 1 起、一页不漏（空白页 / 扫描版的页 text 为 ''），落 book_pages */
  pages?: Array<{ page: number; text: string }>;
  /** set by EpubParser：按书脊顺序的章节（章名 + 分好段的正文），生成文字版用（见 bookTextService） */
  chapters?: Array<{ title: string; text: string }>;
}

export interface BookParser {
  readonly supportedExtensions: readonly string[];
  quickParse(source: ParseSource): Promise<QuickParseResult>;
  deepParse(source: ParseSource): Promise<DeepParseResult>;
}
