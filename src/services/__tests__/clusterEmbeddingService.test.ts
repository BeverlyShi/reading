import { describe, it, expect } from 'vitest';
import { clusterEmbedText, RECALL_TOP_K, RECALL_MIN_SIM } from '../clusterEmbeddingService';

describe('clusterEmbedText', () => {
  it('标题 + 标签拼接', () => {
    expect(clusterEmbedText({ id: 'a', title: '间隔重复', nodeLabels: ['遗忘曲线', '复习间隔'] }))
      .toBe('间隔重复：遗忘曲线、复习间隔');
  });

  it('子簇拼父簇标题前缀', () => {
    expect(clusterEmbedText({ id: 'a', title: '最佳间隔', nodeLabels: ['一天', '一周'], parentTitle: '间隔重复' }))
      .toBe('间隔重复 / 最佳间隔：一天、一周');
  });

  it('无标签只出标题；空标题兜底未命名', () => {
    expect(clusterEmbedText({ id: 'a', title: '主动回忆', nodeLabels: [] })).toBe('主动回忆');
    expect(clusterEmbedText({ id: 'a', title: '  ', nodeLabels: [] })).toBe('未命名');
  });

  it('标签截断到 6 条（与 reprOf 同口径）', () => {
    const labels = ['1', '2', '3', '4', '5', '6', '7', '8'];
    expect(clusterEmbedText({ id: 'a', title: 'T', nodeLabels: labels })).toBe('T：1、2、3、4、5、6');
  });

  it('父标题为空白时不拼前缀', () => {
    expect(clusterEmbedText({ id: 'a', title: 'T', nodeLabels: ['x'], parentTitle: '  ' })).toBe('T：x');
  });
});

describe('召回参数', () => {
  it('K 与阈值符合方案定案（K=6 起步 / 阈值 0.35 保守起步）', () => {
    expect(RECALL_TOP_K).toBe(6);
    expect(RECALL_MIN_SIM).toBe(0.35);
  });
});
