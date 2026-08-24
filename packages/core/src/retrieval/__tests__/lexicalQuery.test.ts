/**
 * lexicalQuery.test.ts — P1-2 第一阶段：自然语义 query → BM25 lexical query 纯函数全分支覆盖
 * （方案见 docs/agent-v2-retrieval-trace-issues-20260806.md §8.8）。
 */
import { describe, it, expect } from 'vitest';
import { deriveLexicalQuery, ENGLISH_LEXICAL_STOPWORDS } from '../lexicalQuery.js';

describe('deriveLexicalQuery', () => {
  it('英文书：移除功能词，保留原始大小写与顺序（方案示例）', () => {
    const result = deriveLexicalQuery('What is Busy Brain definition', 'en');
    expect(result.lexicalQuery).toBe('Busy Brain definition');
    expect(result.rulesApplied).toEqual(['nfkc', 'stopwords_en']);
  });

  it('英文书：大小写不敏感过滤（首词大写的功能词同样被过滤）', () => {
    const result = deriveLexicalQuery('How does this work', 'en');
    expect(result.lexicalQuery).toBe('this work');
  });

  it('英文书：保留否定词 not/no/never/without（不在停用词表内）', () => {
    expect(deriveLexicalQuery('what is not covered', 'en').lexicalQuery).toBe('not covered');
    expect(deriveLexicalQuery('there is no mention of this', 'en').lexicalQuery).toBe('there no mention this');
    expect(deriveLexicalQuery('never discussed in the book', 'en').lexicalQuery).toBe('never discussed book');
    expect(deriveLexicalQuery('without any evidence', 'en').lexicalQuery).toBe('without any evidence');
    for (const negation of ['not', 'no', 'never', 'without']) {
      expect(ENGLISH_LEXICAL_STOPWORDS.has(negation)).toBe(false);
    }
  });

  it('英文书：全部 token 被滤空时返回 null（跳过 BM25，只走向量）', () => {
    const result = deriveLexicalQuery('What is the of', 'en');
    expect(result.lexicalQuery).toBeNull();
    expect(result.rulesApplied).toEqual(['nfkc', 'stopwords_en']);
  });

  it('英文书：多余标点折叠不影响词表过滤', () => {
    const result = deriveLexicalQuery('What is the definition, exactly?', 'en');
    expect(result.lexicalQuery).toBe('definition exactly');
  });

  it('英文书：NFKC 归一（全角字符折叠为半角后再过滤）', () => {
    // "Ｗｈａｔ　ｉｓ　Ｂｕｓｙ　Ｂｒａｉｎ" 全角字母 + 全角空格，NFKC 后应归一为半角
    const result = deriveLexicalQuery('Ｗｈａｔ　ｉｓ　Ｂｕｓｙ　Ｂｒａｉｎ', 'en');
    expect(result.lexicalQuery).toBe('Busy Brain');
  });

  it('中文书：原文原样返回，不套英文规则', () => {
    const result = deriveLexicalQuery('什么是忙碌的大脑', 'zh');
    expect(result.lexicalQuery).toBe('什么是忙碌的大脑');
    expect(result.rulesApplied).toEqual([]);
  });

  it('未知语言（null）：原文原样返回', () => {
    const result = deriveLexicalQuery('What is the definition', null);
    expect(result.lexicalQuery).toBe('What is the definition');
    expect(result.rulesApplied).toEqual([]);
  });

  it('未知语言（undefined）：原文原样返回', () => {
    const result = deriveLexicalQuery('What is the definition', undefined);
    expect(result.lexicalQuery).toBe('What is the definition');
    expect(result.rulesApplied).toEqual([]);
  });

  it('中文书传入英文 query 时同样原样返回（语言路由只看 bookLanguage，不看 query 语言）', () => {
    const result = deriveLexicalQuery('what is this', 'zh');
    expect(result.lexicalQuery).toBe('what is this');
    expect(result.rulesApplied).toEqual([]);
  });

  it('空白输入：无论语言均返回 null', () => {
    expect(deriveLexicalQuery('   ', 'en').lexicalQuery).toBeNull();
    expect(deriveLexicalQuery('', 'zh').lexicalQuery).toBeNull();
  });
});
