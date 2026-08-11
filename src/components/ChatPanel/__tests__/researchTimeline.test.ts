/**
 * researchTimeline.test.ts — 进展事件归约成过程时间线（agent 硬切 §2.7）
 */
import { describe, expect, it } from 'vitest';
import { buildResearchTimeline, countTimelineTools } from '../researchTimeline';
import type { AgentProgressEvent } from '@/services/aiChatService';

const events = (...list: AgentProgressEvent[]) => list;

describe('buildResearchTimeline', () => {
  it('按轮次归组，工具结果回填到对应调用行', () => {
    const rounds = buildResearchTimeline(events(
      { kind: 'loop_started', text: '开始研究：《活着》' },
      { kind: 'turn_started', text: '研究第 1 轮' },
      { kind: 'tool_started', text: '检索书内「福贵」' },
      { kind: 'tool_finished', text: '「福贵」命中 3 条' },
      { kind: 'turn_started', text: '研究第 2 轮' },
      { kind: 'tool_started', text: '联网搜索「余华 活着」' },
      { kind: 'tool_finished', text: '「余华 活着」未获结果' },
    ));

    expect(rounds).toEqual([
      { label: '开始研究：《活着》', steps: [] },
      {
        label: '研究第 1 轮',
        steps: [{ kind: 'tool', text: '检索书内「福贵」', detail: '「福贵」命中 3 条' }],
      },
      {
        label: '研究第 2 轮',
        steps: [{ kind: 'tool', text: '联网搜索「余华 活着」', detail: '「余华 活着」未获结果' }],
      },
    ]);
    expect(countTimelineTools(rounds)).toBe(2);
  });

  it('护栏收口与作答提示各自成行，不计入检索次数', () => {
    const rounds = buildResearchTimeline(events(
      { kind: 'turn_started', text: '研究第 8 轮' },
      { kind: 'forced_closure', text: '整理已有材料，准备作答' },
      { kind: 'answer_pending', text: '撰写回答中' },
    ));

    expect(rounds[0].steps).toEqual([
      { kind: 'guard', text: '整理已有材料，准备作答' },
      { kind: 'note', text: '撰写回答中' },
    ]);
    expect(countTimelineTools(rounds)).toBe(0);
  });

  it('同一轮多次调用各自配对；没有轮次事件时兜一个无名轮', () => {
    const rounds = buildResearchTimeline(events(
      { kind: 'tool_started', text: '检索书内 A' },
      { kind: 'tool_started', text: '检索书内 B' },
      { kind: 'tool_finished', text: 'A 命中 1 条' },
      { kind: 'tool_finished', text: 'B 命中 2 条' },
    ));

    expect(rounds).toHaveLength(1);
    expect(rounds[0].label).toBe('研究过程');
    // 回填取「最近一个还没有结果的调用」：先完成的结果配给先发出的调用
    expect(rounds[0].steps).toEqual([
      { kind: 'tool', text: '检索书内 A', detail: 'A 命中 1 条' },
      { kind: 'tool', text: '检索书内 B', detail: 'B 命中 2 条' },
    ]);
  });

  it('空事件列表不产生任何轮次', () => {
    expect(buildResearchTimeline([])).toEqual([]);
  });
});
