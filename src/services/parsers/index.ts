import type { BookParser, ParseSource } from './base';
import { EpubParser } from './epub';
import { PdfParser } from './pdf';
import { ArticleParser } from './article';
import { MediaParser } from './media';
import { TxtParser } from './txt';

const PARSERS: BookParser[] = [new EpubParser(), new PdfParser(), new MediaParser(), new TxtParser()];
const articleParser = new ArticleParser();

export function getParser(source: ParseSource): BookParser {
  // 插件导入：正文已随 payload 到手，仍由 ArticleParser 落 format='article'
  if (source.type === 'extension') return articleParser;
  // URL sources always use the article parser
  if (source.path.startsWith('http://') || source.path.startsWith('https://')) {
    return articleParser;
  }
  const ext = source.path.split('.').pop()?.toLowerCase() ?? '';
  const parser = PARSERS.find(p => p.supportedExtensions.includes(ext as never));
  if (!parser) throw new Error(`Unsupported format: .${ext}`);
  return parser;
}

/** 这个本地文件有没有解析器；没有的（图片、Office 等）只存放不解析 */
export function hasParserFor(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return PARSERS.some(p => p.supportedExtensions.includes(ext as never));
}

export type { BookParser, QuickParseResult, DeepParseResult, ParseSource, ExtensionPayload } from './base';
