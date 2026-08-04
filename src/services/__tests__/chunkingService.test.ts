// @vitest-environment jsdom
/**
 * chunkingService.test.ts — BEV-377 第一步「分块修复」验收 + C1 结构感知切块验收
 *
 * 覆盖：
 * - resolveSectionHeadingLevels（sentenceExtractor）：标题级别边界判定的四种典型场景
 * - buildChunksFromSectionedSentences：硬边界切分 / 长度切分 / 尾块合并 / section 合并 / 无 sectionIndex 防御
 * - isTextHeadingLine 白名单：命中/不命中样例
 * - 不变量：句子归属唯一、seqInChunk 连续、chunk 文本拼接 == 句子文本拼接
 * - C1：结构组（ol/ul/table/blockquote/pre）弹性上限 / 超长组按条目边界切分 / 组前预判 / 无结构信息回归
 * - isTextListItemLine 白名单：命中/不命中样例
 */

import { describe, it, expect } from 'vitest';
import {
  buildChunksFromSectionedSentences,
  buildParagraphChunks,
  buildParagraphChunksFromText,
  isTextHeadingLine,
  isTextListItemLine,
  CHUNK_CONFIG,
} from '../chunkingService';
import { resolveSectionHeadingLevels } from '../sentenceExtractor';
import type { Sentence } from '../../types/mindmap';

function makeSentence(
  ordinal: number,
  text: string,
  sectionIndex?: number,
  structGroupIndex?: number,
  structItemIndex?: number,
): Sentence {
  return {
    id: `s${ordinal}`,
    bookId: 'book1',
    chapterHref: 'ch1',
    ordinal,
    text,
    cfiRange: `cfi:${ordinal}`,
    createdAt: 0,
    chunkId: null,
    seqInChunk: null,
    sectionIndex,
    structGroupIndex,
    structItemIndex,
  };
}

function repeatChars(char: string, len: number): string {
  return char.repeat(len);
}

/** 校验分块结果的不变量：句子归属唯一、seqInChunk 从 1 连续、chunk 文本拼接 == 句子文本拼接 */
function assertChunkInvariants(
  sentences: Sentence[],
  result: { paragraphChunks: ReturnType<typeof buildChunksFromSectionedSentences>['paragraphChunks']; annotatedSentences: Sentence[] },
) {
  const { paragraphChunks, annotatedSentences } = result;

  // 每个句子恰好归属一个 chunk
  const chunkIdsBySentence = annotatedSentences.map((s) => s.chunkId);
  expect(chunkIdsBySentence.every((id) => id !== null)).toBe(true);

  // 每个 chunk 内 seqInChunk 从 1 连续
  for (const chunk of paragraphChunks) {
    const seqs = annotatedSentences
      .filter((s) => s.chunkId === chunk.id)
      .map((s) => s.seqInChunk)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  }

  // 所有 chunk 文本连接 == 所有句子文本连接
  const chunkTextConcat = paragraphChunks.map((c) => c.text).join('');
  const sentenceTextConcat = sentences.map((s) => s.text).join('');
  expect(chunkTextConcat).toBe(sentenceTextConcat);
}

describe('resolveSectionHeadingLevels', () => {
  function buildDoc(html: string): Document {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = html;
    return doc;
  }

  it('只有 h2/h3 的章 → {h2, h3}', () => {
    const doc = buildDoc(`
      <p>intro para</p>
      <h2>Section A</h2>
      <p>text a</p>
      <h3>Sub A1</h3>
      <p>text a1</p>
      <h2>Section B</h2>
      <p>text b</p>
    `);
    expect(resolveSectionHeadingLevels(doc)).toEqual(new Set(['h2', 'h3']));
  });

  it('仅 h1 分节多次出现 → {h1}', () => {
    const doc = buildDoc(`
      <h1>Part One</h1>
      <p>text</p>
      <h1>Part Two</h1>
      <p>text</p>
    `);
    expect(resolveSectionHeadingLevels(doc)).toEqual(new Set(['h1']));
  });

  it('章首孤立 h1 + 正文 h2 → {h2}（h1 被排除）', () => {
    const doc = buildDoc(`
      <h1>Chapter Title</h1>
      <p>intro</p>
      <h2>Sub 1</h2>
      <p>text1</p>
      <h2>Sub 2</h2>
      <p>text2</p>
    `);
    expect(resolveSectionHeadingLevels(doc)).toEqual(new Set(['h2']));
  });

  it('无标题 → 空集', () => {
    const doc = buildDoc(`<p>just text, no headings at all</p>`);
    expect(resolveSectionHeadingLevels(doc)).toEqual(new Set());
  });
});

describe('buildChunksFromSectionedSentences', () => {
  it('跨 section 硬边界切分：句子 sectionIndex 变化处必断', () => {
    const sentences = [
      makeSentence(0, repeatChars('a', 150), 0),
      makeSentence(1, repeatChars('b', 150), 0),
      makeSentence(2, repeatChars('c', 150), 0),
      makeSentence(3, repeatChars('d', 150), 1),
      makeSentence(4, repeatChars('e', 150), 1),
      makeSentence(5, repeatChars('f', 150), 1),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(2);
    expect(result.paragraphChunks[0].text).toBe(
      repeatChars('a', 150) + repeatChars('b', 150) + repeatChars('c', 150),
    );
    expect(result.paragraphChunks[1].text).toBe(
      repeatChars('d', 150) + repeatChars('e', 150) + repeatChars('f', 150),
    );
    assertChunkInvariants(sentences, result);
  });

  it('组内超 1500 字按长度边界切分', () => {
    const sentences = [
      makeSentence(0, repeatChars('a', 1000), 0),
      makeSentence(1, repeatChars('b', 1000), 0),
      makeSentence(2, repeatChars('c', 1000), 0),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    // 1000+1000 超 1500 → 每句单独一块
    expect(result.paragraphChunks).toHaveLength(3);
    for (const chunk of result.paragraphChunks) {
      expect(chunk.charCount).toBeLessThanOrEqual(1500);
    }
    assertChunkInvariants(sentences, result);
  });

  it('尾块 <300 并入前块（允许超 1500）', () => {
    const sentences = [
      makeSentence(0, repeatChars('a', 1400), 0),
      makeSentence(1, repeatChars('b', 200), 0),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    // 若不合并会切成 [1400] + [200]（尾块 200 < 300）；合并后应为单一超长块
    expect(result.paragraphChunks).toHaveLength(1);
    expect(result.paragraphChunks[0].charCount).toBe(1600);
    assertChunkInvariants(sentences, result);
  });

  it('整 section <300 并入前一相邻 section', () => {
    const sentences = [
      makeSentence(0, repeatChars('a', 400), 0),
      makeSentence(1, repeatChars('b', 100), 1), // 过短，应并入前一 section
      makeSentence(2, repeatChars('c', 400), 2),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(2);
    expect(result.paragraphChunks[0].text).toBe(repeatChars('a', 400) + repeatChars('b', 100));
    expect(result.paragraphChunks[1].text).toBe(repeatChars('c', 400));
    assertChunkInvariants(sentences, result);
  });

  it('首个 section <300 且无前可并 → 并入下一个 section', () => {
    const sentences = [
      makeSentence(0, repeatChars('a', 100), 0), // 过短，无前，应并入下一 section
      makeSentence(1, repeatChars('b', 400), 1),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(1);
    expect(result.paragraphChunks[0].text).toBe(repeatChars('a', 100) + repeatChars('b', 400));
    assertChunkInvariants(sentences, result);
  });

  it('code review #11：连续 3 个过短前置 section + 正文 → 不产出低于阈值的碎块', () => {
    // 正文用多句 200 字组成（现实中的正文本就是多句拼接，而非单句超长文本——
    // 单句本身超过 maxChunkChars 时，长度切分会在句子粒度上强制断开，与本条
    // 回归测试要验证的"section 合并"逻辑无关，是另一回事）
    const sentences = [
      makeSentence(0, repeatChars('a', 50), 0), // 扉页
      makeSentence(1, repeatChars('b', 50), 1), // 献词
      makeSentence(2, repeatChars('c', 50), 2), // 题记
      ...Array.from({ length: 10 }, (_, i) => makeSentence(3 + i, repeatChars('d', 200), 3)), // 正文 2000 字
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    // 前三个过短 section 应被正文首块吸收（而非合并出一个 150 字的碎块）
    const shortChunk = result.paragraphChunks.find((c) => c.charCount < 300);
    expect(shortChunk).toBeUndefined();
    expect(result.paragraphChunks[0].text.startsWith('a'.repeat(50))).toBe(true);
    assertChunkInvariants(sentences, result);
  });

  it('全部 sectionIndex 为 undefined → 视为单一 section（防御分组）', () => {
    const sentences = [
      makeSentence(0, repeatChars('a', 200)),
      makeSentence(1, repeatChars('b', 200)),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(1);
    assertChunkInvariants(sentences, result);
  });
});

describe('C1 · 结构组感知切分（buildChunksFromSectionedSentences）', () => {
  it('结构组 ≤3000 字、横跨 1500 字长度边界 → 整组落单块，structGroupId 为 null', () => {
    // 单个结构组（如 <ol>），2 个条目各 1000 字 = 2000 字，超过 maxChunkChars(1500)
    // 但不超 maxStructChunkChars(3000)，弹性上限应吞下整组，落成一块。
    const sentences = [
      makeSentence(0, repeatChars('a', 1000), 0, 0, 0),
      makeSentence(1, repeatChars('b', 1000), 0, 0, 1),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(1);
    expect(result.paragraphChunks[0].charCount).toBe(2000);
    expect(result.paragraphChunks[0].structGroupId).toBeNull();
    assertChunkInvariants(sentences, result);
  });

  it('结构组 >3000 字 → 切在 structItemIndex 边界，产出的多块共享同一 structGroupId', () => {
    // 4 个条目各 1000 字 = 4000 字，超过 maxStructChunkChars(3000)，必须切；
    // 切点应落在条目边界（不把一条 li 切成两半）。
    const sentences = [
      makeSentence(0, repeatChars('a', 1000), 0, 0, 0),
      makeSentence(1, repeatChars('b', 1000), 0, 0, 1),
      makeSentence(2, repeatChars('c', 1000), 0, 0, 2),
      makeSentence(3, repeatChars('d', 1000), 0, 0, 3),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks.length).toBeGreaterThanOrEqual(2);
    // 每块字数都是 1000 的整数倍（切点落在条目边界，未把一条条目劈成两半）
    for (const chunk of result.paragraphChunks) {
      expect(chunk.charCount % 1000).toBe(0);
    }
    // 被切进多个 chunk 的结构组，各块共享同一非空 structGroupId
    const groupIds = new Set(result.paragraphChunks.map((c) => c.structGroupId));
    expect(groupIds.size).toBe(1);
    expect([...groupIds][0]).toBe('cc_book1_000_g0');
    assertChunkInvariants(sentences, result);
  });

  it('组前预判：batch 半满 + 组即将超限 → 先收块，而非把结构组也塞进当前 batch', () => {
    // 前置散文 1000 字（非结构组），紧接一个 800 字的小结构组：
    // 1000 + 800 = 1800 > maxChunkChars(1500) 且 800 ≤ maxStructChunkChars(3000)
    // → 应先收掉前置散文块，让结构组从新块开头装起（而不是先超限再切）。
    const sentences = [
      makeSentence(0, repeatChars('p', 1000), 0),
      makeSentence(1, repeatChars('x', 400), 0, 0, 0),
      makeSentence(2, repeatChars('y', 400), 0, 0, 1),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(2);
    expect(result.paragraphChunks[0].charCount).toBe(1000);
    expect(result.paragraphChunks[0].text).toBe(repeatChars('p', 1000));
    expect(result.paragraphChunks[1].charCount).toBe(800);
    expect(result.paragraphChunks[1].structGroupId).toBeNull(); // 整组落单块
    assertChunkInvariants(sentences, result);
  });

  it('无结构信息的句子 → 行为与现状完全一致（回归保护），structGroupId 恒 null', () => {
    // 与既有「组内超 1500 字按长度边界切分」用例同款输入，验证 C1 改动未影响无结构信息路径
    const sentences = [
      makeSentence(0, repeatChars('a', 1000), 0),
      makeSentence(1, repeatChars('b', 1000), 0),
      makeSentence(2, repeatChars('c', 1000), 0),
    ];
    const result = buildChunksFromSectionedSentences(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(3);
    for (const chunk of result.paragraphChunks) {
      expect(chunk.charCount).toBeLessThanOrEqual(CHUNK_CONFIG.maxChunkChars);
      expect(chunk.structGroupId).toBeNull();
    }
    assertChunkInvariants(sentences, result);
  });
});

describe('buildParagraphChunks / buildParagraphChunksFromText 防御回退', () => {
  it('句子完全无 sectionIndex 时走 buildFallbackChunk（不做尾块合并）', () => {
    const doc = document.implementation.createHTMLDocument('t');
    // 刻意构造：fallback 路径不做「尾块 <300 并入前块」的合并优化，
    // 与 buildChunksFromSectionedSentences 的行为形成对照。
    const sentences: Sentence[] = [
      makeSentence(0, repeatChars('a', 1400)),
      makeSentence(1, repeatChars('b', 200)),
    ];
    // sectionIndex 全部未设置 → hasSectionInfo 为 false → 触发 fallback
    const result = buildParagraphChunks(doc, sentences, 'book1', 'cc_book1_000');

    // fallback 路径按 maxChunkChars 严格切分，不合并短尾块
    expect(result.paragraphChunks).toHaveLength(2);
    expect(result.paragraphChunks[0].charCount).toBe(1400);
    expect(result.paragraphChunks[1].charCount).toBe(200);
  });

  it('buildParagraphChunksFromText 同样在无 sectionIndex 时回退到 fallback', () => {
    const sentences: Sentence[] = [
      makeSentence(0, repeatChars('a', 1400)),
      makeSentence(1, repeatChars('b', 200)),
    ];
    const result = buildParagraphChunksFromText(sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(2);
    expect(result.paragraphChunks[0].charCount).toBe(1400);
    expect(result.paragraphChunks[1].charCount).toBe(200);
  });

  it('带 sectionIndex 时 buildParagraphChunks 走 section-aware 分块（有尾块合并）', () => {
    const doc = document.implementation.createHTMLDocument('t');
    const sentences: Sentence[] = [
      makeSentence(0, repeatChars('a', 1400), 0),
      makeSentence(1, repeatChars('b', 200), 0),
    ];
    const result = buildParagraphChunks(doc, sentences, 'book1', 'cc_book1_000');

    expect(result.paragraphChunks).toHaveLength(1);
    expect(result.paragraphChunks[0].charCount).toBe(1600);
  });
});

describe('isTextHeadingLine 白名单', () => {
  const positives = [
    '# 标题',
    '第三章 巨变',
    '1.2 方法',
    '1.准备',
    '一、背景',
    '三、总结',
    '（三）总结',
    'Chapter 12',
    'CHAPTER TWELVE',
  ];

  const negatives = [
    '他点了点头',
    '图 3-2 增长曲线',
    '好的谢谢你',
    '嗯。',
    '第三章。',
    // code review #9：数字开头 + 空格间隔的普通陈述句/步骤说明，不应误判为编号标题
    '1 准备材料',
    '12 月的销售额上涨了不少',
    '5 分钟后取出',
  ];

  it.each(positives)('命中: %s', (line) => {
    expect(isTextHeadingLine(line)).toBe(true);
  });

  it.each(negatives)('不命中: %s', (line) => {
    expect(isTextHeadingLine(line)).toBe(false);
  });
});

describe('C1 · isTextListItemLine 白名单', () => {
  const positives = ['1. 准备材料', '1、背景', '1) 结论', '① 第一项', '- 条目一', '• 条目二', '* 条目三'];

  const negatives = [
    '2026年的销售', // 数字开头但非列表编号（无分隔符）
    '-3.5度',       // 负号开头的普通陈述句，无空白
    '他点了点头',
    '1.准备',       // 数字编号无空白，属标题白名单而非列表条目
  ];

  it.each(positives)('命中: %s', (line) => {
    expect(isTextListItemLine(line)).toBe(true);
  });

  it.each(negatives)('不命中: %s', (line) => {
    expect(isTextListItemLine(line)).toBe(false);
  });
});
