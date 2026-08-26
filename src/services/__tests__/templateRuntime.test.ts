/**
 * templateRuntime.test.ts — 模板运行时的两条路径（画布布局模板 · 批 1；安全基线 · P0）
 *
 * jsdom 里没有 Worker，测试环境显式开着主线程回退开关，纯逻辑用例走的是这条路。
 * 生产路径相反：Worker 起不来就 fail closed（reject，不在主线程跑别处拿来的代码），
 * 模板卡死则到点 terminate。后两条各自把开关 / Worker 桩摆好再测。
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { getManifest, render, __setMainThreadFallbackForTest } from '../canvas/templateRuntime';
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

describe('模板运行时 · fail closed', () => {
  // 别把关掉的开关漏给后面的用例：其余用例都指望主线程回退能跑
  afterEach(() => { __setMainThreadFallbackForTest(true); });

  it('AC-禁回退：Worker 不可用时 reject，绝不在主线程跑模板代码', async () => {
    __setMainThreadFallbackForTest(false);

    await expect(getManifest(timeline)).rejects.toThrow(/模板运行环境不可用/);
    await expect(render(timeline)).rejects.toThrow(/模板运行环境不可用/);
  });
});

describe('模板运行时 · 执行超时', () => {
  it('AC-超时：Worker 五秒不回消息就被 terminate，请求 reject', async () => {
    const born: { terminate: ReturnType<typeof vi.fn> }[] = [];
    class StubWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage = vi.fn();           // 收下就不吭声 = 模板死循环时的样子
      terminate = vi.fn();
      constructor() { born.push(this); }
    }
    vi.resetModules();                 // runtime 里的 worker 是模块级缓存，得拿一份新的
    vi.stubGlobal('Worker', StubWorker);
    vi.useFakeTimers();
    try {
      const runtime = await import('../canvas/templateRuntime');
      const pending = runtime.getManifest(timeline);
      const settled = expect(pending).rejects.toThrow(/模板执行超时/);

      await vi.advanceTimersByTimeAsync(5000);
      await settled;
      expect(born[0].terminate).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
