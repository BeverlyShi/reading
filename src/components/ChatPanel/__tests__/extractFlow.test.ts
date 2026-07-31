import { describe, it, expect, vi } from 'vitest';
import { runTwoStageExtract, type TwoStageDeps } from '../extractFlow';
import type { ExtractedCard, ExtractedDimension } from '@/services/cardExtractService';
import type { Section } from '@/services/canvas/types';

/**
 * runTwoStageExtract 的时序契约测试。这些用例是本次改动的主要价值——见 extractFlow.ts
 * 文件头注释：落位判定必须晚于第二段，否则积木会被静默丢弃，这条约束靠代码评审守不住。
 */

const CARD_LEAD: ExtractedCard = { title: '主题', conclusion: '结论', summary: '摘要', sections: [], kind: 'card' };
const FRAMEWORK_LEAD: ExtractedCard = { title: '主题', conclusion: '结论', summary: '摘要', sections: [], kind: 'framework' };
const EMPTY_LEAD: ExtractedCard = { title: '', conclusion: '', summary: '', sections: [], kind: 'card' };
const SECTIONS: Section[] = [{ type: 'text', title: '', body: '正文' }];
const DIMS: ExtractedDimension[] = [{ title: 'A', items: ['a1'] }, { title: 'B', items: ['b1'] }];

/** 记调用顺序 + 提供可控假实现的 deps 工厂 */
function makeDeps(overrides: Partial<TwoStageDeps> = {}) {
  const calls: string[] = [];
  const deps: TwoStageDeps = {
    extractLead: vi.fn(async () => { calls.push('extractLead'); return CARD_LEAD; }),
    extractBlocks: vi.fn(async () => { calls.push('extractBlocks'); return SECTIONS; }),
    extractDims: vi.fn(async () => { calls.push('extractDims'); return DIMS; }),
    landCard: vi.fn(async () => { calls.push('landCard'); return { clusterId: 'c1', nodeId: 'n1' }; }),
    patchNodeSections: vi.fn(async () => { calls.push('patchNodeSections'); }),
    landDimensions: vi.fn(async () => { calls.push('landDimensions'); return ['d1', 'd2']; }),
    place: vi.fn(async () => { calls.push('place'); }),
    onLanded: vi.fn(() => { calls.push('onLanded'); }),
    onEmpty: vi.fn(() => { calls.push('onEmpty'); }),
    onStage2Start: vi.fn(() => { calls.push('onStage2Start'); }),
    onStage2End: vi.fn(() => { calls.push('onStage2End'); }),
    onStage2Failed: vi.fn(() => { calls.push('onStage2Failed'); }),
    ...overrides,
  };
  return { deps, calls };
}

describe('runTwoStageExtract — 时序', () => {
  it('卡片分支成功：调用顺序严格，place 在 patchNodeSections 之后', async () => {
    const { deps, calls } = makeDeps();
    const result = await runTwoStageExtract('content', 'question', deps);
    expect(result).not.toBeNull();
    await result!.tail;
    expect(calls).toEqual([
      'extractLead', 'landCard', 'onLanded', 'onStage2Start',
      'extractBlocks', 'patchNodeSections', 'onStage2End', 'place',
    ]);
    expect(calls.indexOf('place')).toBeGreaterThan(calls.indexOf('patchNodeSections'));
  });

  it('第二段失败：onStage2Failed 被调用，且 place 仍在 finally 里被调用', async () => {
    const { deps, calls } = makeDeps({
      extractBlocks: vi.fn(async () => { calls.push('extractBlocks'); throw new Error('boom'); }),
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    await result!.tail;
    expect(deps.onStage2Failed).toHaveBeenCalledTimes(1);
    expect(deps.place).toHaveBeenCalledTimes(1);
    expect(deps.patchNodeSections).not.toHaveBeenCalled();
  });

  it('tail 永不 reject：第二段抛错时 await tail 不抛', async () => {
    const { deps } = makeDeps({
      extractBlocks: vi.fn(async () => { throw new Error('boom'); }),
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    await expect(result!.tail).resolves.toBeUndefined();
  });

  it('place 抛错时（防御）tail 也不 reject', async () => {
    const { deps } = makeDeps({
      place: vi.fn(async () => { throw new Error('place boom'); }),
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    await expect(result!.tail).resolves.toBeUndefined();
  });
});

describe('runTwoStageExtract — 框架分支', () => {
  it("kind==='framework'：走 extractDims → landDimensions，不调卡片分支，place 收到 'framework'", async () => {
    const { deps, calls } = makeDeps({
      extractLead: vi.fn(async () => { calls.push('extractLead'); return FRAMEWORK_LEAD; }),
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    await result!.tail;
    expect(deps.extractDims).toHaveBeenCalledTimes(1);
    expect(deps.landDimensions).toHaveBeenCalledWith('c1', DIMS);
    expect(deps.extractBlocks).not.toHaveBeenCalled();
    expect(deps.patchNodeSections).not.toHaveBeenCalled();
    expect(deps.place).toHaveBeenCalledWith('c1', 'framework');
    expect(calls).toContain('landDimensions');
  });

  it("kind==='card'：place 收到 'card'，不调 extractDims", async () => {
    const { deps } = makeDeps();
    const result = await runTwoStageExtract('content', 'question', deps);
    await result!.tail;
    expect(deps.extractDims).not.toHaveBeenCalled();
    expect(deps.place).toHaveBeenCalledWith('c1', 'card');
  });

  it('维度不足（<2）：走 onStage2Failed，不调 landDimensions，但 place 仍被调用', async () => {
    const { deps } = makeDeps({
      extractLead: vi.fn(async () => FRAMEWORK_LEAD),
      extractDims: vi.fn(async () => [{ title: 'A', items: [] }]), // 只有 1 个维度
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    await result!.tail;
    expect(deps.onStage2Failed).toHaveBeenCalledTimes(1);
    expect(deps.landDimensions).not.toHaveBeenCalled();
    expect(deps.place).toHaveBeenCalledTimes(1);
  });
});

describe('runTwoStageExtract — 第一段', () => {
  it('空卡：调 onEmpty，返回 null，不调 landCard、不调 place', async () => {
    const { deps } = makeDeps({
      extractLead: vi.fn(async () => EMPTY_LEAD),
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    expect(result).toBeNull();
    expect(deps.onEmpty).toHaveBeenCalledTimes(1);
    expect(deps.landCard).not.toHaveBeenCalled();
    expect(deps.place).not.toHaveBeenCalled();
  });

  it('extractLead reject：runTwoStageExtract 抛出，不调 onLanded、不调 place', async () => {
    const { deps } = makeDeps({
      extractLead: vi.fn(async () => { throw new Error('lead boom'); }),
    });
    await expect(runTwoStageExtract('content', 'question', deps)).rejects.toThrow('lead boom');
    expect(deps.onLanded).not.toHaveBeenCalled();
    expect(deps.place).not.toHaveBeenCalled();
  });
});

describe('runTwoStageExtract — 阻塞解除时机', () => {
  it('onLanded 在 extractBlocks 开始之前就被调用（不等第二段）', async () => {
    let releaseBlocks: (() => void) | null = null;
    const blocksGate = new Promise<void>(resolve => { releaseBlocks = resolve; });
    const { deps } = makeDeps({
      extractBlocks: vi.fn(async () => { await blocksGate; return SECTIONS; }),
    });
    const result = await runTwoStageExtract('content', 'question', deps);
    // runTwoStageExtract 已返回（第一段落地完成），此时 onLanded 必已调用过，
    // 而 extractBlocks 仍卡在手动 gate 上，未完成。
    expect(deps.onLanded).toHaveBeenCalledTimes(1);
    expect(deps.patchNodeSections).not.toHaveBeenCalled();
    releaseBlocks!();
    await result!.tail;
    expect(deps.patchNodeSections).toHaveBeenCalledTimes(1);
  });
});
