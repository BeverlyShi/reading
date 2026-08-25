import { describe, expect, it } from 'vitest';
import {
  blockComponentData,
  blockContentValue,
  blockPresentationValue,
  cardPresentationSummary,
  countUserBlocks,
  findGeneratedBlocks,
  parsePresentationDocument,
} from '../document.js';

const componentDoc = JSON.stringify({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '   ' }] },
    {
      type: 'compBlock',
      attrs: {
        presentationBlockId: 'block-1',
        presentationBlockKey: 'metric',
        outlineNodeIds: ['material-1'],
        presentationComponentId: 'metric-card',
        presentationComponentVersion: 2,
        compName: '指标卡',
        height: 180,
        data: { value: 8, nested: { unit: '%' } },
      },
    },
    { type: 'paragraph', content: [{ type: 'text', text: '用户自由块' }] },
  ],
});

describe('presentation document normalization', () => {
  it('非法文档回落空段落，空白占位不计为用户块', () => {
    expect(parsePresentationDocument('坏 JSON')).toEqual({
      type: 'doc', content: [{ type: 'paragraph' }],
    });
    expect(countUserBlocks(parsePresentationDocument(''))).toBe(0);
    expect(countUserBlocks(parsePresentationDocument(componentDoc))).toBe(1);
  });

  it('生成块内容、呈现和组件 data 使用三个独立规范值', () => {
    const node = findGeneratedBlocks(parsePresentationDocument(componentDoc)).get('block-1')!;
    expect(blockComponentData(node)).toEqual({ value: 8, nested: { unit: '%' } });
    expect(JSON.stringify(blockContentValue(node))).not.toContain('"data"');
    expect(blockPresentationValue(node)).toEqual({
      type: 'component',
      component: { kind: 'component', id: 'metric-card', version: 2 },
    });
  });

  it('卡片呈现摘要只含受管理块结构，不泄漏正文或组件 data', () => {
    const summary = cardPresentationSummary(componentDoc);
    expect(summary).toEqual([{
      key: 'metric',
      type: 'component',
      component: { kind: 'component', id: 'metric-card', version: 2 },
      presentation: {
        type: 'component',
        component: { kind: 'component', id: 'metric-card', version: 2 },
      },
    }]);
    expect(JSON.stringify(summary)).not.toContain('用户自由块');
    expect(JSON.stringify(summary)).not.toContain('nested');
  });
});
