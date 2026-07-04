/**
 * canvasExtractService.revise.test.ts — 对话式修正抽取「单轮重出」（BEV-134）
 *
 * 纯确定性：mock appFetch / apiKeyStore（llmClient 底层）。验证两件事：
 *  1. reviseLogicGraph 复用与抽取同一条 normalizeGraph / sanitizeSections 容错路径
 *     （坏积木降级、非法边丢弃、finish_reason=length 抛错）。
 *  2. 重出 prompt 确实喂入「上一版图（label + 结构）+ 用户修正指令」，并要求【重出整张图】，
 *     而非增量改 —— 这是本期唯一的新行为，锁死它。
 * 不调真实 API。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const appFetch = vi.fn();
vi.mock('../httpClient', () => ({ appFetch: (...a: unknown[]) => appFetch(...a) }));
vi.mock('../apiKeyStore', () => ({ getKeychainKey: () => Promise.resolve('sk-test') }));

import { reviseLogicGraph, type ExtractedGraph } from '../canvasExtractService';
import type { BookContext } from '../aiChatService';

const CTX: BookContext = { title: '忙碌的大脑', author: '某作者', currentChapter: '第一章' } as BookContext;

function mockResponse(payload: unknown, finishReason = 'stop') {
  appFetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({ choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(payload) } }] }),
  });
}

// 上一版图：慢性压力 →(caused_by) 神经炎症 →(caused_by) 海马体损伤（被错串成链）
const PREV: ExtractedGraph = {
  nodes: [
    { id: 'n0', label: '慢性压力', detail: { role: 'concept', summary: '高压状态', sections: [] } },
    { id: 'n1', label: '神经炎症', detail: { role: 'point', summary: '', sections: [] } },
    { id: 'n2', label: '海马体损伤', detail: { role: 'point', summary: '', sections: [] } },
  ],
  edges: [
    { id: 'e0', sourceNodeId: 'n0', targetNodeId: 'n1', relationshipType: 'caused_by', relationshipLabel: '引发' },
    { id: 'e1', sourceNodeId: 'n1', targetNodeId: 'n2', relationshipType: 'caused_by', relationshipLabel: '导致' },
  ],
};
const INSTRUCTION = '神经炎症和海马体损伤是并列的，别串成链';

/** 取本次 appFetch 调用的 user prompt 文本 */
function lastUserPrompt(): string {
  const calls = appFetch.mock.calls;
  const body = JSON.parse((calls[calls.length - 1][1] as { body: string }).body);
  return body.messages.find((m: { role: string }) => m.role === 'user').content as string;
}

beforeEach(() => appFetch.mockReset());

describe('reviseLogicGraph（单轮重出 / 修正）', () => {
  it('prompt 喂入上一版图（label + 关系）+ 修正指令，并要求重出整张图', async () => {
    mockResponse({ nodes: [{ index: 0, label: '慢性压力' }], edges: [] });
    await reviseLogicGraph(PREV, INSTRUCTION, CTX);
    const prompt = lastUserPrompt();
    // 上一版每个节点 label 都进了 prompt
    expect(prompt).toContain('慢性压力');
    expect(prompt).toContain('神经炎症');
    expect(prompt).toContain('海马体损伤');
    // 上一版关系也带上（精确动词 label）
    expect(prompt).toContain('引发');
    // 用户的修正指令原样带上
    expect(prompt).toContain(INSTRUCTION);
    // 明确要求重出整张图（非增量改）
    expect(prompt).toContain('重出一整张完整的图');
  });

  it('序列化上一版用 index 引用：边以 source/target 序号给出', async () => {
    mockResponse({ nodes: [], edges: [] });
    await reviseLogicGraph(PREV, INSTRUCTION, CTX);
    const prompt = lastUserPrompt();
    // n0→n1（index 0→1）、n1→n2（index 1→2）
    expect(prompt).toContain('"source": 0');
    expect(prompt).toContain('"target": 1');
    expect(prompt).toContain('"target": 2');
  });

  it('重出结果复用 normalizeGraph：坏积木逐块降级、节点存活', async () => {
    mockResponse({
      nodes: [{
        index: 0, label: '慢性压力', role: 'concept', summary: 's',
        sections: [
          { type: 'text', title: 'T', body: 'B' },
          { type: 'chart', title: '坏' },       // 未知 type → 丢
          { type: 'quote', title: '缺 body' },  // 缺 body → 丢
        ],
      }],
      edges: [],
    });
    const g = await reviseLogicGraph(PREV, INSTRUCTION, CTX);
    expect(g.nodes[0].detail).toEqual({
      role: 'concept', summary: 's',
      sections: [{ type: 'text', title: 'T', body: 'B' }],
    });
  });

  it('重出结果复用 normalizeGraph：并列三边全保留、非法 type 丢弃', async () => {
    mockResponse({
      nodes: [{ index: 0, label: '慢性压力' }, { index: 1, label: '神经炎症' }, { index: 2, label: '海马体损伤' }, { index: 3, label: 'HPA 轴' }],
      edges: [
        { source: 0, target: 1, relationship_type: 'caused_by', relationship_label: '引发' },
        { source: 0, target: 2, relationship_type: 'caused_by', relationship_label: '损害' },
        { source: 0, target: 3, relationship_type: 'caused_by', relationship_label: '扰乱' },
        { source: 1, target: 2, relationship_type: '串联', relationship_label: '串联' }, // 非法 type → 丢
      ],
    });
    const g = await reviseLogicGraph(PREV, INSTRUCTION, CTX);
    // 三条并列边保留、被否定的「串联」边丢弃 → 修正后不再是链
    expect(g.edges).toHaveLength(3);
    expect(new Set(g.edges.map(e => e.relationshipLabel))).toEqual(new Set(['引发', '损害', '扰乱']));
  });

  it('finish_reason=length → 抛错（不静默吞残缺 JSON）', async () => {
    mockResponse({ nodes: [{ index: 0, label: 'X' }], edges: [] }, 'length');
    await expect(reviseLogicGraph(PREV, INSTRUCTION, CTX)).rejects.toThrow(/截断|length/);
  });
});
