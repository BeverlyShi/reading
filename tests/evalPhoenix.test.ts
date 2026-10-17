/**
 * 评测台 Phoenix 导出的纯函数部分（packages/mcp/src/eval/phoenix.ts）。
 *
 * 覆盖：事件 → span 树（轮次切分、LLM / TOOL 子节点、起止时间、工具报错与中止的 ERROR、
 * 根 span 的属性）、判定 → span annotation 请求体。不起 Phoenix、不发网络。
 */

import { describe, it, expect } from 'vitest';

import { buildJudgeAnnotation, buildSpanTree } from '../packages/mcp/src/eval/phoenix';
import type { EvalEvent, EvalTrace } from '../packages/mcp/src/eval/trace';

function makeTrace(events: EvalEvent[], over: Partial<EvalTrace> = {}): EvalTrace {
  return {
    runId: 'R1',
    caseId: 'S01',
    attempt: 2,
    model: { provider: 'deepseek', id: 'deepseek-chat' },
    lang: 'zh',
    writeMode: 'dry',
    layout: 'mcp',
    systemPrompt: '',
    tools: [],
    prompt: '订阅里有什么新东西？',
    startedAt: 1000,
    endedAt: 5000,
    events,
    messages: [],
    usage: { input: 120, output: 30, turns: 2, toolCalls: 1 },
    verdict: { pass: true, reasons: [] },
    ...over,
  };
}

const twoTurns: EvalEvent[] = [
  { t: 1500, type: 'assistant_thinking', text: '先查订阅' },
  { t: 1500, type: 'assistant_text', text: '我查一下。' },
  { t: 1500, type: 'tool_call', toolCallId: 'c1', tool: 'check_feeds', args: { period: 'today' } },
  { t: 1900, type: 'tool_result', toolCallId: 'c1', tool: 'check_feeds', ms: 400, isError: false, text: '{"feeds":[]}' },
  { t: 1900, type: 'turn_end', turn: 1 },
  { t: 3000, type: 'assistant_text', text: '今天没有新内容。' },
  { t: 3000, type: 'turn_end', turn: 2 },
];

describe('buildSpanTree', () => {
  it('一遍 = 根 AGENT，每轮一个 CHAIN，轮内 LLM 在前、工具按序在后', () => {
    const root = buildSpanTree(makeTrace(twoTurns));
    expect(root.name).toBe('S01 #2');
    expect(root.kind).toBe('AGENT');
    expect(root.children.map(c => [c.name, c.kind])).toEqual([['turn 1', 'CHAIN'], ['turn 2', 'CHAIN']]);
    expect(root.children[0].children.map(c => [c.name, c.kind])).toEqual([['llm', 'LLM'], ['check_feeds', 'TOOL']]);
    expect(root.children[1].children.map(c => c.kind)).toEqual(['LLM']);
  });

  it('时间：轮从上一轮结束接上，LLM 到第一条产出，工具从调用到返回', () => {
    const root = buildSpanTree(makeTrace(twoTurns));
    expect([root.startMs, root.endMs]).toEqual([1000, 5000]);
    const [t1, t2] = root.children;
    expect([t1.startMs, t1.endMs]).toEqual([1000, 1900]);
    expect([t2.startMs, t2.endMs]).toEqual([1900, 3000]);
    const [llm, tool] = t1.children;
    expect([llm.startMs, llm.endMs]).toEqual([1000, 1500]);
    expect([tool.startMs, tool.endMs]).toEqual([1500, 1900]);
    expect([t2.children[0].startMs, t2.children[0].endMs]).toEqual([1900, 3000]);
  });

  it('属性：根 span 的输入输出 / session / token / metadata，LLM 与 TOOL 的语义字段', () => {
    const root = buildSpanTree(makeTrace(twoTurns));
    expect(root.attributes['openinference.span.kind']).toBe('AGENT');
    expect(root.attributes['input.value']).toBe('订阅里有什么新东西？');
    expect(root.attributes['output.value']).toBe('今天没有新内容。');
    expect(root.attributes['session.id']).toBe('R1/S01/2');
    expect(root.attributes['llm.token_count.prompt']).toBe(120);
    expect(root.attributes['llm.token_count.completion']).toBe(30);
    expect(JSON.parse(String(root.attributes.metadata))).toMatchObject({
      runId: 'R1', caseId: 'S01', attempt: 2, writeMode: 'dry', layout: 'mcp', pass: true, reasons: [],
    });
    expect(root.attributes['eval.layout']).toBe('mcp');
    expect(buildSpanTree(makeTrace(twoTurns, { layout: 'split' })).attributes['eval.layout']).toBe('split');
    expect(root.error).toBeUndefined();

    const [llm, tool] = root.children[0].children;
    expect(llm.attributes['llm.model_name']).toBe('deepseek/deepseek-chat');
    expect(llm.attributes['output.value']).toBe('我查一下。');
    expect(JSON.parse(String(llm.attributes.metadata))).toEqual({ thinking: '先查订阅' });
    expect(tool.attributes['tool.name']).toBe('check_feeds');
    expect(JSON.parse(String(tool.attributes['tool.parameters']))).toEqual({ period: 'today' });
    expect(tool.attributes['output.value']).toBe('{"feeds":[]}');
    expect(tool.error).toBeUndefined();
  });

  it('工具 isError → TOOL 节点 ERROR', () => {
    const root = buildSpanTree(makeTrace([
      { t: 1200, type: 'tool_call', toolCallId: 'c1', tool: 'manage_topics', args: {} },
      { t: 1300, type: 'tool_result', toolCallId: 'c1', tool: 'manage_topics', ms: 100, isError: true, text: '缺 action' },
      { t: 1300, type: 'turn_end', turn: 1 },
    ]));
    const tool = root.children[0].children[1];
    expect(tool.error).toBe('缺 action');
    expect(tool.attributes['output.value']).toBe('缺 action');
  });

  it('中止：最后一轮没 turn_end 也成一轮、结束于 endedAt；没返回的工具 ERROR；根 span ERROR', () => {
    const root = buildSpanTree(makeTrace([
      { t: 1500, type: 'tool_call', toolCallId: 'c1', tool: 'check_feeds', args: {} },
      { t: 1600, type: 'tool_result', toolCallId: 'c1', tool: 'check_feeds', ms: 100, isError: false, text: 'ok' },
      { t: 1600, type: 'turn_end', turn: 1 },
      { t: 2000, type: 'tool_call', toolCallId: 'c2', tool: 'browse_topics', args: {} },
      { t: 4000, type: 'aborted', reason: 'timeout', detail: '超过 180 秒' },
    ], { verdict: { pass: false, reasons: ['超时被中止'], aborted: 'timeout' } }));
    expect(root.children.map(c => c.name)).toEqual(['turn 1', 'turn 2']);
    const t2 = root.children[1];
    expect([t2.startMs, t2.endMs]).toEqual([1600, 5000]);
    const tool = t2.children[1];
    expect([tool.startMs, tool.endMs]).toEqual([2000, 5000]);
    expect(tool.error).toBeTruthy();
    expect(root.error).toBe('超时被中止：超过 180 秒');
    expect(root.attributes['output.value']).toBeUndefined();
  });
});

describe('buildJudgeAnnotation', () => {
  it('通过：label pass、score 1、没原因时 explanation 为 null', () => {
    expect(buildJudgeAnnotation('abc123', { pass: true, reasons: [] })).toEqual({
      data: [{
        span_id: 'abc123',
        name: 'judge',
        annotator_kind: 'CODE',
        result: { label: 'pass', score: 1, explanation: null },
      }],
    });
  });

  it('不过：label fail、score 0、原因用全角分号连起来', () => {
    const body = buildJudgeAnnotation('abc123', { pass: false, reasons: ['第一个工具不对', '超时被中止'] });
    expect(body.data[0].result).toEqual({ label: 'fail', score: 0, explanation: '第一个工具不对；超时被中止' });
  });
});
