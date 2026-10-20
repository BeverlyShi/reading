// @vitest-environment node
/**
 * transcriptIndexService.test.ts — BEV-218③ 转写并入分块/向量管线（纯构造）回归。
 * 校验合成时间码 cfi 与分块/句对应，保证检索命中块=阅读看到的块、引用能还原时间。
 */
import { describe, it, expect } from 'vitest';
import { buildTranscriptChunks } from '../transcriptIndexService';
import type { TranscriptSegmentInput } from '../transcriptReadService';

const seg = (idx: number, startMs: number, endMs: number, text: string, paragraph: number | null = null, cleanText: string | null = null): TranscriptSegmentInput =>
  ({ idx, startMs, endMs, text, paragraph, cleanText });

describe('buildTranscriptChunks · 转写 → 分块/句（合成时间码）', () => {
  it('chapter_chunk 固定 transcript href + 合成时间码区间', () => {
    const { chapterChunk } = buildTranscriptChunks('bk1', '学习', [seg(0, 0, 1000, 'A'), seg(1, 1000, 3000, 'B')], 999);
    expect(chapterChunk).toMatchObject({ id: 'bk1:transcript', chapterHref: 'transcript', chapterTitle: '学习', cfiStart: 't:0', cfiEnd: 't:3000' });
  });

  it('按 paragraph 归并成块，cfiStart/End 是 t:<ms>', () => {
    const { paragraphChunks } = buildTranscriptChunks('bk1', 'v', [
      seg(0, 0, 1000, '大家好', 0, '大家好，'),
      seg(1, 1000, 2500, '开始', 0, '开始。'),
      seg(2, 2500, 4000, '第一点', 1),
    ], 999);
    expect(paragraphChunks).toHaveLength(2);
    expect(paragraphChunks[0]).toMatchObject({ id: 'bk1:transcript:p0', text: '大家好，开始。', cfiStart: 't:0', cfiEnd: 't:2500', seq: 0 });
    expect(paragraphChunks[1]).toMatchObject({ id: 'bk1:transcript:p1', text: '第一点', cfiStart: 't:2500', cfiEnd: 't:4000', seq: 1 });
  });

  it('每句 cfiRange=t:<start>-<end>，挂回所属 chunk', () => {
    const { sentences } = buildTranscriptChunks('bk1', 'v', [seg(0, 0, 1000, 'A', 0), seg(1, 1000, 2000, 'B', 0)], 999);
    expect(sentences[0]).toMatchObject({ id: 'bk1:s0', chapterHref: 'transcript', ordinal: 0, cfiRange: 't:0-1000', chunkId: 'bk1:transcript:p0', seqInChunk: 0 });
    expect(sentences[1]).toMatchObject({ ordinal: 1, cfiRange: 't:1000-2000', chunkId: 'bk1:transcript:p0', seqInChunk: 1 });
  });

  it('空段 → 空块/句，chapter cfi 为 null', () => {
    const r = buildTranscriptChunks('bk1', 'v', [], 999);
    expect(r.paragraphChunks).toEqual([]);
    expect(r.sentences).toEqual([]);
    expect(r.chapterChunk.cfiStart).toBeNull();
  });

  it('超字数上限的大段落 → 在句子边界拆成多块，每块 ≤1500 且各带时间码', () => {
    const big = 'x'.repeat(900); // 单句 900 字，同段两句即 1800 > 1500
    const { paragraphChunks, sentences } = buildTranscriptChunks('bk1', 'v', [
      seg(0, 0, 1000, big, 0),
      seg(1, 1000, 2000, big, 0),
      seg(2, 2000, 3000, big, 0),
    ], 999);
    expect(paragraphChunks.length).toBeGreaterThanOrEqual(2);
    for (const c of paragraphChunks) expect(c.charCount).toBeLessThanOrEqual(1500);
    // 拆出的块时间码接续：首块从 t:0 起，末块到 t:3000 止
    expect(paragraphChunks[0].cfiStart).toBe('t:0');
    expect(paragraphChunks[paragraphChunks.length - 1].cfiEnd).toBe('t:3000');
    // 每句仍挂回各自所属块，句序不丢
    expect(sentences).toHaveLength(3);
    expect(new Set(sentences.map(s => s.chunkId)).size).toBe(paragraphChunks.length);
  });
});
