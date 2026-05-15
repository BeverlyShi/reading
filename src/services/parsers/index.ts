import type { BookParser, ParseSource } from './base';
import { EpubParser } from './epub';

// Registry — add PdfParser / TxtParser here when implementing v1.1
const PARSERS: BookParser[] = [new EpubParser()];

export function getParser(source: ParseSource): BookParser {
  const ext = source.path.split('.').pop()?.toLowerCase() ?? '';
  const parser = PARSERS.find(p => p.supportedExtensions.includes(ext as never));
  if (!parser) throw new Error(`Unsupported format: .${ext}`);
  return parser;
}

export type { BookParser, QuickParseResult, DeepParseResult, ParseSource } from './base';
