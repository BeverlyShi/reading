/**
 * TXT 导入解析（对话内导入 · 决策 1/12）
 *
 * 覆盖：
 *   - getParser 按 .txt 路由到 TxtParser（其余格式不受影响）
 *   - quickParse 复用 format='article' 落库，正文原样进 rawText、标题取文件名去扩展名
 *   - deepParse 给出字数
 *   - BOOK_EXTENSIONS 含 txt（书架「导入内容」同步解锁）
 */

import { describe, it, expect, vi } from 'vitest';

// parsers/index 会连带加载 PdfParser，而 pdfjs-dist 在 jsdom 里缺 DOMMatrix（同 BEV61.parsers.test.ts）
vi.mock('pdfjs-dist', () => ({
  getDocument: () => ({ promise: Promise.resolve({}), destroy: () => Promise.resolve() }),
  GlobalWorkerOptions: { workerSrc: '' },
}));

import { getParser } from '../src/services/parsers';
import { TxtParser } from '../src/services/parsers/txt';
import { EpubParser } from '../src/services/parsers/epub';
import { ArticleParser } from '../src/services/parsers/article';
import { BOOK_EXTENSIONS, isSupportedImportPath } from '../src/services/fileService';
import type { ParseSource } from '../src/services/parsers/base';

function txtSource(name: string, text: string): ParseSource {
  return { type: 'file', file: new File([text], name, { type: 'text/plain' }), path: name };
}

describe('getParser 路由', () => {
  it('.txt → TxtParser', () => {
    expect(getParser({ type: 'path', path: '/a/b/认知负荷理论笔记.txt' })).toBeInstanceOf(TxtParser);
  });

  it('大写扩展名同样命中', () => {
    expect(getParser({ type: 'path', path: '/a/NOTES.TXT' })).toBeInstanceOf(TxtParser);
  });

  it('其他格式不受影响', () => {
    expect(getParser({ type: 'path', path: '/a/b.epub' })).toBeInstanceOf(EpubParser);
    expect(getParser({ type: 'path', path: 'https://example.com/x' })).toBeInstanceOf(ArticleParser);
  });
});

describe('TxtParser', () => {
  it('quickParse 复用 article 格式，正文进 rawText，标题取文件名', async () => {
    const parser = new TxtParser();
    const result = await parser.quickParse(txtSource('认知负荷理论笔记.txt', '第一行\n第二行'));
    expect(result.format).toBe('article');
    expect(result.rawText).toBe('第一行\n第二行');
    expect(result.title).toBe('认知负荷理论笔记');
    expect(result.coverData).toBeNull();
    expect(result.toc).toEqual([]);
  });

  it('正文不以 < 开头 —— importBook 据此不走 stripHtml，原文直接喂轻量 AI', async () => {
    const parser = new TxtParser();
    const result = await parser.quickParse(txtSource('n.txt', '纯文本内容'));
    expect(result.rawText?.startsWith('<')).toBe(false);
  });

  it('deepParse 返回字数', async () => {
    const parser = new TxtParser();
    const result = await parser.deepParse(txtSource('n.txt', '12345'));
    expect(result.totalChars).toBe(5);
  });
});

describe('书架导入同步解锁', () => {
  it('BOOK_EXTENSIONS 含 txt', () => {
    expect(BOOK_EXTENSIONS).toContain('txt');
  });

  it('isSupportedImportPath 放行 .txt', () => {
    expect(isSupportedImportPath('/x/y.txt')).toBe(true);
  });
});
