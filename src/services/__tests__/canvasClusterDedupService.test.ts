/**
 * canvasClusterDedupService.test.ts — 簇级去重引擎（BEV-259 / BEV-261）纯逻辑验收
 *
 * 覆盖 2 个纯函数核心（落地 DB 操作走 BEV-262 端到端；簇表示与召回见 canvasRepr.test.ts）：
 *  - parseClusterVerdict：LLM 原始输出 → 安全 ClusterVerdict（非法 kind / 未知编号 / 空 → independent）。
 *  - planLocalDedup：same_as 并入后的局部去重规划 + 幂等（已同合并组不重复合并）。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster, CanvasNode } from '../canvasService';
import type { JudgeResult } from '../canvasDedupService';
import {
  parseClusterVerdict, planLocalDedup, SAFE_INDEPENDENT,
} from '../canvasClusterDedupService';

const mkCluster = (id: string, title: string | null): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title, clusterSource: 'ai', parentClusterId: null, islandId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});
const mkNode = (id: string, clusterId: string, label: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, nodeType: 'concept', birthBatchId: clusterId, mergeGroupId: null, mergeIsPrimary: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0, ...over,
});

describe('parseClusterVerdict', () => {
  const idByIdx = new Map([['0', 'cluA'], ['1', 'cluB']]);
  it('child_of / same_as + 合法编号 → 映射到真实簇 id', () => {
    expect(parseClusterVerdict({ kind: 'child_of', id: '0' }, idByIdx)).toEqual({ kind: 'child_of', clusterId: 'cluA' });
    expect(parseClusterVerdict({ kind: 'same_as', id: '1' }, idByIdx)).toEqual({ kind: 'same_as', clusterId: 'cluB' });
  });
  it('independent / 未知编号 / 非法 kind / 空 → 一律 independent（不误并）', () => {
    expect(parseClusterVerdict({ kind: 'independent' }, idByIdx)).toEqual(SAFE_INDEPENDENT);
    expect(parseClusterVerdict({ kind: 'same_as', id: '9' }, idByIdx)).toEqual(SAFE_INDEPENDENT); // 越界编号
    expect(parseClusterVerdict({ kind: 'parent_of', id: '0' }, idByIdx)).toEqual(SAFE_INDEPENDENT); // 一期不支持
    expect(parseClusterVerdict({}, idByIdx)).toEqual(SAFE_INDEPENDENT);
    expect(parseClusterVerdict(null, idByIdx)).toEqual(SAFE_INDEPENDENT);
  });
});

describe('planLocalDedup', () => {
  const dup: () => Promise<JudgeResult> = async () => ({ verdict: 'duplicate', dupBlocks: [] });
  const diff: () => Promise<JudgeResult> = async () => ({ verdict: 'different', dupBlocks: [] });

  it('候选与已有判重复 → 产出合并对（候选并入已有），一个候选最多并一次', async () => {
    const moved = [mkNode('cand1', 'T', '锚定效应')];
    const existing = [mkNode('tgt1', 'T', '锚定效应'), mkNode('tgt2', 'T', '锚定效应')];
    const plans = await planLocalDedup(moved, existing, dup);
    expect(plans).toEqual([{ primaryId: 'tgt1', secondaryId: 'cand1' }]);
  });
  it('判 different → 不合并', async () => {
    const plans = await planLocalDedup([mkNode('cand1', 'T', 'A')], [mkNode('tgt1', 'T', 'B')], diff);
    expect(plans).toEqual([]);
  });
  it('幂等：候选与已有已在同一合并组 → 跳过，不重复合并', async () => {
    const moved = [mkNode('cand1', 'T', '锚定效应', { mergeGroupId: 'g1' })];
    const existing = [mkNode('tgt1', 'T', '锚定效应', { mergeGroupId: 'g1' })];
    const plans = await planLocalDedup(moved, existing, dup); // 即便 judge 会判 duplicate
    expect(plans).toEqual([]);
  });
  it('内容节点候选 → 跳过', async () => {
    const moved = [mkNode('c', 'T', '内容', { nodeType: 'content' })];
    const plans = await planLocalDedup(moved, [mkNode('tgt1', 'T', '内容')], dup);
    expect(plans).toEqual([]);
  });
});

// ── BEV-295：整合重写的输入文本渲染 ────────────────────────────────────────────
import { renderClusterCardText } from '../canvasClusterDedupService';

describe('renderClusterCardText', () => {
  it('标题/结论/板块按 orderIndex 排序输出', () => {
    const cluster = { ...mkCluster('c1', '间隔重复'), headline: '间隔越拉越长效果最好' };
    const nodes = [
      mkNode('n2', 'c1', '第二板块', { orderIndex: 1 }),
      mkNode('n1', 'c1', '第一板块', { orderIndex: 0 }),
    ];
    const text = renderClusterCardText(cluster, nodes);
    expect(text).toContain('主题：间隔重复');
    expect(text).toContain('结论：间隔越拉越长效果最好');
    expect(text.indexOf('第一板块')).toBeLessThan(text.indexOf('第二板块'));
  });

  it('chain 版式与回环、子级条目递归渲染', () => {
    const cluster = { ...mkCluster('c1', '流程'), headline: 'H', archetype: 'chain' as const, loopNote: '循环往复' };
    const nodes = [
      mkNode('n1', 'c1', '步骤一', {
        orderIndex: 0,
        detail: {
          role: 'point', summary: '', sections: [],
          subCard: { archetype: 'metric', title: '', items: [
            { label: '良率', slot: null, value: '90%' },
            { label: '嵌套', slot: null, children: [{ label: '孙级', slot: null }] },
          ] },
        },
      }),
    ];
    const text = renderClusterCardText(cluster, nodes);
    expect(text).toContain('版式：chain');
    expect(text).toContain('回环：循环往复');
    expect(text).toContain('(子级版式：metric)');
    expect(text).toContain('- 良率 = 90%');
    expect(text).toContain('  - 嵌套');
    expect(text).toContain('    - 孙级');
  });

  it('空标题兜底占位；无 headline（新模型簇）不输出「结论：」行', () => {
    const text = renderClusterCardText(mkCluster('c1', null), []);
    expect(text).toContain('主题：(未命名)');
    expect(text).not.toContain('结论：');
  });

  it('BEV-297 新模型卡：节点 label（结论）+ 摘要 + 积木逐块渲染', () => {
    const cluster = { ...mkCluster('c1', '注意力经济'), archetype: 'card' as const };
    const nodes = [
      mkNode('n1', 'c1', '平台以免费换注意力', {
        detail: {
          role: 'concept', summary: '用户是商品本身',
          sections: [
            { type: 'list', title: '信号', items: ['无限下拉', '变率奖励'] },
            { type: 'timeline', title: '', items: [{ time: '1971', label: '注意力稀缺提出' }], loop: '循环强化' },
            { type: 'quote', title: '', body: '信息富足造成注意力贫乏', source: '西蒙' },
          ],
        },
      }),
    ];
    const text = renderClusterCardText(cluster, nodes);
    expect(text).toContain('- 平台以免费换注意力');
    expect(text).toContain('摘要：用户是商品本身');
    expect(text).toContain('[清单·信号]');
    expect(text).toContain('- 无限下拉');
    expect(text).toContain('1971：注意力稀缺提出');
    expect(text).toContain('回环：循环强化');
    expect(text).toContain('[引用] 信息富足造成注意力贫乏（西蒙）');
  });
});
