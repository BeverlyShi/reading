/**
 * chunkingService 单元测试
 * 覆盖：detectSections 边界检测 + buildParagraphChunks 分块逻辑
 */

import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { detectSections, buildParagraphChunks, CHUNK_CONFIG } from '../src/services/chunkingService';
import type { Sentence } from '../src/types/mindmap';

// ── 测试辅助 ─────────────────────────────────────────────────────────────────

function makeDoc(html: string): Document {
  return new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`).window.document;
}

function makeSentence(ordinal: number, text: string): Sentence {
  return {
    id: `s${ordinal}`,
    bookId: 'test-book',
    chapterHref: 'ch1.xhtml',
    ordinal,
    text,
    cfiRange: `cfi/${ordinal}`,
    createdAt: Date.now(),
    chunkId: null,
    seqInChunk: null,
  };
}

function makeSentences(texts: string[]): Sentence[] {
  return texts.map((t, i) => makeSentence(i, t));
}

// ── detectSections ───────────────────────────────────────────────────────────

describe('detectSections', () => {
  it('空 body 返回单 section', () => {
    const doc = makeDoc('');
    const s = detectSections(doc, 10);
    expect(s).toHaveLength(1);
    expect(s[0].endOrdinal).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('无 h2/h3 返回单 section', () => {
    const doc = makeDoc('<p>段落一</p><p>段落二</p>');
    const s = detectSections(doc, 10);
    expect(s).toHaveLength(1);
    expect(s[0].endOrdinal).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('单个 h2 产生两个 section', () => {
    const doc = makeDoc('<p>引言文字</p><h2>第一章</h2><p>正文内容在这里</p>');
    const s = detectSections(doc, 100);
    expect(s).toHaveLength(2);
    expect(s[0].endOrdinal).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(s[1].endOrdinal).toBe(Number.MAX_SAFE_INTEGER);
    expect(s[0].charCount).toBeGreaterThan(0);
    expect(s[1].charCount).toBeGreaterThan(0);
  });

  it('多个 h2/h3 产生多个 section', () => {
    const doc = makeDoc('<h2>A</h2><p>a</p><h3>B</h3><p>b</p><h2>C</h2><p>c</p>');
    const s = detectSections(doc, 100);
    expect(s.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < s.length - 1; i++) {
      expect(s[i].endOrdinal).toBeLessThan(Number.MAX_SAFE_INTEGER);
    }
    expect(s[s.length - 1].endOrdinal).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('嵌套 h2 在 div 内被识别', () => {
    const doc = makeDoc('<div><p>前言</p><h2>嵌套标题</h2><p>正文</p></div>');
    const s = detectSections(doc, 100);
    expect(s).toHaveLength(2);
    expect(s[0].endOrdinal).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(s[1].endOrdinal).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('章节以 h2 开头不产生幽灵 section', () => {
    const doc = makeDoc('<h2>开篇标题</h2><p>后续内容</p>');
    const s = detectSections(doc, 100);
    for (const sec of s) {
      expect(sec.charCount).toBeGreaterThan(0);
    }
  });

  it('endOrdinal 严格递增不碰撞', () => {
    const doc = makeDoc('<h2>1</h2><p>a</p><h2>2</h2><p>b</p><h2>3</h2><p>c</p>');
    const s = detectSections(doc, 10);
    for (let i = 0; i < s.length - 1; i++) {
      expect(s[i].endOrdinal).toBeLessThan(s[i + 1].endOrdinal);
    }
  });

  it('endOrdinal 落在 0~totalSentences 范围', () => {
    const N = 200;
    const doc = makeDoc('<h2>A</h2><p>aaa</p><h2>B</h2><p>bbb</p>');
    const s = detectSections(doc, N);
    for (let i = 0; i < s.length - 1; i++) {
      expect(s[i].endOrdinal).toBeGreaterThan(0);
      expect(s[i].endOrdinal).toBeLessThanOrEqual(N);
    }
  });
});

// ── buildParagraphChunks ─────────────────────────────────────────────────────

describe('buildParagraphChunks', () => {
  it('空句子列表返回空 chunk', () => {
    const doc = makeDoc('<p>段落</p>');
    const sentences = makeSentences([]);
    const { paragraphChunks, annotatedSentences } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    // 无句子时 fallback 返回空 chunks 和空 annotatedSentences
    expect(paragraphChunks).toHaveLength(0);
    expect(annotatedSentences).toHaveLength(0);
  });

  it('无 body 返回 fallback', () => {
    const doc = new JSDOM('<!DOCTYPE html><html></html>').window.document;
    const sentences = makeSentences(['一句测试。']);
    const { paragraphChunks } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    expect(paragraphChunks).toHaveLength(1);
  });

  it('单 section 不超 1500 字产生一个 chunk', () => {
    const doc = makeDoc('<p>短段落。</p>');
    const sentences = makeSentences(['第一句话。', '第二句话。']);
    const { paragraphChunks, annotatedSentences } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    expect(paragraphChunks).toHaveLength(1);
    const backfilled = annotatedSentences.filter((s) => s.chunkId !== null);
    expect(backfilled).toHaveLength(sentences.length);
  });

  it('单 section 超 1500 字产生多个 chunk', () => {
    const longText = '嗯'.repeat(CHUNK_CONFIG.maxChunkChars + 100) + '。';
    const doc = makeDoc(`<p>${longText}</p>`);
    const sentences = makeSentences([
      '嗯'.repeat(800) + '。',
      '嗯'.repeat(800) + '。',
    ]);
    const { paragraphChunks } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    expect(paragraphChunks.length).toBeGreaterThan(1);
  });

  it('两个 section 句子正确分配', () => {
    const doc = makeDoc('<p>前。</p><h2>分割线</h2><p>后。</p>');
    const sentences = makeSentences(['句子一。', '句子二。', '句子三。', '句子四。']);
    const { paragraphChunks, annotatedSentences } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    expect(paragraphChunks.length).toBeGreaterThanOrEqual(1);
    const backfilled = annotatedSentences.filter((s) => s.chunkId !== null);
    expect(backfilled).toHaveLength(sentences.length);
  });

  it('所有 chunk 的 seq 从 0 递增', () => {
    const longText = '嗯'.repeat(4000) + '。';
    const doc = makeDoc(`<p>${longText}</p>`);
    const sentences = makeSentences(Array.from({ length: 20 }, (_, i) => `句子${i}。`));
    const { paragraphChunks } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    for (let i = 0; i < paragraphChunks.length; i++) {
      expect(paragraphChunks[i].seq).toBe(i);
    }
  });

  it('chunk 文本拼接包含全部句子内容', () => {
    const doc = makeDoc('<p>内容。</p>');
    const sentences = makeSentences(['甲乙丙。', '丁戊己。']);
    const { paragraphChunks } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    const combined = paragraphChunks.map((c) => c.text).join('');
    expect(combined).toContain('甲乙丙');
    expect(combined).toContain('丁戊己');
  });

  it('seqInChunk 在每个 chunk 内从 1 递增（1-based）', () => {
    const doc = makeDoc('<p>内容。</p>');
    const sentences = makeSentences(['句1。', '句2。', '句3。']);
    const { paragraphChunks, annotatedSentences } = buildParagraphChunks(doc, sentences, 'b1', 'c1');
    for (const chunk of paragraphChunks) {
      const chunkSentences = annotatedSentences.filter((s) => s.chunkId === chunk.id);
      chunkSentences.sort((a, b) => (a.seqInChunk ?? 0) - (b.seqInChunk ?? 0));
      for (let i = 0; i < chunkSentences.length; i++) {
        // seqInChunk 是 1-based（buildChunkRecord 中 idx + 1）
        expect(chunkSentences[i].seqInChunk).toBe(i + 1);
      }
    }
  });
});
