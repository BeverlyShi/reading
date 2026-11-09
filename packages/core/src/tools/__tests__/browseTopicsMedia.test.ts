/**
 * browse_topics read 看图与 PDF 按页读（助手工具改版批 4、批 5b）。
 *
 * 覆盖：图片卡片的宽高与拍摄时间、附一张图（长边 1024）、app 没开 / 转不出来只给卡片、照片集只给张数；
 * PDF 卡片的页数与无字页区间、pages 区间解析、页码标记、无字页转图最多 4 张、超过 20 页与剩下的页怎么接着要、
 * 扫描版提示、还没存逐页文字时回落 content_raw、pages 只用于 PDF、app 没开时无字页不给图；
 * search 命中 PDF 带页码，偏移与 read 全文同一把尺子。
 */

import { describe, it, expect, vi } from 'vitest';

import { browseTopics, pageRanges, parsePagesArg } from '../browseTopics.js';
import type { McpBookPage, McpImagePreview } from '../types.js';
import { pathAppDeps, pathHeadlessDeps } from './pathFixture.js';

type Result = Record<string, unknown> & { card: Record<string, unknown>; note: string; text?: string; images?: unknown[] };

const PDF = '大模型评测/论文/Attention.pdf';
const PDF_ID = 'bk0001aaaa';
/** 30 页：3、5、6、7、10、11 页没有字，第 12 页讲注意力 */
const BLANK = new Set([3, 5, 6, 7, 10, 11]);
const PAGES: McpBookPage[] = Array.from({ length: 30 }, (_, i) => {
  const page = i + 1;
  if (BLANK.has(page)) return { page, text: '', hasText: false };
  return { page, text: page === 12 ? '第十二页讲多头注意力的细节。' : `正文第${page}页。`, hasText: true };
});

const jpeg = (tag: string): McpImagePreview => ({ mime: 'image/jpeg', data: `data-${tag}`, width: 1024, height: 768 });

const read = (args: Record<string, unknown>, deps = pathAppDeps()) =>
  browseTopics({ action: 'read', ...args }, deps) as Promise<Result>;

const pdfDeps = (patch: Parameters<typeof pathAppDeps>[0] = {}) => pathAppDeps({
  listBookPages: async id => (id === PDF_ID ? PAGES : []),
  renderPdfPage: async (_id, page) => jpeg(`p${page}`),
  ...patch,
});

describe('browse_topics · read 图片', () => {
  it('卡片带宽高与拍摄时间，附一张长边 1024 的图', async () => {
    const readImagePreview = vi.fn(async () => ({ ...jpeg('img'), width: 4032, height: 3024, taken: new Date(2026, 9, 1, 8, 30).getTime() }));
    const result = await read({ path: '大模型评测/图/架构图.png' }, pathAppDeps({ readImagePreview }));
    expect(readImagePreview).toHaveBeenCalledWith('bk0003cccc', 1024);
    expect(result.card).toMatchObject({ name: '架构图', format: '图片', width: 4032, height: 3024, taken: '2026-10-01 08:30' });
    expect(result.images).toEqual([{ mime: 'image/jpeg', data: 'data-img' }]);
    expect(result.note).toMatch(/本期不支持一次理解很多张图片/);
  });

  it('拍摄时间拿不到就不给', async () => {
    const result = await read({ path: '大模型评测/图/架构图.png' }, pathAppDeps({ readImagePreview: async () => jpeg('img') }));
    expect(result.card).not.toHaveProperty('taken');
    expect(result.card).toMatchObject({ width: 1024, height: 768 });
  });

  it('app 没开（没有 readImagePreview）只给卡片，说要开 app', async () => {
    const result = await read({ path: '大模型评测/图/架构图.png' }, pathHeadlessDeps());
    expect(result.images).toBeUndefined();
    expect(result.card).not.toHaveProperty('width');
    expect(result.note).toMatch(/要 Reading app 开着/);
  });

  it('转不出来只给卡片，说清不要编', async () => {
    const result = await read({ path: '大模型评测/图/架构图.png' }, pathAppDeps({ readImagePreview: async () => null }));
    expect(result.images).toBeUndefined();
    expect(result.note).toMatch(/转换失败/);
  });

  it('照片集只给卡片和里面有几张，不附图', async () => {
    const readImagePreview = vi.fn(async () => jpeg('x'));
    const result = await read({ path: '大模型评测/相册' }, pathAppDeps({ readImagePreview }));
    expect(result.card).toMatchObject({ name: '相册', photo_count: 1 });
    expect(result.images).toBeUndefined();
    expect(readImagePreview).not.toHaveBeenCalled();
    expect(result.note).toMatch(/本期不支持/);
  });

  it('英文界面的说明', async () => {
    const result = await read({ path: '大模型评测/图/架构图.png' }, pathAppDeps({ uiLanguage: async () => 'en', readImagePreview: async () => jpeg('img') }));
    expect(result.note).toMatch(/not supported in this version/);
  });
});

describe('pages 参数与区间文字', () => {
  it('pageRanges 压成区间', () => {
    expect(pageRanges([1, 5, 6, 7])).toBe('1, 5-7');
    expect(pageRanges([7, 6, 5, 5])).toBe('5-7');
    expect(pageRanges([2])).toBe('2');
  });

  it('认一页、一段、几段，去重排好', () => {
    expect(parsePagesArg('5', 30, 'zh')).toEqual({ pages: [5], rest: [], outside: false });
    expect(parsePagesArg('3-1', 30, 'zh').pages).toEqual([1, 2, 3]);
    expect(parsePagesArg('1,3，5-7, 3', 30, 'zh').pages).toEqual([1, 3, 5, 6, 7]);
    expect(parsePagesArg('第 8～9 页', 30, 'zh').pages).toEqual([8, 9]);
  });

  it('一次最多 20 页，其余放 rest；超出页数的略过并标出', () => {
    const many = parsePagesArg('1-25', 30, 'zh');
    expect(many.pages).toHaveLength(20);
    expect(many.rest).toEqual([21, 22, 23, 24, 25]);
    expect(parsePagesArg('28-40', 30, 'zh')).toEqual({ pages: [28, 29, 30], rest: [], outside: true });
  });

  it('认不出、全不在页数内的报错', () => {
    expect(() => parsePagesArg('abc', 30, 'zh')).toThrow(/认不出来/);
    expect(() => parsePagesArg('40-50', 30, 'zh')).toThrow(/只有 30 页/);
  });
});

describe('browse_topics · read PDF', () => {
  it('卡片带页数与没字的页（区间文字）', async () => {
    const result = await read({ path: PDF }, pdfDeps());
    expect(result.card).toMatchObject({ page_count: 30, pages_without_text: '3, 5-7, 10-11' });
  });

  it('全都有字就不给 pages_without_text', async () => {
    const full = PAGES.map(page => ({ ...page, text: page.text || '有字', hasText: true }));
    const result = await read({ path: PDF }, pdfDeps({ listBookPages: async () => full }));
    expect(result.card.page_count).toBe(30);
    expect(result.card).not.toHaveProperty('pages_without_text');
  });

  it('不传 pages：带页码标记的全文按 offset / max_chars 分页，说明怎么引用与怎么看无字页', async () => {
    const result = await read({ path: PDF, max_chars: 40 }, pdfDeps());
    expect(result.text).toMatch(/^\[第 1 页\]\n正文第1页。/);
    expect(result.has_more).toBe(true);
    expect(result.note).toMatch(/引用 PDF 的内容时写上页码/);
    expect(result.note).toContain('"pages":"3"');
    expect(result.images).toBeUndefined();
    const whole = await read({ path: PDF, max_chars: 50_000 }, pdfDeps());
    expect(whole.text).toContain('[第 3 页]\n（这一页没有文字）');
    expect(whole.text).toContain('[第 30 页]\n正文第30页。');
  });

  it('pages：只读这几页，每页带标记；无字页转图附上', async () => {
    const renderPdfPage = vi.fn(async (_id: string, page: number) => jpeg(`p${page}`));
    const result = await read({ path: PDF, pages: '4-6' }, pdfDeps({ renderPdfPage }));
    expect(result.pages).toBe('4-6');
    expect(result.text).toBe('[第 4 页]\n正文第4页。\n\n[第 5 页]\n（这一页没有文字，见附图第 1 张）\n\n[第 6 页]\n（这一页没有文字，见附图第 2 张）');
    expect(result.images).toEqual([{ mime: 'image/jpeg', data: 'data-p5' }, { mime: 'image/jpeg', data: 'data-p6' }]);
    expect(renderPdfPage).toHaveBeenCalledWith(PDF_ID, 5, 1024);
    expect(result.note).toMatch(/第 5-6 页没有文字，按页码顺序附上了/);
  });

  it('无字页一次最多 4 张图，剩下的说清怎么接着要', async () => {
    const renderPdfPage = vi.fn(async (_id: string, page: number) => jpeg(`p${page}`));
    const result = await read({ path: PDF, pages: '1-12' }, pdfDeps({ renderPdfPage }));
    expect(result.images).toHaveLength(4);
    expect(renderPdfPage).toHaveBeenCalledTimes(4);
    expect(result.text).toContain('[第 10 页]\n（这一页没有文字，这次没给图，见 note）');
    expect(result.note).toContain('第 10-11 页也没有文字');
    expect(result.note).toContain(`{"action":"read","path":"${PDF}","pages":"10-11"}`);
  });

  it('超过 20 页只读前 20 页，说清接着读的调用', async () => {
    const result = await read({ path: PDF, pages: '12-40' }, pdfDeps());
    expect(result.pages).toBe('12-30');
    const many = await read({ path: PDF, pages: '1-30' }, pdfDeps());
    expect(many.pages).toBe('1-20');
    expect(many.note).toContain('"pages":"21-30"');
    expect(result.note).toMatch(/只有 30 页/);
  });

  it('转图失败的页说清；app 没开（没有 renderPdfPage）无字页不给图', async () => {
    const failed = await read({ path: PDF, pages: '3' }, pdfDeps({ renderPdfPage: async () => null }));
    expect(failed.images).toBeUndefined();
    expect(failed.note).toMatch(/第 3 页转图片失败/);

    const headless = await read({ path: PDF, pages: '2-3' }, pathHeadlessDeps({ listBookPages: async () => PAGES }));
    expect(headless.text).toContain('[第 2 页]\n正文第2页。');
    expect(headless.images).toBeUndefined();
    expect(headless.note).toMatch(/要 Reading app 开着/);
  });

  it('扫描版（全书没字）：说明没有文字层，提示用 pages 按页看图', async () => {
    const scanned = PAGES.map(page => ({ page: page.page, text: '', hasText: false }));
    const result = await read({ path: PDF }, pdfDeps({ listBookPages: async () => scanned }));
    expect(result.card).toMatchObject({ page_count: 30, pages_without_text: '1-30' });
    expect(result.text).toBeUndefined();
    expect(result.note).toMatch(/没有文字层/);
    expect(result.note).toContain('"pages":"1-4"');
  });

  it('还没存逐页文字：照旧读 content_raw；传 pages 说还没准备好', async () => {
    const result = await read({ path: PDF }, pathAppDeps());
    expect(result.text).toContain('注意力机制');
    expect(result.card).not.toHaveProperty('page_count');
    await expect(read({ path: PDF, pages: '1' }, pathAppDeps())).rejects.toThrow(/逐页文字还没准备好/);
  });

  it('pages 只用于 PDF', async () => {
    await expect(read({ path: '大模型评测/评测方法综述.md', pages: '1' }, pdfDeps())).rejects.toThrow(/pages 只用于 PDF/);
  });

  it('英文界面用 [Page n]', async () => {
    const result = await read({ path: PDF, pages: '1-2' }, pdfDeps({ uiLanguage: async () => 'en' }));
    expect(result.text).toBe('[Page 1]\n正文第1页。\n\n[Page 2]\n正文第2页。');
    expect(result.note).toMatch(/cite page numbers/);
  });
});

describe('browse_topics · search 命中 PDF 带页码', () => {
  type Search = { groups: Array<{ kind: string; hits: Array<{ path?: string; snippets: Array<{ text: string; offset?: number; page?: number }> }> }> };

  it('片段带 page，offset 与 read 全文同一把尺子', async () => {
    const deps = pdfDeps();
    const result = await browseTopics({ action: 'search', query: '多头注意力', path: '大模型评测' }, deps) as Search;
    const hit = result.groups.flatMap(group => group.hits).find(item => item.path === PDF);
    expect(hit?.snippets[0].page).toBe(12);
    const offset = hit!.snippets[0].offset!;
    const page = await read({ path: PDF, offset, max_chars: 5 }, deps);
    expect(page.text).toBe('多头注意力');
  });

  it('没存逐页文字的 PDF 照旧搜 content_raw，不带 page', async () => {
    const result = await browseTopics({ action: 'search', query: '注意力机制' }, pathAppDeps()) as Search;
    const hit = result.groups.flatMap(group => group.hits).find(item => item.path === PDF);
    expect(hit?.snippets[0]).not.toHaveProperty('page');
    expect(hit?.snippets[0].offset).toBeDefined();
  });
});
