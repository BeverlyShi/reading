/**
 * passageExtract.test.ts — research/passageExtract.ts（BEV-373）
 */
import { describe, it, expect } from 'vitest';
import { extractPassages, hasSubstantivePassage } from '../research/passageExtract';

const RELEVANT_PARAGRAPH = '光合作用是植物利用光能将二氧化碳和水转化为有机物并释放氧气的过程，'
  + '这一过程主要发生在叶绿体中，光合作用效率受光照强度和温度影响很大。';
const IRRELEVANT_PARAGRAPH_A = '这座城市的老城区保留了大量明清时期的建筑，石板路两旁店铺林立，'
  + '每逢周末都会有大量游客前来观光购物，热闹非凡。';
const IRRELEVANT_PARAGRAPH_B = '这道菜的做法并不复杂，先将食材切块焯水，再下锅翻炒调味即可，'
  + '关键是掌握好火候，避免炒糊影响口感。';

function buildContent(paragraphs: string[]): string {
  return paragraphs.join('\n\n');
}

describe('extractPassages', () => {
  it('确定性：同输入两次调用深比较相等', () => {
    const input = {
      content: buildContent([RELEVANT_PARAGRAPH, IRRELEVANT_PARAGRAPH_A, IRRELEVANT_PARAGRAPH_B]),
      resolvedQuestion: '光合作用的过程是什么？',
      query: '光合作用 叶绿体',
    };
    const first = extractPassages(input);
    const second = extractPassages(input);
    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(0);
  });

  it('取 top 2-3：多段相关时不超过 3 段', () => {
    const paragraphs = [
      RELEVANT_PARAGRAPH,
      '光合作用还包括光反应和暗反应两个阶段，光反应发生在类囊体膜上，暗反应发生在基质中。',
      '植物的光合作用速率还受到二氧化碳浓度的显著影响，浓度越高，光合作用通常越旺盛。',
      '光合作用产生的氧气是地球大气中氧气的主要来源，对维持生态平衡至关重要。',
      IRRELEVANT_PARAGRAPH_A,
    ];
    const result = extractPassages({
      content: buildContent(paragraphs),
      resolvedQuestion: '光合作用的过程是什么？',
      query: '光合作用',
    });
    expect(result.length).toBeGreaterThanOrEqual(2);
    expect(result.length).toBeLessThanOrEqual(3);
  });

  it('零相关段落 → 空数组', () => {
    const result = extractPassages({
      content: buildContent([IRRELEVANT_PARAGRAPH_A, IRRELEVANT_PARAGRAPH_B]),
      resolvedQuestion: '光合作用的过程是什么？',
      query: '光合作用 叶绿体',
    });
    expect(result).toEqual([]);
  });

  it('中文 bigram 相关性有效：含目标术语的段落排前', () => {
    const result = extractPassages({
      content: buildContent([IRRELEVANT_PARAGRAPH_A, RELEVANT_PARAGRAPH, IRRELEVANT_PARAGRAPH_B]),
      resolvedQuestion: '光合作用的过程是什么？',
      query: '光合作用',
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].text).toContain('光合作用');
  });

  it('过滤过短段落（多行短块不计入标题线索）', () => {
    // 两行合成一个块（同一段落内换行，非空行分隔），块内多行不作为标题候选；
    // 拼接后文本仍过短，应被过滤，不产生 heading。
    const content = ['光合\n作用', RELEVANT_PARAGRAPH].join('\n\n');
    const result = extractPassages({
      content,
      resolvedQuestion: '光合作用',
      query: '光合作用',
    });
    expect(result.length).toBe(1);
    expect(result[0].text).toBe(RELEVANT_PARAGRAPH);
    expect(result[0].heading).toBeUndefined();
  });

  it('识别短行标题线索，归属给紧随其后的段落', () => {
    const content = ['光合作用简介', RELEVANT_PARAGRAPH].join('\n\n');
    const result = extractPassages({
      content,
      resolvedQuestion: '光合作用',
      query: '光合作用',
    });
    expect(result.length).toBe(1);
    expect(result[0].heading).toBe('光合作用简介');
  });

  it('空 resolvedQuestion 与 query → 空数组（无词面信号可打分）', () => {
    const result = extractPassages({
      content: buildContent([RELEVANT_PARAGRAPH]),
      resolvedQuestion: '',
      query: '',
    });
    expect(result).toEqual([]);
  });

  it('段落文本截到 TRANSCRIPT_RESULT_MAX_CHARS', () => {
    const longParagraph = `光合作用${'很长的正文内容重复填充测试截断行为'.repeat(200)}`;
    const result = extractPassages({
      content: longParagraph,
      resolvedQuestion: '光合作用',
      query: '光合作用',
    });
    expect(result.length).toBe(1);
    expect(result[0].text.length).toBeLessThanOrEqual(2000);
  });
});

describe('hasSubstantivePassage · read_page 质量闸（BEV-378）', () => {
  it('导航菜单样文本（多短行堆叠）→ false', () => {
    const navMenu = [
      '首页', '新闻', '财经', '科技', '体育', '娱乐',
      '关于我们', '联系方式', '隐私政策', '用户协议', '帮助中心', '意见反馈',
    ].join('\n');
    expect(hasSubstantivePassage(navMenu)).toBe(false);
  });

  it('正常正文段落（长度达标、非短行堆叠）→ true', () => {
    expect(hasSubstantivePassage(RELEVANT_PARAGRAPH)).toBe(true);
  });

  it('正文段落夹杂导航短行块 → 仍判 true（只需存在一段像样的正文）', () => {
    const content = buildContent([
      ['首页', '新闻', '财经', '科技', '体育'].join('\n'),
      RELEVANT_PARAGRAPH,
    ]);
    expect(hasSubstantivePassage(content)).toBe(true);
  });

  it('全空内容 → false', () => {
    expect(hasSubstantivePassage('   \n\n  ')).toBe(false);
  });

  it('单行短标题/标语（不构成段落）→ false', () => {
    expect(hasSubstantivePassage('欢迎访问')).toBe(false);
  });
});
