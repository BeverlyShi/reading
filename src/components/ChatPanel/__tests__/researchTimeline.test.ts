/**
 * researchTimeline.test.ts — 进展事件归约成过程时间线（agent 硬切 §2.7）
 */
import { describe, expect, it } from 'vitest';
import { buildResearchTimeline, countTimelineTools, deriveResearchStage } from '../researchTimeline';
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
        steps: [{ kind: 'tool', toolKind: 'retrieval', text: '检索书内「福贵」', detail: '「福贵」命中 3 条' }],
      },
      {
        label: '研究第 2 轮',
        steps: [{ kind: 'tool', toolKind: 'retrieval', text: '联网搜索「余华 活着」', detail: '「余华 活着」未获结果' }],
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
      { kind: 'tool', toolKind: 'retrieval', text: '检索书内 A', detail: 'A 命中 1 条' },
      { kind: 'tool', toolKind: 'retrieval', text: '检索书内 B', detail: 'B 命中 2 条' },
    ]);
  });

  it('空事件列表不产生任何轮次', () => {
    expect(buildResearchTimeline([])).toEqual([]);
  });
});

describe('deriveResearchStage', () => {
  const idle = { streaming: true, hasContent: false };
  const status = (view: ReturnType<typeof deriveResearchStage>) => view.stages.map(s => s.status);

  it('还没有任何事件时停在「理解问题」', () => {
    const view = deriveResearchStage([], idle);
    expect(status(view)).toEqual(['active', 'pending', 'pending']);
    expect(view.toolCount).toBe(0);
  });

  it('loop_started 推进到检索阶段，文案作为范围摘要', () => {
    const view = deriveResearchStage(events({ kind: 'loop_started', text: '开始研究：《活着》' }), idle);
    expect(status(view)).toEqual(['complete', 'active', 'pending']);
    expect(view.scopeText).toBe('开始研究：《活着》');
  });

  it('scope_decided 提前推进到检索阶段，文案压过 loop_started 的兜底范围', () => {
    const view = deriveResearchStage(events(
      { kind: 'loop_started', text: '开始研究：《活着》、《许三观卖血记》' },
      { kind: 'scope_decided', text: '本轮范围：《许三观卖血记》 + 联网' },
    ), idle);
    expect(status(view)).toEqual(['complete', 'active', 'pending']);
    expect(view.scopeText).toBe('本轮范围：《许三观卖血记》 + 联网');
  });

  it('事件乱序：scope_decided 先到也不会被 loop_started 的兜底文案覆盖', () => {
    const view = deriveResearchStage(events(
      { kind: 'scope_decided', text: '本轮范围：《许三观卖血记》' },
      { kind: 'loop_started', text: '开始研究：《活着》、《许三观卖血记》' },
    ), idle);
    expect(view.scopeText).toBe('本轮范围：《许三观卖血记》');
    expect(status(view)).toEqual(['complete', 'active', 'pending']);
  });

  it('scope_decided 迟到也不把已经完成的阶段拉回去', () => {
    const view = deriveResearchStage(events(
      { kind: 'forced_closure', text: '整理已有材料，准备作答' },
      { kind: 'scope_decided', text: '本轮范围：《活着》' },
    ), idle);
    expect(status(view)).toEqual(['complete', 'complete', 'active']);
    expect(view.scopeText).toBe('本轮范围：《活着》');
  });

  it('轮次与工具各自计数，当前动作取最后一条', () => {
    const view = deriveResearchStage(events(
      { kind: 'turn_started', text: '研究第 1 轮' },
      { kind: 'tool_started', text: '检索书内 A' },
      { kind: 'tool_finished', text: 'A 命中 1 条' },
      { kind: 'turn_started', text: '研究第 2 轮' },
      { kind: 'tool_started', text: '检索书内 B' },
      { kind: 'tool_started', text: '联网搜索 C' },
    ), idle);

    expect(view.round).toBe(2);
    expect(view.toolCount).toBe(3);
    expect(view.currentText).toBe('联网搜索 C');
    expect(status(view)).toEqual(['complete', 'active', 'pending']);
  });

  it('护栏收口把检索关掉、进入组织回答', () => {
    const view = deriveResearchStage(events(
      { kind: 'tool_started', text: '检索书内 A' },
      { kind: 'forced_closure', text: '整理已有材料，准备作答' },
    ), idle);

    expect(status(view)).toEqual(['complete', 'complete', 'active']);
    expect(view.guardText).toBe('整理已有材料，准备作答');
  });

  it('answer_pending 与护栏同口径', () => {
    const view = deriveResearchStage(events({ kind: 'answer_pending', text: '撰写回答中' }), idle);
    expect(status(view)).toEqual(['complete', 'complete', 'active']);
    expect(view.guardText).toBe('撰写回答中');
  });

  it('零工具直接作答：首个 token 上屏即认定检索结束', () => {
    const view = deriveResearchStage([], { streaming: true, hasContent: true });
    expect(status(view)).toEqual(['complete', 'complete', 'active']);
    expect(view.toolCount).toBe(0);
  });

  it('回答落定后三阶段全完成', () => {
    const view = deriveResearchStage(events(
      { kind: 'tool_started', text: '检索书内 A' },
    ), { streaming: false, hasContent: true });
    expect(status(view)).toEqual(['complete', 'complete', 'complete']);
    expect(view.toolCount).toBe(1);
  });

  it('单调不回退：已经吐字后迟到的工具事件不把阶段拉回检索', () => {
    const view = deriveResearchStage(events(
      { kind: 'tool_started', text: '检索书内 A' },
      { kind: 'forced_closure', text: '整理已有材料，准备作答' },
      { kind: 'tool_started', text: '迟到的检索' },
    ), { streaming: true, hasContent: true });

    expect(status(view)).toEqual(['complete', 'complete', 'active']);
  });
});

describe('deriveResearchStage · 按本轮工具类型选措辞', () => {
  const done = { streaming: false, hasContent: true };
  const importRun = (processed: number) => events(
    { kind: 'turn_started', text: '研究第 1 轮' },
    { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
    { kind: 'tool_finished', text: '导入处理完成', toolKind: 'import' },
    { kind: 'books_imported', text: `已处理 ${processed} 项`, processed, books: [] },
  );

  it('只调导入：标题与三步全换成导入口径，计数用「项」', () => {
    const view = deriveResearchStage(importRun(3), done);

    expect(view.mode).toBe('import');
    expect(view.doneText).toBe('已完成 · 导入 3 项');
    expect(view.stages.map(s => s.label)).toEqual(['理解请求', '导入内容', '汇总结果']);
    expect(view.stages.find(s => s.key === 'import')?.countText).toBe('· 3 项');
    // 导入不该被算成检索次数（它本来也不占检索预算）
    expect(view.toolCount).toBe(0);
    expect(view.importCount).toBe(3);
  });

  it('导入条数含失败 / 转后台 / 重复——报的是处理量不是成功量', () => {
    // 3 项里只有 1 项落地成书卡片，仍要报「导入 3 项」
    const view = deriveResearchStage(
      events(
        { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
        {
          kind: 'books_imported',
          text: '已处理 3 项',
          processed: 3,
          books: [{ bookId: 'b1', title: 'A', format: 'pdf', status: 'imported' }],
        },
      ),
      done,
    );
    expect(view.doneText).toBe('已完成 · 导入 3 项');
  });

  it('只调检索：措辞与改造前逐字一致', () => {
    const view = deriveResearchStage(
      events(
        { kind: 'turn_started', text: '研究第 1 轮' },
        { kind: 'tool_started', text: '检索书内「福贵」', toolKind: 'retrieval' },
      ),
      done,
    );

    expect(view.mode).toBe('research');
    expect(view.doneText).toBe('研究完成 · 1 次检索');
    expect(view.stages.map(s => s.label)).toEqual(['理解问题', '检索证据', '组织回答']);
    expect(view.stages.find(s => s.key === 'retrieve')?.countText).toBe('· 1 次');
  });

  it('一件工具都没调（直接作答）仍走检索口径，行为不变', () => {
    const view = deriveResearchStage([], done);
    expect(view.mode).toBe('research');
    expect(view.doneText).toBe('研究完成 · 0 次检索');
  });

  it('混合调用：标题中性，检索与导入各自成行、各自计数', () => {
    const view = deriveResearchStage(
      events(
        { kind: 'tool_started', text: '检索书内「专注」', toolKind: 'retrieval' },
        { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
        { kind: 'books_imported', text: '已处理 2 项', processed: 2, books: [] },
      ),
      done,
    );

    expect(view.mode).toBe('mixed');
    expect(view.doneText).toBe('已完成');
    expect(view.stages.map(s => s.label)).toEqual(['理解请求', '检索证据', '导入内容', '组织回答']);
    expect(view.stages.find(s => s.key === 'retrieve')?.countText).toBe('· 1 次');
    expect(view.stages.find(s => s.key === 'import')?.countText).toBe('· 2 项');
  });

  it('当前动作只挂在正在做的那一步上，混合时不会两行都显示', () => {
    const view = deriveResearchStage(
      events(
        { kind: 'tool_started', text: '检索书内「专注」', toolKind: 'retrieval' },
        { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
      ),
      { streaming: true, hasContent: false },
    );
    const withText = view.stages.filter(s => s.activeText);
    expect(withText).toHaveLength(1);
    expect(withText[0].key).toBe('import');
  });

  it('折叠标题的「N 次检索」不把导入算进去', () => {
    expect(countTimelineTools(buildResearchTimeline(importRun(3)))).toBe(0);
    expect(countTimelineTools(buildResearchTimeline(events(
      { kind: 'tool_started', text: '检索书内 A', toolKind: 'retrieval' },
      { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
    )))).toBe(1);
  });
});
