/**
 * sentenceExtractor 单元测试
 * 覆盖 BEV-368 事故修复：
 * - 小数点保护：`10.5亿。` 类句点不作句界
 * - 短句不丢弃：低于 MIN_SENTENCE_LEN 的片段并入相邻句
 * - DOM 路径与纯文本路径行为一致
 * - chunk 拼接不丢字的不变量（用事故原文片段做 fixture）
 */

import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { extractSentencesFromItem, extractSentencesFromText } from '../src/services/sentenceExtractor';
import { buildParagraphChunksFromText } from '../src/services/chunkingService';

// ── 测试辅助 ─────────────────────────────────────────────────────────────────

function makeFakeItem(html: string): { document: Document; cfiFromRange: (r: Range) => string } {
  const doc = new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`).window.document;
  return {
    document: doc,
    cfiFromRange: () => 'epubcfi(/fake-range)',
  };
}

function joinSentences(sentences: { text: string }[]): string {
  return sentences.map((s) => s.text).join('');
}

// ── 事故原文片段 ─────────────────────────────────────────────────────────────

const ACCIDENT_FRAGMENT =
  '公司发布公告称，本次战略合作订单约10.5亿。派克新材是行业内领先的精密锻造企业，此次交易对公司未来业绩增长意义重大。';

describe('extractSentencesFromText：小数点保护', () => {
  it('订单约10.5亿。派克新材 —— 小数点不作句界，拼接无丢字', () => {
    const sentences = extractSentencesFromText(ACCIDENT_FRAGMENT, 'book1', 'ch1', 'article');
    const combined = joinSentences(sentences);
    expect(combined).toContain('订单约10.5亿');
    expect(combined).not.toContain('订单约10.派克新材'); // 旧 bug 的错误切分特征
    // 不变量：拼接后原文所有字符均出现（不含首尾清洗类差异）
    for (const ch of ACCIDENT_FRAGMENT) {
      if (ch.trim() === '') continue;
      expect(combined.includes(ch)).toBe(true);
    }
  });

  it('->3.2TB/s 同型：数字.数字 不被当句子终止符', () => {
    const text = '本次升级后接口带宽从2TB/s ->3.2TB/s，提升近六成，达到行业领先水平。';
    const sentences = extractSentencesFromText(text, 'book1', 'ch1', 'article');
    const combined = joinSentences(sentences);
    expect(combined).toContain('->3.2TB/s');
    // 小数点未被保护时会切出一个只含 "2TB/s" 的短句并被丢弃——用整句是否完整拼接来验证
    expect(combined).toContain('提升近六成，达到行业领先水平');
  });

  it('12.5%，全行业 同型：百分比小数点不被当句子终止符', () => {
    const text = '本季度营收同比增长12.5%，全行业为之振奋，估值中枢显著上移。';
    const sentences = extractSentencesFromText(text, 'book1', 'ch1', 'article');
    const combined = joinSentences(sentences);
    expect(combined).toContain('增长12.5%');
  });
});

describe('extractSentencesFromText：短句合并（不丢弃）', () => {
  it('短句并入前一句：结尾极短片段不再被 continue 丢弃', () => {
    const text = '这是一句用来测试短句合并逻辑的完整长句子。ok。';
    const sentences = extractSentencesFromText(text, 'book1', 'ch1', 'article');
    const combined = joinSentences(sentences);
    expect(combined).toContain('ok');
    expect(combined).toContain('完整长句子');
  });

  it('短句并入后一句：开头没有前一句可并时向后合并', () => {
    const text = '很好。这是用来验证短句在没有前一句时应当并入后一句的较长完整句子。';
    const sentences = extractSentencesFromText(text, 'book1', 'ch1', 'article');
    const combined = joinSentences(sentences);
    expect(combined).toContain('很好');
    expect(combined).toContain('较长完整句子');
  });
});

describe('DOM 路径与纯文本路径行为一致', () => {
  it('同一小数点场景下，DOM 路径与纯文本路径拼接结果一致', () => {
    const item = makeFakeItem(`<p>${ACCIDENT_FRAGMENT}</p>`);
    const domSentences = extractSentencesFromItem(item, 'book1', 'ch1.xhtml');
    const textSentences = extractSentencesFromText(ACCIDENT_FRAGMENT, 'book1', 'ch1', 'article');

    const domCombined = joinSentences(domSentences);
    const textCombined = joinSentences(textSentences);

    expect(domCombined).toBe(textCombined);
    expect(domCombined).toContain('订单约10.5亿');
  });

  it('DOM 路径同样不丢弃短句', () => {
    const item = makeFakeItem('<p>这是一句用来测试短句合并逻辑的完整长句子。ok。</p>');
    const sentences = extractSentencesFromItem(item, 'book1', 'ch1.xhtml');
    const combined = joinSentences(sentences);
    expect(combined).toContain('ok');
  });
});

describe('chunk 拼接不丢字的不变量（事故原文片段 fixture）', () => {
  it('全流程 extractSentencesFromText → buildParagraphChunksFromText 拼接后无中间缺字', () => {
    const sentences = extractSentencesFromText(ACCIDENT_FRAGMENT, 'book1', 'ch1', 'article');
    const { paragraphChunks } = buildParagraphChunksFromText(sentences, 'book1', 'cc_book1_000', ACCIDENT_FRAGMENT);
    const combined = paragraphChunks.map((c) => c.text).join('');

    expect(combined).toContain('订单约10.5亿');
    expect(combined).toContain('派克新材');
    expect(combined).toContain('此次交易对公司未来业绩增长意义重大');
    // 逐字覆盖检查（允许首尾清洗类差异，不允许中间缺字）
    for (const ch of ACCIDENT_FRAGMENT) {
      if (ch.trim() === '') continue;
      expect(combined.includes(ch)).toBe(true);
    }
  });
});
