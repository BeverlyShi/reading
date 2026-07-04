/**
 * canvasExtractService.test.ts — 抽取层富节点（BEV-129 / S2）
 *
 * 纯确定性：mock appFetch / apiKeyStore（llmClient 底层），喂构造好的 DeepSeek 响应，断言 normalizeGraph 行为：
 *   - 富节点往返（concept + 5 积木）→ detail 完整
 *   - 空富内容（无 summary 无 sections）→ 卡片外壳 {role, 空摘要, 空积木}（不再塌 null）
 *   - 坏 section 逐积木降级、不连累节点
 *   - relationship_type 非法 → 整条边丢弃；并列多边不被合并
 *   - 纯解释型（edges 空）正常；空 nodes → 空图
 *   - finish_reason=length → 抛错（不静默吞残缺 JSON）
 * 不调真实 API。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const appFetch = vi.fn();
vi.mock('../httpClient', () => ({ appFetch: (...a: unknown[]) => appFetch(...a) }));
vi.mock('../apiKeyStore', () => ({ getKeychainKey: () => Promise.resolve('sk-test') }));

import { extractLogicGraph, type ExtractedGraph } from '../canvasExtractService';
import type { BookContext } from '../aiChatService';

const CTX: BookContext = { title: '忙碌的大脑', author: '某作者', currentChapter: '第一章' } as BookContext;

/** 构造一个成功的 DeepSeek 响应，content 为给定对象的 JSON 串 */
function mockResponse(payload: unknown, finishReason = 'stop') {
  appFetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({ choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(payload) } }] }),
  });
}

const run = (): Promise<ExtractedGraph> => extractLogicGraph('一段 AI 回复', CTX);

beforeEach(() => appFetch.mockReset());

describe('extractLogicGraph / normalizeGraph（富节点）', () => {
  it('富节点往返：concept + 5 积木 → detail 完整', async () => {
    mockResponse({
      nodes: [{
        index: 0, label: '慢性压力', role: 'concept', summary: '看不到尽头的高压',
        sections: [
          { type: 'text', title: '定义', body: '长期持续的高压状态' },
          { type: 'list', title: '例子', items: ['争吵', '债务'] },
          { type: 'table', title: '对比', headers: ['类型', '放松'], rows: [['急性', '有效'], ['慢性', '无效']] },
          { type: 'timeline', title: '一天', items: [{ time: '清晨', label: '乏力' }] },
          { type: 'quote', title: '原文', body: '只有当……', source: '《忙碌的大脑》' },
        ],
      }],
      edges: [],
    });
    const g = await run();
    expect(g.nodes).toHaveLength(1);
    expect(g.nodes[0].label).toBe('慢性压力');
    expect(g.nodes[0].detail).toEqual({
      role: 'concept', summary: '看不到尽头的高压',
      sections: [
        { type: 'text', title: '定义', body: '长期持续的高压状态' },
        { type: 'list', title: '例子', items: ['争吵', '债务'] },
        { type: 'table', title: '对比', headers: ['类型', '放松'], rows: [['急性', '有效'], ['慢性', '无效']] },
        { type: 'timeline', title: '一天', items: [{ time: '清晨', label: '乏力' }] },
        { type: 'quote', title: '原文', body: '只有当……', source: '《忙碌的大脑》' },
      ],
    });
    expect(g.edges).toEqual([]);
  });

  it('空富内容（无 summary 无 sections）→ 卡片外壳 {role, 空摘要, 空积木}，不再塌 null', async () => {
    mockResponse({ nodes: [{ index: 0, label: '神经炎症', role: 'point' }], edges: [] });
    const g = await run();
    expect(g.nodes[0].detail).toEqual({ role: 'point', summary: '', sections: [] });
  });

  it('坏 section 逐积木降级、不连累节点；role 非法兜底 point', async () => {
    mockResponse({
      nodes: [{
        index: 0, label: 'X', role: 'weird', summary: 's',
        sections: [
          { type: 'text', title: 'T', body: 'B' },
          { type: 'chart', title: '坏' },        // 未知 type
          { type: 'quote', title: '缺 body' },   // 缺 body
        ],
      }],
      edges: [],
    });
    const g = await run();
    expect(g.nodes[0].detail).toEqual({
      role: 'point', summary: 's',
      sections: [{ type: 'text', title: 'T', body: 'B' }],
    });
  });

  it('relationship_type 非法 → 整条边丢弃；合法 5 类保留', async () => {
    mockResponse({
      nodes: [{ index: 0, label: 'A' }, { index: 1, label: 'B' }],
      edges: [
        { source: 0, target: 1, relationship_type: '扰乱', relationship_label: '扰乱' }, // 非法 type
        { source: 0, target: 1, relationship_type: 'caused_by', relationship_label: '引发' },
      ],
    });
    const g = await run();
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0].relationshipType).toBe('caused_by');
    expect(g.edges[0].relationshipLabel).toBe('引发');
  });

  it('addresses（解决/对治）为合法 type，方向 source→target 原样保留（BEV-151）', async () => {
    mockResponse({
      nodes: [{ index: 0, label: '睡前远离屏幕' }, { index: 1, label: '蓝光扰乱昼夜节律' }],
      edges: [
        // 方案 → 问题
        { source: 0, target: 1, relationship_type: 'addresses', relationship_label: '缓解' },
      ],
    });
    const g = await run();
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0].relationshipType).toBe('addresses');
    expect(g.edges[0].sourceNodeId).toBe(g.nodes[0].id); // 方案在 source
    expect(g.edges[0].targetNodeId).toBe(g.nodes[1].id); // 问题在 target
    expect(g.edges[0].relationshipLabel).toBe('缓解');
  });

  it('并列多边不被合并：同源三条并列边全部保留', async () => {
    mockResponse({
      nodes: [{ index: 0, label: '源' }, { index: 1, label: 'a' }, { index: 2, label: 'b' }, { index: 3, label: 'c' }],
      edges: [
        { source: 0, target: 1, relationship_type: 'caused_by', relationship_label: '引发' },
        { source: 0, target: 2, relationship_type: 'caused_by', relationship_label: '损害' },
        { source: 0, target: 3, relationship_type: 'caused_by', relationship_label: '扰乱' },
      ],
    });
    const g = await run();
    expect(g.edges).toHaveLength(3);
    // 三条边各自的精确动词 label 不被抹平
    expect(new Set(g.edges.map(e => e.relationshipLabel))).toEqual(new Set(['引发', '损害', '扰乱']));
  });

  it('relationship_label 缺失 → 按 type 中文兜底', async () => {
    mockResponse({
      nodes: [{ index: 0, label: 'A' }, { index: 1, label: 'B' }],
      edges: [{ source: 0, target: 1, relationship_type: 'supports' }],
    });
    const g = await run();
    expect(g.edges[0].relationshipLabel).toBe('支撑');
  });

  it('纯解释型（edges 空数组）正常返回，不硬凑边', async () => {
    mockResponse({
      nodes: [{ index: 0, label: 'BTC', role: 'concept', summary: '市场', sections: [{ type: 'text', title: '说明', body: '...' }] }],
      edges: [],
    });
    const g = await run();
    expect(g.nodes).toHaveLength(1);
    expect(g.edges).toEqual([]);
  });

  it('空 nodes（寒暄/无结构）→ 空图', async () => {
    mockResponse({ nodes: [], edges: [] });
    expect(await run()).toEqual({ nodes: [], edges: [], title: '' });
  });

  it('label 空白的节点被过滤', async () => {
    mockResponse({ nodes: [{ index: 0, label: '  ' }, { index: 1, label: '有效' }], edges: [] });
    const g = await run();
    expect(g.nodes).toHaveLength(1);
    expect(g.nodes[0].label).toBe('有效');
  });

  it('finish_reason=length → 抛错', async () => {
    mockResponse({ nodes: [{ index: 0, label: 'X' }], edges: [] }, 'length');
    await expect(run()).rejects.toThrow(/截断|length/);
  });

  it('指向不存在 index 的边被丢弃', async () => {
    mockResponse({
      nodes: [{ index: 0, label: 'A' }],
      edges: [{ source: 0, target: 9, relationship_type: 'caused_by' }],
    });
    const g = await run();
    expect(g.edges).toEqual([]);
  });
});
