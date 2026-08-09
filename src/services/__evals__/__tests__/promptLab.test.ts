import { describe, expect, it, vi } from 'vitest';
import type { ChatResult, LlmMessage } from '../../llm/types';
import type { ProbeContext } from '../../agentV2/protocol';
import { FIRST_TURN_TOOLS } from '../../agentV2/research/toolDefinitions';
import { PROBE_SYSTEM_PROMPT } from '../../agentV2/probe/systemPrompt';
import { promptLabConfig, runPromptLabTest, validateCandidateTools } from '../promptLab';

function context(): ProbeContext {
  return {
    schemaVersion: 1,
    task: { userMessage: '你好' },
    focus: {},
    memory: { recentTurns: [] },
  };
}

function directResult(model: string): ChatResult {
  return {
    content: '',
    finishReason: 'tool_calls',
    model,
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    toolCalls: [{
      id: 'call-direct',
      type: 'function',
      function: {
        name: 'answer_direct',
        arguments: JSON.stringify({ answerDraft: '你好！', basis: 'conversation' }),
      },
    }],
  };
}

describe('promptLab', () => {
  it('返回生产 Prompt 与工具的深拷贝且不会污染生产定义', () => {
    const result = promptLabConfig('config-1', context());
    expect(result.id).toBe('config-1');
    expect(result.productionPrompt).toBe(PROBE_SYSTEM_PROMPT);
    expect(result.userMessage).toContain('<available_refs>');
    expect(result.productionTools).toEqual(FIRST_TURN_TOOLS);
    expect(result.productionTools).not.toBe(FIRST_TURN_TOOLS);
    (result.productionTools[0] as { function: { description: string } }).function.description = '已修改';
    expect((FIRST_TURN_TOOLS[0] as { function: { description: string } }).function.description).not.toBe('已修改');
  });

  it('用同一个生产 payload 运行基线与候选，并保留真实模型和归一化结果', async () => {
    const candidateTools = JSON.parse(JSON.stringify(FIRST_TURN_TOOLS)) as object[];
    (candidateTools[0] as { function: { description: string } }).function.description = '候选工具说明';
    const complete = vi.fn(async (_messages: LlmMessage[], _tools: object[]) => directResult('model-from-provider'));
    const result = await runPromptLabTest('test-1', new Date().toISOString(), {
      context: context(),
      candidatePrompt: '候选 Prompt',
      candidateTools,
      includeBaseline: true,
    }, complete);

    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[0][0][1].content).toBe(complete.mock.calls[1][0][1].content);
    expect(complete.mock.calls[0][1]).toEqual(FIRST_TURN_TOOLS);
    expect(complete.mock.calls[1][1]).toEqual(candidateTools);
    expect(complete.mock.calls[0][1]).not.toEqual(candidateTools);
    expect(result.userMessage).toContain('<task>');
    expect(result.arms.map(arm => arm.promptKind)).toEqual(['baseline', 'candidate']);
    expect(result.arms[0].model).toBe('model-from-provider');
    expect(result.arms[0].decision).toMatchObject({ kind: 'direct', answerDraft: '你好！' });
    expect(result.arms[0].tools).toEqual(FIRST_TURN_TOOLS);
    expect(result.arms[1].tools).toEqual(candidateTools);
    expect(result.changedToolNames).toEqual(['answer_direct']);
  });

  it('拒绝空数组、重复名称以及与生产版本不同的工具名称集合', () => {
    expect(() => validateCandidateTools([])).toThrow('非空数组');
    const duplicate = JSON.parse(JSON.stringify(FIRST_TURN_TOOLS)) as object[];
    (duplicate[1] as { function: { name: string } }).function.name =
      (duplicate[0] as { function: { name: string } }).function.name;
    expect(() => validateCandidateTools(duplicate)).toThrow('不能重复');
    const renamed = JSON.parse(JSON.stringify(FIRST_TURN_TOOLS)) as object[];
    (renamed[0] as { function: { name: string } }).function.name = 'new_tool';
    expect(() => validateCandidateTools(renamed)).toThrow('名称集合必须与生产版本一致');
  });

  it('模型成功但协议失败时保留 raw output 和错误', async () => {
    const complete = vi.fn(async (_messages: LlmMessage[], _tools: object[]): Promise<ChatResult> => ({
      content: 'raw content',
      finishReason: 'stop',
      model: 'model-from-provider',
      toolCalls: [],
    }));
    const result = await runPromptLabTest('test-2', new Date().toISOString(), {
      context: context(),
      candidatePrompt: '候选 Prompt',
      candidateTools: JSON.parse(JSON.stringify(FIRST_TURN_TOOLS)) as object[],
      includeBaseline: false,
    }, complete);

    expect(result.arms[0].content).toBe('raw content');
    expect(result.arms[0].normalizeError).toContain('首轮必须恰好调用一个路由工具');
    expect(result.arms[0].decision).toBeUndefined();
  });
});
