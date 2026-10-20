// @vitest-environment node
/**
 * rerankService.test.ts — 精排服务单元测试（BEV-328）
 */

import { describe, it, expect } from 'vitest';
import { judgeWeakHit, parseRerankThresholds, detectQueryLang } from '../rerankService';
import type { RerankThresholds } from '../rerankService';

describe('rerankService', () => {
  describe('judgeWeakHit', () => {
    const t: RerankThresholds = { tHigh: 0.25, tLow: 0.15 };

    it('空数组 → true', () => {
      expect(judgeWeakHit([], t)).toBe(true);
    });

    it('长度 1：只看 top1', () => {
      expect(judgeWeakHit([0.24], t)).toBe(true); // < 0.25
      expect(judgeWeakHit([0.26], t)).toBe(false); // >= 0.25
    });

    it('长度 2：只看 top1', () => {
      expect(judgeWeakHit([0.24, 0.3], t)).toBe(true);
      expect(judgeWeakHit([0.26, 0.1], t)).toBe(false);
    });

    it('长度 ≥3：双条件 (top1 < tHigh AND 均值 < tLow)', () => {
      // top1=0.2（<0.25）+ 均值=0.1（<0.15）→ true
      expect(judgeWeakHit([0.2, 0.05, 0.05], t)).toBe(true);

      // top1=0.2（<0.25）+ 均值=0.2（>0.15）→ false
      expect(judgeWeakHit([0.2, 0.2, 0.2], t)).toBe(false);

      // top1=0.3（>0.25）+ 均值=0.1（<0.15）→ false
      expect(judgeWeakHit([0.3, 0.05, 0.05], t)).toBe(false);

      // top1=0.3（>0.25）+ 均值=0.2（>0.15）→ false
      expect(judgeWeakHit([0.3, 0.2, 0.2], t)).toBe(false);
    });

    it('乱序输入先排序', () => {
      // 输入乱序 [0.1, 0.26, 0.05]，应排成 [0.26, 0.1, 0.05]
      const scores = [0.1, 0.26, 0.05];
      // top1=0.1（<0.25）+ 均值=(0.1+0.26+0.05)/3≈0.137(<0.15）→ true
      expect(judgeWeakHit(scores, t)).toBe(true);
    });
  });

  describe('parseRerankThresholds', () => {
    it('null/undefined → 默认值', () => {
      expect(parseRerankThresholds(null)).toEqual({ tHigh: 0.25, tLow: 0.15 });
      expect(parseRerankThresholds(undefined)).toEqual({ tHigh: 0.25, tLow: 0.15 });
    });

    it('合法 JSON → 解析值', () => {
      const result = parseRerankThresholds('{"tHigh":0.3,"tLow":0.1}');
      expect(result).toEqual({ tHigh: 0.3, tLow: 0.1 });
    });

    it('坏 JSON → 默认值', () => {
      expect(parseRerankThresholds('{"tHigh": invalid}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
      expect(parseRerankThresholds('not json')).toEqual({ tHigh: 0.25, tLow: 0.15 });
    });

    it('缺字段 → 默认值', () => {
      expect(parseRerankThresholds('{"tHigh":0.3}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
      expect(parseRerankThresholds('{"tLow":0.1}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
    });

    it('越界值 (负数/>1) → 默认值', () => {
      expect(parseRerankThresholds('{"tHigh":-0.1,"tLow":0.15}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
      expect(parseRerankThresholds('{"tHigh":1.5,"tLow":0.15}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
      expect(parseRerankThresholds('{"tHigh":0.25,"tLow":2.0}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
    });

    it('字符串值 → 默认值', () => {
      expect(parseRerankThresholds('{"tHigh":"0.25","tLow":0.15}')).toEqual({ tHigh: 0.25, tLow: 0.15 });
    });
  });

  describe('detectQueryLang', () => {
    it('纯中文 → zh', () => {
      expect(detectQueryLang('这是一个测试')).toBe('zh');
      expect(detectQueryLang('中文问题')).toBe('zh');
    });

    it('纯英文 → en', () => {
      expect(detectQueryLang('this is a test')).toBe('en');
      expect(detectQueryLang('English question')).toBe('en');
    });

    it('中英混合按占比判定', () => {
      // 中文 28.6%（2/7）> 20% → zh
      expect(detectQueryLang('你好 world')).toBe('zh');
      // 中文 25%（2/8）> 20% → zh（中文优先）
      expect(detectQueryLang('hello 世界')).toBe('zh');
      // 中文 33%（1/3）> 20% → zh
      expect(detectQueryLang('a 中')).toBe('zh');
      // 中文 0% < 20% 且英文 71%（5/7）> 50% → en
      expect(detectQueryLang('hello 123')).toBe('en');
      // 中文 14%（1/7）< 20% 且英文 28%（2/7）< 50% → other
      expect(detectQueryLang('a b 中')).toBe('other');
    });

    it('空串 → other', () => {
      expect(detectQueryLang('')).toBe('other');
    });

    it('无中文/英文字符 → other', () => {
      expect(detectQueryLang('123 !@#')).toBe('other');
      expect(detectQueryLang('🎉')).toBe('other');
    });
  });
});
