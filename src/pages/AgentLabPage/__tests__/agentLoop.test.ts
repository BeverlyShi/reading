/**
 * AgentLabPage/__tests__/agentLoop.test.ts — 纯循环驱动的单测（mock 掉工具执行 + 模型调用）
 *
 * 覆盖验收标准 3 的四点：重复 query 被拦截、预算耗尽注入最后一轮、无 tool_calls 即终止、
 * [[cite:src_N]] 解析与 zeroCitation 判定。
 */

import { describe, expect, it, vi } from 'vitest';
import type { ChatResult, LlmMessage } from '@/services/llm/types';
import { runAgentLoop, type AgentLoopDeps, type ToolExecResult } from '../agentLoop';
import { parseCitations } from '../citations';

function toolCallResult(id: string, name: string, args: Record<string, unknown>): ChatResult {
  return {
    content: '',
    finishReason: 'tool_calls',
    toolCalls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  };
}

function finalResult(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

const baseInput = { systemPrompt: 'system', userQuestion: '问题' };

describe('runAgentLoop', () => {
  it('同一工具同参数重复调用被拦截，不真调执行函数', async () => {
    const responses: ChatResult[] = [
      toolCallResult('c1', 'search_book', { query: 'foo' }),
      toolCallResult('c2', 'search_book', { query: 'foo' }), // 同参数重复
      finalResult('答案 [[cite:src_1]]'),
    ];
    let callIndex = 0;
    const callModel = vi.fn(async (): Promise<ChatResult> => responses[callIndex++]);
    const executeTool = vi.fn(async (): Promise<ToolExecResult> => ({
      toolMessageContent: 'ok',
      evidence: [{ id: 'src_1', tool: 'search_book', locator: 'ch1', text: 'text' }],
    }));

    const deps: AgentLoopDeps = { callModel, executeTool };
    const result = await runAgentLoop({ ...baseInput, maxRounds: 5, maxSearchCalls: 5 }, deps);

    expect(executeTool).toHaveBeenCalledTimes(1); // 第二次重复调用未真调
    const dedupEvents = result.timeline.filter(e => e.type === 'guard' && e.kind === 'dedup');
    expect(dedupEvents).toHaveLength(1);
    expect((dedupEvents[0] as { detail: string }).detail).toContain('已执行过');
    expect(result.finalAnswer).toBe('答案 [[cite:src_1]]');
  });

  it('搜索预算耗尽时注入 user 提示并强制最后一轮 toolChoice=none', async () => {
    const responses: ChatResult[] = [
      toolCallResult('c1', 'search_web', { query: 'a' }),
      finalResult('已基于现有证据作答'),
    ];
    const toolChoicesUsed: string[] = [];
    let callIndex = 0;
    const callModel = vi.fn(async (_messages: LlmMessage[], opts: { toolChoice: 'auto' | 'none' }): Promise<ChatResult> => {
      toolChoicesUsed.push(opts.toolChoice);
      return responses[callIndex++];
    });
    const executeTool = vi.fn(async (): Promise<ToolExecResult> => ({
      toolMessageContent: 'ok',
      evidence: [{ id: 'src_1', tool: 'search_web', locator: 'https://x', text: 'text' }],
    }));

    const deps: AgentLoopDeps = { callModel, executeTool };
    const result = await runAgentLoop({ ...baseInput, maxRounds: 8, maxSearchCalls: 1 }, deps);

    expect(toolChoicesUsed).toEqual(['auto', 'none']);
    const budgetGuard = result.timeline.find(e => e.type === 'guard' && e.kind === 'budget_exhausted');
    expect(budgetGuard).toBeDefined();
    expect((budgetGuard as { detail: string }).detail).toContain('预算已用尽');
    // 注入的 user 消息应出现在最终 messages 里
    expect(result.messages.some(m => m.role === 'user' && m.content?.includes('预算已用尽'))).toBe(true);
    expect(result.finalAnswer).toBe('已基于现有证据作答');
  });

  it('assistant 回复不含 tool_calls 时立即终止', async () => {
    const callModel = vi.fn(async (): Promise<ChatResult> => finalResult('直接回答，无需工具'));
    const executeTool = vi.fn(async (): Promise<ToolExecResult> => ({ toolMessageContent: '', evidence: [] }));

    const deps: AgentLoopDeps = { callModel, executeTool };
    const result = await runAgentLoop(baseInput, deps);

    expect(callModel).toHaveBeenCalledTimes(1);
    expect(executeTool).not.toHaveBeenCalled();
    expect(result.finalAnswer).toBe('直接回答，无需工具');
    expect(result.timeline.map(e => e.type)).toEqual(['model_call', 'verdict']);
  });

  it('[[cite:src_N]] 解析与 zeroCitation/invalidCitation 判定', async () => {
    const callModel = vi.fn(async (): Promise<ChatResult> => finalResult('这句话没有引用。'));
    const executeTool = vi.fn(async (): Promise<ToolExecResult> => ({ toolMessageContent: '', evidence: [] }));
    const result = await runAgentLoop(baseInput, { callModel, executeTool });

    const verdict = result.timeline.find(e => e.type === 'verdict');
    expect(verdict).toMatchObject({ type: 'verdict', citationCount: 0, zeroCitation: true, invalidCitation: false });
  });

  it('parseCitations：有效引用去重计数，无效引用打 invalidCitation 标', () => {
    const evidence = [{ id: 'src_1', tool: 'search_book' as const, locator: 'l', text: 't' }];
    const r = parseCitations('第一句 [[cite:src_1]]，第二句 [[cite:src_1]]，第三句 [[cite:src_9]]。', evidence);
    expect(r.citedIds).toEqual(['src_1', 'src_9']);
    expect(r.zeroCitation).toBe(false);
    expect(r.invalidCitation).toBe(true);
    expect(r.invalidIds).toEqual(['src_9']);
  });
});
