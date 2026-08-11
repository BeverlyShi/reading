/**
 * appEntryProgressEvent.test.ts — progressEventFrom 纯函数单测（BEV-P0-1 研究进展实时上屏）
 *
 * 只测翻译规则本身：不触发 sendMessageV2、不装配生产 services，无需桩掉 controller/persistence
 * ——progressEventFrom 是无副作用纯函数，直接喂 AgentRuntimeEvent 断言输出即可。
 */
import { describe, it, expect } from 'vitest';
import { progressEventFrom } from '../appEntry';
import type { AgentRuntimeEvent } from '../protocol';

function baseEvent<T extends AgentRuntimeEvent['type']>(type: T) {
  return {
    schemaVersion: 1 as const,
    taskId: 't1',
    runId: 'r1',
    timestamp: '2026-08-03T00:00:00.000Z',
    type,
  };
}

describe('progressEventFrom', () => {
  it('research_loop_started → loop_started，文案带 scopeSummary', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_loop_started'), scopeSummary: '《活着》第三章' };
    expect(progressEventFrom(event)).toEqual({ kind: 'loop_started', text: '开始研究：《活着》第三章' });
  });

  it('research_scope_decided → scope_decided，文案带模型定下的范围', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_scope_decided'), scopeSummary: '《活着》 + 联网' };
    expect(progressEventFrom(event)).toEqual({ kind: 'scope_decided', text: '本轮范围：《活着》 + 联网' });
  });

  it('research_turn_started → turn_started，turnIndex 0 展示为「第 1 轮」', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_turn_started'), turnIndex: 0 };
    expect(progressEventFrom(event)).toEqual({ kind: 'turn_started', text: '研究第 1 轮' });
  });

  it('research_tool_started：已知 tool 映射中文名 + summary 拼接', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_tool_started'), tool: 'search_books', summary: '活着 主题' };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_started', text: '检索书内「活着 主题」' });
  });

  it('research_tool_started：summary 为空串时只有动作名', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_tool_started'), tool: 'read_page', summary: '' };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_started', text: '读取网页' });
  });

  it('research_tool_started：未知 tool 原样透传', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_tool_started'), tool: 'mystery_tool', summary: 'x' };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_started', text: 'mystery_tool「x」' });
  });

  it('research_tool_finished：status ok 且 hits>0 → 命中 N 条', () => {
    const event: AgentRuntimeEvent = {
      ...baseEvent('research_tool_finished'), tool: 'search_web', status: 'ok', summary: '通胀', hits: 3,
    };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_finished', text: '「通胀」命中 3 条' });
  });

  it('research_tool_finished：status ok 但 hits 缺失（未带字段）→ 未获结果', () => {
    const event: AgentRuntimeEvent = {
      ...baseEvent('research_tool_finished'), tool: 'search_web', status: 'ok', summary: '通胀',
    };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_finished', text: '「通胀」未获结果' });
  });

  it('research_tool_finished：status failed → 未获结果', () => {
    const event: AgentRuntimeEvent = {
      ...baseEvent('research_tool_finished'), tool: 'search_web', status: 'failed', summary: '通胀', hits: 0,
    };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_finished', text: '「通胀」未获结果' });
  });

  it('research_tool_finished：summary 为空串时相应简化', () => {
    const event: AgentRuntimeEvent = {
      ...baseEvent('research_tool_finished'), tool: 'read_page', status: 'ok', summary: '', hits: 1,
    };
    expect(progressEventFrom(event)).toEqual({ kind: 'tool_finished', text: '命中 1 条' });
  });

  it('research_forced_closure → forced_closure 固定文案', () => {
    const event: AgentRuntimeEvent = baseEvent('research_forced_closure') as AgentRuntimeEvent;
    expect(progressEventFrom(event)).toEqual({ kind: 'forced_closure', text: '整理已有材料，准备作答' });
  });

  it('research_answer_pending → answer_pending 固定文案', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_answer_pending'), coverage: 'full' };
    expect(progressEventFrom(event)).toEqual({ kind: 'answer_pending', text: '撰写回答中' });
  });

  it('非 research_* 展示事件（如 answer_stream）返回 null', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('answer_stream'), chunk: 'hi' };
    expect(progressEventFrom(event)).toBeNull();
  });

  it('research_progress（v1 遗留事件类型）返回 null', () => {
    const event: AgentRuntimeEvent = { ...baseEvent('research_progress'), message: 'x' };
    expect(progressEventFrom(event)).toBeNull();
  });
});
