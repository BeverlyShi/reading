import { describe, expect, it, vi } from 'vitest';
import type { ChatResult, LlmMessage } from '../../llm/types';
import type { ProbeContext } from '../../agentV2/protocol';
import { promptLabConfig, runPromptLabTest } from '../promptLab';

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
  it('返回生产 Prompt 配置且关联指令 id', () => {
    const result = promptLabConfig('config-1', context());
    expect(result.id).toBe('config-1');
    expect(result.productionPrompt).toContain('Reading');
    expect(result.userMessage).toContain('<available_refs>');
  });

  it('用同一个生产 payload 运行基线与候选，并保留真实模型和归一化结果', async () => {
    const complete = vi.fn(async (_messages: LlmMessage[]) => directResult('model-from-provider'));
    const result = await runPromptLabTest('test-1', new Date().toISOString(), {
      context: context(),
      candidatePrompt: '候选 Prompt',
      includeBaseline: true,
    }, complete);

    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[0][0][1].content).toBe(complete.mock.calls[1][0][1].content);
    expect(result.userMessage).toContain('<task>');
    expect(result.arms.map(arm => arm.promptKind)).toEqual(['baseline', 'candidate']);
    expect(result.arms[0].model).toBe('model-from-provider');
    expect(result.arms[0].decision).toMatchObject({ kind: 'direct', answerDraft: '你好！' });
  });

  it('模型成功但协议失败时保留 raw output 和错误', async () => {
    const complete = vi.fn(async (_messages: LlmMessage[]): Promise<ChatResult> => ({
      content: 'raw content',
      finishReason: 'stop',
      model: 'model-from-provider',
      toolCalls: [],
    }));
    const result = await runPromptLabTest('test-2', new Date().toISOString(), {
      context: context(),
      candidatePrompt: '候选 Prompt',
      includeBaseline: false,
    }, complete);

    expect(result.arms[0].content).toBe('raw content');
    expect(result.arms[0].normalizeError).toContain('首轮必须恰好调用一个路由工具');
    expect(result.arms[0].decision).toBeUndefined();
  });
});
