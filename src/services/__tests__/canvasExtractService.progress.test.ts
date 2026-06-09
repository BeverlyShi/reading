/**
 * canvasExtractService.progress.test.ts — 流式抽取进度扫描（BEV-165 首版草图提速）
 *
 * 覆盖 parseExtractProgress：从（可能未收完的）抽取 JSON 文本里扫出已闭合的 title / label。
 *   - 半截字符串（引号未配对）不应被误读 → 流式途中只读到完整字段
 *   - title 一句、label 多个，按出现顺序
 */

import { describe, it, expect } from 'vitest';
import { parseExtractProgress } from '../canvasExtractService';

describe('parseExtractProgress', () => {
  it('空 / 无字段 → 无 title、空 labels', () => {
    expect(parseExtractProgress('')).toEqual({ title: undefined, labels: [] });
    expect(parseExtractProgress('{"nodes":[]}')).toEqual({ title: undefined, labels: [] });
  });

  it('已闭合的 title + 多个 label，按出现顺序', () => {
    const text = '{"title":"均值回归与投资应用","nodes":[{"label":"均值回归"},{"label":"追高与杀跌"}]}';
    expect(parseExtractProgress(text)).toEqual({
      title: '均值回归与投资应用',
      labels: ['均值回归', '追高与杀跌'],
    });
  });

  it('半截 title（引号未配对）→ 不误读', () => {
    // 流式途中："title":" 后面还没收完，没有闭合引号
    expect(parseExtractProgress('{"title":"均值回')).toEqual({ title: undefined, labels: [] });
  });

  it('title 已闭合、最新 label 半截 → 只读到前面已闭合的 label', () => {
    const text = '{"title":"主题A","nodes":[{"label":"概念一"},{"label":"概念二"},{"label":"概念三未收完';
    expect(parseExtractProgress(text)).toEqual({
      title: '主题A',
      labels: ['概念一', '概念二'],
    });
  });

  it('label 之间夹杂其它字段不影响提取', () => {
    const text = '{"nodes":[{"index":0,"label":"A","role":"concept","summary":"x"},{"index":1,"label":"B","role":"point"}]}';
    expect(parseExtractProgress(text).labels).toEqual(['A', 'B']);
  });

  it('重复 label 原样返回（去重由调用方跨片维护）', () => {
    const text = '{"nodes":[{"label":"X"},{"label":"X"}]}';
    expect(parseExtractProgress(text).labels).toEqual(['X', 'X']);
  });
});
