// @vitest-environment node
/**
 * searchBooksExcerpt.test.ts — 候选摘录的逐名次预算 + 保守句子边界回退。
 *
 * 回归来源是一次真实事故：命中 chunk 全长 989 字，定义句在第 599 字、症状句在第 718 字，
 * 固定 `slice(0, 800)` 正好把症状句切成半句（`difficulty fal`），模型据此认定证据不完整，
 * 又空转了三轮。同一次任务里，标准答案实际落在交付第 4 名的候选（1196 字，锚点在第
 * 539/739 字）——所以尾部名次的额度也不能压到 800 以下。
 */
import { describe, it, expect } from 'vitest';
import { excerptForRank, searchBooks } from '../searchBooks';
import type { SemanticSearchHit } from '../../semanticSearchService';

/** 造一段指定长度的文本，并在给定的 1-based 结束位置放句号。 */
function textWithSentenceEnds(length: number, sentenceEndsAt: number[] = []): string {
  const chars = new Array<string>(length).fill('a');
  for (const end of sentenceEndsAt) chars[end - 1] = '.';
  return chars.join('');
}

describe('excerptForRank', () => {
  it('真实事故：989 字的 chunk 在首位整段交付，不再被 800 切掉结论', () => {
    const chunk = textWithSentenceEnds(989, [598, 717, 989]);

    expect(excerptForRank(chunk, 0)).toBe(chunk);
    expect(excerptForRank(chunk, 0)).toHaveLength(989);
  });

  it('尾部名次仍保留不低于改动前的额度——标准答案落在第 4 名时不会被切掉', () => {
    // 真实形状：1196 字，锚点结束于第 787 字，交付名次 3（第 4 条）。
    const chunk = textWithSentenceEnds(1196, [650, 1196]);
    const excerpt = excerptForRank(chunk, 3);

    expect(excerpt.length).toBeGreaterThanOrEqual(787);
  });

  it('句子边界回退是保守的：代价过大时宁可切在句中', () => {
    // 预算 900，窗口内唯一句号在第 650 字（低于 90% 保留线 810），回退会白丢 250 字。
    const chunk = textWithSentenceEnds(1200, [650]);

    expect(excerptForRank(chunk, 3)).toHaveLength(900);
  });

  it('句子边界离预算很近时才回退', () => {
    const chunk = textWithSentenceEnds(1200, [650, 880]);

    expect(excerptForRank(chunk, 3)).toHaveLength(880);
  });

  it('单候选不借额外 slack：略超预算也必须守住本名次上限', () => {
    expect(excerptForRank(textWithSentenceEnds(1030), 3)).toHaveLength(900);
  });

  it('名次越靠前额度越大，超出预算表长度时按末位额度兜底', () => {
    const chunk = textWithSentenceEnds(3000);

    expect(excerptForRank(chunk, 0)).toHaveLength(1400);
    expect(excerptForRank(chunk, 1)).toHaveLength(1000);
    expect(excerptForRank(chunk, 5)).toHaveLength(900);
    expect(excerptForRank(chunk, 99)).toHaveLength(900);
  });

  it('S04 回归：query 命中的 neuroinflammation 机制句完整交付，不在 disrupting 后腰斩', () => {
    const prefix = `${'Earlier background does not answer the mechanism. '.repeat(21)}\n`;
    const answer = 'A Busy Brain is caused by neuroinflammation disrupting the signaling pathways that regulate attention and energy.';
    const chunk = `${prefix}${answer} More unrelated discussion follows. ${'z'.repeat(300)}`;

    const excerpt = excerptForRank(chunk, 3, 'physiological mechanism neuroinflammation disrupting attention');

    expect(excerpt).toContain(answer);
    expect(excerpt).not.toMatch(/neuroinflammation disrupting$/);
    expect(excerpt.length).toBeLessThanOrEqual(900);
  });

  it('咖啡/酒精回归：命中模式名称时连同下一句的问题解释一起完整交付', () => {
    const prefix = `${'General discussion about a busy lifestyle. '.repeat(22)}\n`;
    const label = 'The book calls this the stimulant-sedative cycle.';
    const explanation = 'The problem is that caffeine and alcohol keep overriding the body’s natural signals instead of restoring its ability to regulate energy and sleep.';
    const chunk = `${prefix}${label} ${explanation} ${'Later material. '.repeat(30)}`;

    const excerpt = excerptForRank(chunk, 3, 'stimulant sedative cycle caffeine alcohol problem');

    expect(excerpt).toContain(label);
    expect(excerpt).toContain(explanation);
    expect(excerpt.length).toBeLessThanOrEqual(900);
  });
});

describe('searchBooks 摘录元数据', () => {
  it('同时记录来源长度与摘录长度，trace 不会把先 slice 的结果误报为未截断', async () => {
    const text = textWithSentenceEnds(1600);
    const contextText = 'N'.repeat(350);
    const hit: SemanticSearchHit = {
      chunk: {
        id: 'p1', bookId: 'b1', chapterChunkId: 'cc1', text, contextText,
        charCount: text.length, cfiStart: 'epubcfi(/6/4)', cfiEnd: null, seq: 0, structGroupId: null,
      },
      score: 0.9,
    };
    const [result] = await searchBooks({
      action: { actionId: 'a1', questionId: 'q1', source: 'book', query: 'query' },
      searchableBookIds: ['b1'],
      bookTitles: new Map([['b1', '书名']]),
    }, {
      searchSimilarChunks: async () => [hit],
    });

    expect(result.snippetSourceChars).toBe(1600);
    expect(result.snippet).toHaveLength(1400);
    expect(result.contextNoteSourceChars).toBe(350);
    expect(result.book?.contextNote).toHaveLength(200);
  });
});
