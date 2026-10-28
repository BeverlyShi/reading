// @vitest-environment node
/**
 * transcriptReadService.test.ts — BEV-217 时间块分组回归。
 * groupIntoBlocks 决定阅读面板「按时间块呈现 + 点段跳播」的最小单位。
 */
import { describe, it, expect } from 'vitest';
import { groupIntoBlocks, groupIntoParagraphs, formatTimecode, formatClock, splitTimecodes } from '../transcriptReadService';

const seg = (idx: number, startMs: number, endMs: number, text: string, paragraph: number | null = null, cleanText: string | null = null) =>
  ({ idx, startMs, endMs, text, paragraph, cleanText });

describe('groupIntoBlocks · 时间块分组', () => {
  it('按 paragraph 归并：同段相邻句合一块，startMs=首句、endMs=末句、text 拼接', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, '大家好', 0),
      seg(1, 1000, 2500, '今天讲学习', 0),
      seg(2, 2500, 4000, '第一点', 1),
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ startMs: 0, endMs: 2500, text: '大家好今天讲学习', segIdxStart: 0 });
    expect(blocks[1]).toMatchObject({ startMs: 2500, endMs: 4000, text: '第一点', segIdxStart: 2 });
  });

  it('优先用 clean_text（清洗后带标点）', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, '大家好', 0, '大家好，'),
      seg(1, 1000, 2000, '开始吧', 0, '开始吧。'),
    ]);
    expect(blocks[0].text).toBe('大家好，开始吧。');
  });

  it('paragraph 全为 null（未清洗）→ 每句各自成块', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, 'A'),
      seg(1, 1000, 2000, 'B'),
      seg(2, 2000, 3000, 'C'),
    ]);
    expect(blocks).toHaveLength(3);
    expect(blocks.map(b => b.text)).toEqual(['A', 'B', 'C']);
  });

  it('混合：有段号的归并、无段号的独立', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, 'A', 0),
      seg(1, 1000, 2000, 'B', 0),
      seg(2, 2000, 3000, 'C', null),
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('AB');
    expect(blocks[1].text).toBe('C');
  });

  it('空数组 → 空块', () => {
    expect(groupIntoBlocks([])).toEqual([]);
  });
});

describe('groupIntoBlocks · 说话人分段（BEV-250 diarization）', () => {
  const segS = (idx: number, text: string, paragraph: number | null, speakerId: number | null) =>
    ({ idx, startMs: idx * 1000, endMs: idx * 1000 + 900, text, paragraph, cleanText: null, speakerId });

  it('说话人切换处强制断块（即便同一 paragraph）', () => {
    const blocks = groupIntoBlocks([
      segS(0, '你好', 0, 0),
      segS(1, '我先说', 0, 0),
      segS(2, '好的我接着', 0, 1), // 同段但换人 → 必须断块
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ text: '你好我先说', speakerId: 0 });
    expect(blocks[1]).toMatchObject({ text: '好的我接着', speakerId: 1 });
  });

  it('同说话人同段 → 仍合并，块携带 speakerId', () => {
    const blocks = groupIntoBlocks([segS(0, 'A', 0, 1), segS(1, 'B', 0, 1)]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ text: 'AB', speakerId: 1 });
  });

  it('speaker_id 全 null（本地文件链路）→ 退化为原 paragraph 分块，speakerId=null', () => {
    const blocks = groupIntoBlocks([segS(0, 'A', 0, null), segS(1, 'B', 0, null)]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ text: 'AB', speakerId: null });
  });
});

describe('formatTimecode', () => {
  it('毫秒 → mm:ss', () => {
    expect(formatTimecode(0)).toBe('00:00');
    expect(formatTimecode(65_000)).toBe('01:05');
    expect(formatTimecode(3_600_000)).toBe('60:00');
  });
});

describe('groupIntoParagraphs · 阅读页的段（句子保留）', () => {
  const s = (idx: number, speakerId: number | null, paragraph: number | null = null) =>
    ({ idx, startMs: idx * 1000, endMs: idx * 1000 + 900, text: `句${idx}`, paragraph, speakerId });

  it('同一说话人连续的句子合成一段，换人断段', () => {
    const ps = groupIntoParagraphs([s(0, 0), s(1, 0), s(2, 1), s(3, 0)]);
    expect(ps.map(p => [p.speakerId, p.sentences.map(x => x.idx)])).toEqual([[0, [0, 1]], [1, [2]], [0, [3]]]);
    expect(ps[0]).toMatchObject({ startMs: 0, endMs: 1900 });
  });

  it('同一说话人按清洗的自然段再断开', () => {
    const ps = groupIntoParagraphs([s(0, 0, 0), s(1, 0, 0), s(2, 0, 1)]);
    expect(ps.map(p => p.sentences.length)).toEqual([2, 1]);
  });

  it('没说话人：按 paragraph 归段，都没有则一句一段', () => {
    expect(groupIntoParagraphs([s(0, null, 0), s(1, null, 0)]).length).toBe(1);
    expect(groupIntoParagraphs([s(0, null), s(1, null)]).length).toBe(2);
  });
});

describe('formatClock / splitTimecodes', () => {
  it('不足一小时 m:ss，否则 h:mm:ss', () => {
    expect(formatClock(65_000)).toBe('1:05');
    expect(formatClock(3_730_000)).toBe('1:02:10');
  });

  it('简介里的时间点切出来带毫秒，其余原样', () => {
    const pieces = splitTimecodes('04:25 正题，1:02:10 收尾；版本 1.2.3 与 12:345 不算');
    expect(pieces.filter(p => p.ms != null)).toEqual([
      { text: '04:25', ms: 265_000 },
      { text: '1:02:10', ms: 3_730_000 },
    ]);
    expect(pieces.map(p => p.text).join('')).toBe('04:25 正题，1:02:10 收尾；版本 1.2.3 与 12:345 不算');
  });
});
