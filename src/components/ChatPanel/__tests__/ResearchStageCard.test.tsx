/**
 * ResearchStageCard.test.tsx — 三阶段研究卡（回答上屏前后都在场）
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ResearchStageCard } from '../components/ResearchStageCard';
import type { AgentProgressEvent } from '@/services/aiChatService';

const events = (...list: AgentProgressEvent[]) => list;

describe('ResearchStageCard', () => {
  it('零事件的在飞回答：三阶段都在，停在「理解问题」', () => {
    render(<ResearchStageCard events={[]} streaming hasContent={false} />);

    expect(screen.getByText('理解问题')).toBeTruthy();
    expect(screen.getByText('检索证据')).toBeTruthy();
    expect(screen.getByText('组织回答')).toBeTruthy();
    expect(screen.getByText('理解问题').className).toContain('canvas-accent');
  });

  it('有工具事件时给出检索次数与当前动作', () => {
    render(
      <ResearchStageCard
        events={events(
          { kind: 'turn_started', text: '研究第 1 轮' },
          { kind: 'tool_started', text: '检索书内「福贵」' },
          { kind: 'tool_finished', text: '「福贵」命中 3 条' },
          { kind: 'tool_started', text: '联网搜索「余华」' },
        )}
        streaming
        hasContent={false}
      />,
    );

    expect(screen.getByText('· 2 次')).toBeTruthy();
    expect(screen.getByText('联网搜索「余华」')).toBeTruthy();
    expect(screen.getByText('检索证据').className).toContain('canvas-accent');
  });

  it('副标题优先显示模型定下的本轮范围，而不是事前的候选池', () => {
    render(
      <ResearchStageCard
        events={events(
          { kind: 'loop_started', text: '开始研究：《活着》、《许三观卖血记》' },
          { kind: 'scope_decided', text: '本轮范围：《许三观卖血记》 + 联网' },
        )}
        streaming
        hasContent={false}
      />,
    );

    expect(screen.getByText('本轮范围：《许三观卖血记》 + 联网')).toBeTruthy();
    expect(screen.queryByText('开始研究：《活着》、《许三观卖血记》')).toBeNull();
  });

  it('护栏收口在卡内留一行提示', () => {
    render(
      <ResearchStageCard
        events={events({ kind: 'forced_closure', text: '整理已有材料，准备作答' })}
        streaming
        hasContent={false}
      />,
    );
    expect(screen.getByText('整理已有材料，准备作答')).toBeTruthy();
    expect(screen.getByText('组织回答').className).toContain('canvas-accent');
  });

  it('回答完成后卡片保留，给出完成态与检索次数', () => {
    render(
      <ResearchStageCard
        events={events({ kind: 'tool_started', text: '检索书内 A' })}
        streaming={false}
        hasContent
      />,
    );

    // 完成首行现在是一整句（按本轮工具类型选的措辞），检索场景逐字不变
    expect(screen.getByText('研究完成 · 1 次检索')).toBeTruthy();
    expect(screen.getByText('理解问题')).toBeTruthy();
  });

  it('详情折叠区默认收起，展开才列轮次留痕', () => {
    render(
      <ResearchStageCard
        events={events(
          { kind: 'turn_started', text: '研究第 1 轮' },
          { kind: 'tool_started', text: '检索书内 A' },
        )}
        streaming={false}
        hasContent
      />,
    );

    expect(screen.getByText('详情 · 1 次检索')).toBeTruthy();
    expect(screen.queryByText('研究第 1 轮')).toBeNull();
  });
});

describe('ResearchStageCard · 导入场景措辞', () => {
  const importEvents = events(
    { kind: 'turn_started', text: '研究第 1 轮' },
    { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
    { kind: 'tool_finished', text: '导入处理完成', toolKind: 'import' },
    { kind: 'books_imported', text: '已处理 1 项', processed: 1, books: [] },
  );

  it('纯导入：不出现「研究/检索」字样，改报导入项数', () => {
    render(<ResearchStageCard events={importEvents} streaming={false} hasContent />);

    expect(screen.getByText('已完成 · 导入 1 项')).toBeTruthy();
    expect(screen.getByText('理解请求')).toBeTruthy();
    expect(screen.getByText('导入内容')).toBeTruthy();
    expect(screen.getByText('汇总结果')).toBeTruthy();
    expect(screen.getByText('· 1 项')).toBeTruthy();
    expect(screen.queryByText('检索证据')).toBeNull();
    // 折叠标题不再带「N 次检索」后缀
    expect(screen.getByText('详情')).toBeTruthy();
  });

  it('混合：标题中性，检索与导入两行各自计数', () => {
    render(
      <ResearchStageCard
        events={events(
          { kind: 'tool_started', text: '检索书内 A', toolKind: 'retrieval' },
          { kind: 'tool_started', text: '正在导入', toolKind: 'import' },
          { kind: 'books_imported', text: '已处理 2 项', processed: 2, books: [] },
        )}
        streaming={false}
        hasContent
      />,
    );

    expect(screen.getByText('已完成')).toBeTruthy();
    expect(screen.getByText('检索证据')).toBeTruthy();
    expect(screen.getByText('导入内容')).toBeTruthy();
    expect(screen.getByText('· 1 次')).toBeTruthy();
    expect(screen.getByText('· 2 项')).toBeTruthy();
  });
});
