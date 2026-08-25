import { describe, expect, it } from 'vitest';
import { buildComponentSrcdoc } from '@/services/canvas/componentManifest';
import { readComponentData } from '../CompBlockNode';
import { componentFormValues, mergeComponentFormValues } from '../ComponentDataForm';

describe('组件 JsonObject 数据', () => {
  const fields = [
    { key: 'title', label: '标题', default: '' },
    { key: 'count', label: '数量', default: '0' },
  ];

  it('读取和沙箱注入不再把嵌套数据字符串化', () => {
    const data = readComponentData({
      title: '统计',
      series: [{ label: 'A', values: [1, 2] }],
      options: { stacked: true },
    });

    expect(data).toEqual({
      title: '统计',
      series: [{ label: 'A', values: [1, 2] }],
      options: { stacked: true },
    });
    expect(buildComponentSrcdoc('<div></div>', data)).toContain(
      '"series":[{"label":"A","values":[1,2]}]',
    );
  });

  it('表单只更新已知标量字段，保留未知嵌套数据', () => {
    const original = {
      title: '旧标题',
      count: 3,
      series: [{ label: 'A', values: [1, 2] }],
      options: { stacked: true },
    };

    expect(componentFormValues(fields, original)).toEqual({ title: '旧标题', count: '3' });
    expect(mergeComponentFormValues(original, { title: '新标题', count: '4' })).toEqual({
      title: '新标题',
      count: '4',
      series: [{ label: 'A', values: [1, 2] }],
      options: { stacked: true },
    });
  });

  it('旧的扁平字符串组件数据继续原样读取', () => {
    expect(readComponentData({ title: '旧组件', count: '2' })).toEqual({ title: '旧组件', count: '2' });
  });
});
