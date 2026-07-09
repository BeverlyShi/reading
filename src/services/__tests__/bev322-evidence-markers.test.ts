/**
 * BEV-322 S5-③：E 编号标记引用链路测试
 */

import { describe, it, expect } from 'vitest';
import {
  evidenceMarkerRegExp,
  parseEvidenceMarkers,
} from '../aiChatService';
import { stripCitationMarkers } from '../aiChatHistory';

describe('BEV-322 E 标记:', () => {
  describe('evidenceMarkerRegExp', () => {
    it('匹配基础 [E3] 形式', () => {
      const re = evidenceMarkerRegExp();
      const result = '[E3]'.match(re);
      expect(result).toBeTruthy();
      expect(result?.[0]).toBe('[E3]');
    });

    it('匹配带空白 [E 3] 形式', () => {
      const re = evidenceMarkerRegExp();
      const result = '[E 3]'.match(re);
      expect(result).toBeTruthy();
      expect(result?.[0]).toBe('[E 3]');
    });

    it('匹配多个标记', () => {
      const re = evidenceMarkerRegExp();
      const text = '文本[E1]另一段[E2]最后[E3]';
      const matches = [...text.matchAll(re)];
      expect(matches).toHaveLength(3);
      expect(matches[0][1]).toBe('1');
      expect(matches[1][1]).toBe('2');
      expect(matches[2][1]).toBe('3');
    });
  });

  describe('parseEvidenceMarkers', () => {
    it('无标记返回空', () => {
      expect(parseEvidenceMarkers('普通文本没有引用。')).toEqual([]);
    });

    it('提取单个 E 编号', () => {
      const result = parseEvidenceMarkers('根据[E5]所述，...');
      expect(result).toEqual([5]);
    });

    it('提取多个 E 编号按顺序', () => {
      const result = parseEvidenceMarkers('[E1]...[E2]...[E3]');
      expect(result).toEqual([1, 2, 3]);
    });

    it('去重重复 E 编号', () => {
      const result = parseEvidenceMarkers('[E2]...[E1]...[E2]重复');
      expect(result).toEqual([2, 1]); // 保持出现顺序，只去重
    });

    it('[段落 N] 与 [E N] 混排时只取 E', () => {
      const result = parseEvidenceMarkers('[段落1][E2][段落3][E4]');
      expect(result).toEqual([2, 4]);
    });

    it('带空白的 [E N] 也能识别', () => {
      const result = parseEvidenceMarkers('[E 1] [E  2] [ E 3 ]');
      expect(result).toEqual([1, 2, 3]);
    });
  });

  describe('stripCitationMarkers E 路径', () => {
    it('剥除 [E N] 标记', () => {
      const { text, count } = stripCitationMarkers('文本[E5]包含');
      expect(text).toBe('文本包含');
      expect(count).toBe(1);
    });

    it('混合标记都剥除', () => {
      const { text, count } = stripCitationMarkers('[段落1][E2]文本[段落3:"引文"][E4]');
      expect(text).toBe('文本');
      expect(count).toBe(4); // 4 个标记被剥除
    });

    it('归并剥除后的多余空格', () => {
      const { text } = stripCitationMarkers('文  [E1]  本');
      expect(text).toBe('文 本');
    });

    it('不动换行结构', () => {
      const { text } = stripCitationMarkers('行1[E1]\n行2[E2]');
      expect(text).toBe('行1\n行2');
    });
  });
});
