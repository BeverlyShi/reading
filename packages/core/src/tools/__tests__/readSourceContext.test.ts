/**
 * read_source_context：读命中处的来龙去脉。
 *
 * 覆盖：默认前后各 2 块并标出命中块、章首 / 章尾自然缩短、whole_chapter、
 * chunk_id 不存在时的错误话术、正文过长的截断提示。
 */

import { describe, it, expect } from 'vitest';

import { readSourceContext } from '../readSourceContext.js';
import { book, chunk, deps } from './stubs.js';

/** 一章 7 块，正文各不相同，便于断言取回了哪几块 */
const chapter = Array.from({ length: 7 }, (_, i) =>
  chunk({ id: `c${i}`, seq: i, text: `第${i}块`, chapterTitle: '第三章' }));

const reader = (chunks = chapter) => deps({
  listBooks: async () => [book({ id: 'b1', title: '活着' })],
  findChunk: async id => chunks.find(c => c.id === id) ?? null,
  listChapterChunks: async () => chunks,
});

describe('read_source_context', () => {
  it('默认前后各 2 块，按原文顺序拼装，命中块被标出来', async () => {
    const result = await readSourceContext({ chunk_id: 'c3' }, reader()) as {
      book_title: string; chapter: string; position: string; text: string;
    };

    expect(result.book_title).toBe('活着');
    expect(result.chapter).toBe('第三章');
    expect(result.position).toContain('本章共 7 块，本次返回第 2~6 块，命中块为第 4 块');
    expect(result.text).toBe('第1块\n\n第2块\n\n>>>\n第3块\n<<<\n\n第4块\n\n第5块');
  });

  it('命中块在章首 / 章尾 → 那一侧自然少取几块，不报错', async () => {
    const head = await readSourceContext({ chunk_id: 'c0' }, reader()) as { text: string; position: string };
    expect(head.text.startsWith('>>>\n第0块\n<<<')).toBe(true);
    expect(head.position).toContain('本次返回第 1~3 块');

    const tail = await readSourceContext({ chunk_id: 'c6' }, reader()) as { text: string; position: string };
    expect(tail.text.endsWith('>>>\n第6块\n<<<')).toBe(true);
    expect(tail.position).toContain('本次返回第 5~7 块');
  });

  it('before / after 可各自调，0 也是合法的（只要命中块本身）', async () => {
    const result = await readSourceContext({ chunk_id: 'c3', before: 0, after: 1 }, reader()) as { text: string };
    expect(result.text).toBe('>>>\n第3块\n<<<\n\n第4块');
  });

  it('whole_chapter → 整章按顺序取回（字符串 true 也认）', async () => {
    const result = await readSourceContext({ chunk_id: 'c3', whole_chapter: 'true' }, reader()) as {
      text: string; position: string;
    };
    expect(result.position).toContain('本次返回第 1~7 块');
    expect(result.text.split('\n\n')).toHaveLength(7);
  });

  it('正文超上限 → 截断并说明还能怎么读，命中块一定在里面', async () => {
    const huge = Array.from({ length: 7 }, (_, i) =>
      chunk({ id: `c${i}`, seq: i, text: `${i}`.repeat(5000), chapterTitle: '第三章' }));
    const result = await readSourceContext({ chunk_id: 'c3', whole_chapter: true }, reader(huge)) as {
      text: string; truncated: boolean; note: string;
    };

    expect(result.truncated).toBe(true);
    expect(result.note).toContain('已截断');
    expect(result.text).toContain('>>>');
    expect(result.text.length).toBeLessThan(16000);
  });

  it('chunk_id 不存在 / 没传 → 错误话术指回 search_library', async () => {
    await expect(readSourceContext({ chunk_id: 'nope' }, reader()))
      .rejects.toThrow(/search_library/);
    await expect(readSourceContext({}, reader())).rejects.toThrow('缺少 chunk_id 参数');
  });
});
