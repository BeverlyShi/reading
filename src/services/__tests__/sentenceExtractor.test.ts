/**
 * sentenceExtractor.test.ts — code review #8：mergeShortMatches 不跨 section 边界合并短句
 *
 * 背景：短句（<10 字）向前合并时，若不检查合并双方的 sectionIndex 是否相同，会把
 * 新章节标题（h2 等）后紧跟的短句错误吞并进上一节最后一句，其 sectionIndex 仍标记为
 * 上一节，下游 buildChunksFromSectionedSentences 按 sectionIndex 分组时会把这句连带
 * 内容划进上一章节的最后一个 chunk，污染分块的章节边界归属。
 */
import { describe, it, expect } from 'vitest';
import { extractSentencesFromItem } from '../sentenceExtractor';

function makeFakeItem(html: string) {
  const doc = new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
  let cfiCounter = 0;
  return {
    document: doc,
    cfiFromRange: (_range: Range) => `epubcfi(/6/4!/4/${cfiCounter++})`,
  };
}

describe('extractSentencesFromItem · mergeShortMatches 不跨 section 边界合并', () => {
  it('h2 后紧跟的 3 字短句不被并入上一节最后一句，sectionIndex 正确归属新节', () => {
    const item = makeFakeItem(`
      <p>这是第一节最后一句很长的内容需要凑够十个字以上才行。</p>
      <h2>下一节标题</h2>
      <p>是的。这是新章节的第二句内容，长度足够。</p>
    `);

    const sentences = extractSentencesFromItem(item, 'book-1', 'ch1.html');

    // 上一节最后一句独立存在，未被短句污染
    const prevSentence = sentences.find((s) => s.text.includes('这是第一节最后一句'));
    expect(prevSentence).toBeDefined();
    expect(prevSentence!.sectionIndex).toBe(0);
    expect(prevSentence!.text).not.toContain('是的。');

    // 新章节短句「是的。」单独成句，sectionIndex 归属新节（1），而非被吞并进上一节
    const shortSentence = sentences.find((s) => s.text === '是的。');
    expect(shortSentence).toBeDefined();
    expect(shortSentence!.sectionIndex).toBe(1);

    // 新章节后续内容 sectionIndex 同样为 1
    const nextSentence = sentences.find((s) => s.text.includes('这是新章节的第二句内容'));
    expect(nextSentence).toBeDefined();
    expect(nextSentence!.sectionIndex).toBe(1);
  });
});

describe('extractSentencesFromItem · C1 结构组标记（ol/li）', () => {
  it('<ol><li> 内的句子带正确的 structGroupIndex/structItemIndex，组外句子不带', () => {
    const item = makeFakeItem(`
      <p>普通段落，正文内容需要凑够十个字以上才行。</p>
      <ol>
        <li>条目一内容足够长凑够十个字以上。</li>
        <li>条目二内容足够长凑够十个字以上。</li>
      </ol>
      <p>结尾段落，正文内容需要凑够十个字以上才行。</p>
    `);

    const sentences = extractSentencesFromItem(item, 'book-1', 'ch1.html');

    const before = sentences.find((s) => s.text.includes('普通段落'));
    expect(before).toBeDefined();
    expect(before!.structGroupIndex).toBeUndefined();

    const item0 = sentences.find((s) => s.text.includes('条目一'));
    expect(item0).toBeDefined();
    expect(item0!.structGroupIndex).toBe(0);
    expect(item0!.structItemIndex).toBe(0);

    const item1 = sentences.find((s) => s.text.includes('条目二'));
    expect(item1).toBeDefined();
    expect(item1!.structGroupIndex).toBe(0);
    expect(item1!.structItemIndex).toBe(1);

    const after = sentences.find((s) => s.text.includes('结尾段落'));
    expect(after).toBeDefined();
    expect(after!.structGroupIndex).toBeUndefined();
  });

  it('嵌套列表不新开组：内外层句子共享同一 structGroupIndex', () => {
    const item = makeFakeItem(`
      <ul>
        <li>外层条目一正文内容需要凑够十个字以上。
          <ul><li>嵌套条目正文内容也需要凑够十个字以上。</li></ul>
        </li>
        <li>外层条目二正文内容需要凑够十个字以上。</li>
      </ul>
    `);

    const sentences = extractSentencesFromItem(item, 'book-1', 'ch1.html');
    const groupIndexes = new Set(sentences.map((s) => s.structGroupIndex));

    expect(groupIndexes.size).toBe(1);
    expect([...groupIndexes][0]).toBe(0);
  });

  it('短句合并不跨 structGroupIndex：列表后紧跟的短句不被并入列表最后一项', () => {
    const item = makeFakeItem(`
      <ol>
        <li>列表最后一项内容足够长凑够十个字以上才行。</li>
      </ol>
      <p>是的。这是列表后紧跟的短句测试内容足够长。</p>
    `);

    const sentences = extractSentencesFromItem(item, 'book-1', 'ch1.html');

    const lastItem = sentences.find((s) => s.text.includes('列表最后一项'));
    expect(lastItem).toBeDefined();
    expect(lastItem!.structGroupIndex).toBe(0);
    expect(lastItem!.text).not.toContain('是的。');

    const shortSentence = sentences.find((s) => s.text === '是的。');
    expect(shortSentence).toBeDefined();
    expect(shortSentence!.structGroupIndex).toBeUndefined();
  });
});
