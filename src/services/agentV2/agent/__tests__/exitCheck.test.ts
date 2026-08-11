/**
 * exitCheck.test.ts — 出口引用软校验：零引用 / 非法别名 / 逐字对照命中与失配（硬切阶段 3）
 */
import { describe, it, expect } from 'vitest';

import { checkAnswerCitations } from '../exitCheck';
import type { AgentEvidence } from '../types';

function bookEvidence(alias: string, text: string): AgentEvidence {
  return {
    alias,
    candidateRef: `cand_${alias}`,
    sourceType: 'book',
    snippet: text.slice(0, 10),
    sourceFacts: { text },
  };
}

function webEvidence(alias: string, snippet: string): AgentEvidence {
  return { alias, candidateRef: `cand_${alias}`, sourceType: 'web', snippet, sourceFacts: { url: 'https://x' } };
}

describe('checkAnswerCitations', () => {
  it('没有任何引用时打 zeroCitation', () => {
    const result = checkAnswerCitations('书里没有提到这件事。', [bookEvidence('src_1', '随便一段原文内容')]);
    expect(result).toEqual({
      citedAliases: [],
      zeroCitation: true,
      invalidIds: [],
      mismatchedAliases: [],
    });
  });

  it('引用证据表里不存在的别名时记入 invalidIds，不判 mismatch', () => {
    const result = checkAnswerCitations('他把牛牵回了家[[cite:src_9]]。', [bookEvidence('src_1', '福贵把那头老牛牵回了家里')]);
    expect(result.citedAliases).toEqual(['src_9']);
    expect(result.invalidIds).toEqual(['src_9']);
    expect(result.mismatchedAliases).toEqual([]);
  });

  it('待验句在书内整段原文里逐字命中则通过', () => {
    const evidence = [bookEvidence('src_1', '前略。福贵把那头老牛牵回了家里并取名叫福贵。后略。')];
    const result = checkAnswerCitations('福贵把那头老牛牵回了家里并取名叫福贵[[cite:src_1]]。', evidence);
    expect(result.mismatchedAliases).toEqual([]);
    expect(result.citedAliases).toEqual(['src_1']);
    expect(result.zeroCitation).toBe(false);
  });

  it('语料里没有这句话则打 mismatch（不拦截、答案不动）', () => {
    const evidence = [bookEvidence('src_1', '这段原文讲的完全是另一件事情，与下面那句无关。')];
    const answer = '书中说主角在春天离开了故乡去往北方的城市[[cite:src_1]]。';
    const result = checkAnswerCitations(answer, evidence);
    expect(result.mismatchedAliases).toEqual(['src_1']);
    expect(result.citedAliases).toEqual(['src_1']);
  });

  it('待验句只取上一个句读边界之后的文本：前一句命中救不了后一句', () => {
    const evidence = [bookEvidence('src_1', '福贵把那头老牛牵回了家里并取名叫福贵。')];
    const answer = '福贵把那头老牛牵回了家里并取名叫福贵。因此可以说他晚年的生活其实相当富足安逸[[cite:src_1]]。';
    expect(checkAnswerCitations(answer, evidence).mismatchedAliases).toEqual(['src_1']);
  });

  it('上一个 cite 标记之后即新句起点：前一句命中不会带过后一句', () => {
    const evidence = [
      bookEvidence('src_1', '福贵把那头老牛牵回了家里并取名叫福贵。'),
      bookEvidence('src_2', '这段材料讲的是完全不相干的另外一件事情。'),
    ];
    const answer = '福贵把那头老牛牵回了家里并取名叫福贵[[cite:src_1]]，随后他在城里遇到了当年的赌友并输光了所有的钱[[cite:src_2]]。';
    const result = checkAnswerCitations(answer, evidence);
    expect(result.mismatchedAliases).toEqual(['src_2']);
  });

  it('待验句太短（归一化后不足 16 字）时验不了也不打 mismatch', () => {
    const evidence = [webEvidence('src_1', '完全不相干的一段网页摘要内容。')];
    expect(checkAnswerCitations('是的[[cite:src_1]]。', evidence).mismatchedAliases).toEqual([]);
  });

  it('web 证据用 snippet 当语料；空白差异不影响命中', () => {
    const evidence = [webEvidence('src_1', 'Tesla closed at 300 dollars on Friday.')];
    const answer = 'Tesla closed  at 300 dollars on Friday[[cite:src_1]].';
    expect(checkAnswerCitations(answer, evidence).mismatchedAliases).toEqual([]);
  });

  it('同一别名多次出现只记一次', () => {
    const evidence = [bookEvidence('src_1', '这段材料讲的是完全不相干的另外一件事情。')];
    const answer = '这是一句足够长的与语料无关的陈述句[[cite:src_1]]。这是另一句同样够长的无关陈述[[cite:src_1]]。';
    const result = checkAnswerCitations(answer, evidence);
    expect(result.citedAliases).toEqual(['src_1']);
    expect(result.mismatchedAliases).toEqual(['src_1']);
  });
});
