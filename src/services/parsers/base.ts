import type { TocItem } from '@/types/book';

export type ParseSource =
  | { type: 'path'; path: string }
  | { type: 'file'; file: File; path: string };

export interface QuickParseResult {
  title: string;
  author: string;
  language: string;
  coverData: string | null;
  toc: TocItem[];
  format: 'epub';
}

export interface DeepParseResult {
  totalChars: number;
}

export interface BookParser {
  readonly supportedExtensions: readonly string[];
  quickParse(source: ParseSource): Promise<QuickParseResult>;
  deepParse(source: ParseSource): Promise<DeepParseResult>;
}
