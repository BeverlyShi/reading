/**
 * templateRuntime.test.ts — 模板运行时的主线程回退路径（画布布局模板 · 批 1）
 *
 * jsdom 里没有 Worker，runtime 会退回主线程直调引擎——这里测的就是这条路：
 * 功能在 Worker 起不来时不能整块消失，坏代码也得照样 reject（而不是静静挂着）。
 */
import { describe, it, expect } from 'vitest';
import { getManifest, render } from '../canvas/templateRuntime';
import { TEMPLATE_SAMPLES } from '../canvas/templateSamples';

const timeline = TEMPLATE_SAMPLES.find(sample => sample.key === 'timeline')!.source;

describe('模板运行时（无 Worker 回退）', () => {
  it('AC-前提：jsdom 里确实没有 Worker，走的就是回退路径', () => {
    expect(typeof Worker).toBe('undefined');
  });

  it('AC-manifest：拿到可序列化的 manifest', async () => {
    const manifest = await getManifest(timeline);
    expect(manifest.name).toBe('时间轴');
    expect(manifest.slotModel).toBe('list');
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest);
  });

  it('AC-render：拿到 placements / 尺寸 / 皮肤文档', async () => {
    const res = await render(timeline, { tokens: { '--canvas-accent': '#3457d5' } });
    expect(res.placements).toHaveLength(res.flat.length);
    expect(res.size.w).toBeGreaterThan(0);
    expect(res.skinDoc).toContain('<svg');
  });

  it('AC-坏代码：reject 出带中文说明的错，不是静静挂着', async () => {
    await expect(getManifest('({ slotModel: 42 })')).rejects.toThrow(/slotModel 必须是/);
    await expect(render('({ name: ')).rejects.toThrow(/模板代码求值失败/);
  });
});
