/**
 * DecisionCard.test.tsx — clarify / restricted 内联决策卡（BEV-361 §6）
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DecisionCard } from '@/components/ChatPanel/components/DecisionCard';
import { AGENT_V2_SCHEMA_VERSION, type PendingDecision } from '@/services/agentV2';

const BASE = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  id: 'decision:1', taskId: 'task-1', taskRef: 'task-1',
  sourceOperationId: 'op', nextProbeAttempt: 1, createdAt: '2026-07-25T00:00:00.000Z',
} as const;

const clarify: PendingDecision = {
  ...BASE,
  kind: 'clarify',
  question: '你说的「第二个观点」是指哪一个？',
  options: [
    { id: 'message:m-1', label: '规模扩张会降低成本', targetRefs: ['message:m-1'] },
    { id: 'message:m-2', label: '星链收入支持火箭研发', targetRefs: ['message:m-2'] },
  ],
};

const restricted: PendingDecision = {
  ...BASE,
  kind: 'restricted',
  question: '现有内容不足以可靠回答，是否允许本次检索？',
  options: [
    { id: 'keep_restricted', label: '保持不检索，说明证据边界' },
    { id: 'allow_once', label: '允许本次检索' },
    { id: 'provide_material', label: '我来补充材料' },
  ],
};

const noop = { onChoose: vi.fn(), onDismiss: vi.fn() };

describe('DecisionCard · clarify', () => {
  it('展示问题与全部候选方向', () => {
    render(<DecisionCard pending={clarify} resolved={null} resolving={false} {...noop} />);
    expect(screen.getByText('需要确认一下')).toBeTruthy();
    expect(screen.getByText('你说的「第二个观点」是指哪一个？')).toBeTruthy();
    expect(screen.getByText('规模扩张会降低成本')).toBeTruthy();
    expect(screen.getByText('星链收入支持火箭研发')).toBeTruthy();
  });

  it('点击候选项直接带 id 回调，不需要再点发送', () => {
    const onChoose = vi.fn();
    render(<DecisionCard pending={clarify} resolved={null} resolving={false} onChoose={onChoose} onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByText('星链收入支持火箭研发'));
    expect(onChoose).toHaveBeenCalledWith('message:m-2');
  });

  it('提交中禁用候选项，挡住连点', () => {
    const onChoose = vi.fn();
    render(<DecisionCard pending={clarify} resolved={null} resolving onChoose={onChoose} onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByText('规模扩张会降低成本'));
    expect(onChoose).not.toHaveBeenCalled();
  });
});

describe('DecisionCard · restricted', () => {
  it('说明冲突并给出两个固定动作，标明只对本次生效', () => {
    render(<DecisionCard pending={restricted} resolved={null} resolving={false} {...noop} />);
    expect(screen.getByText('需要更多依据')).toBeTruthy();
    expect(screen.getByText('你要求不要检索，但现有内容不足以可靠回答这个问题。')).toBeTruthy();
    expect(screen.getByText('保持不检索，说明证据边界')).toBeTruthy();
    expect(screen.getByText('允许本次检索')).toBeTruthy();
    expect(screen.getByText('此选择只对本次问题生效')).toBeTruthy();
  });

  it('补充材料流程上线前不展示该选项', () => {
    render(<DecisionCard pending={restricted} resolved={null} resolving={false} {...noop} />);
    expect(screen.queryByText('我来补充材料')).toBeNull();
  });

  it('不默认替用户开放检索：两个动作都要显式点击', () => {
    const onChoose = vi.fn();
    render(<DecisionCard pending={restricted} resolved={null} resolving={false} onChoose={onChoose} onDismiss={vi.fn()} />);
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('保持不检索，说明证据边界'));
    expect(onChoose).toHaveBeenCalledWith('keep_restricted');
  });
});

describe('DecisionCard · 其它状态', () => {
  it('暂不处理触发结束挂起任务', () => {
    const onDismiss = vi.fn();
    render(<DecisionCard pending={clarify} resolved={null} resolving={false} onChoose={vi.fn()} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByText('暂不处理'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('解决后折叠成一行记录，保留所选方向', () => {
    render(
      <DecisionCard
        pending={null}
        resolved={{ id: 'decision:1', question: '你说的是哪一个？', choiceLabel: '星链收入支持火箭研发' }}
        resolving={false}
        {...noop}
      />,
    );
    expect(screen.getByText('你说的是哪一个？')).toBeTruthy();
    expect(screen.getByText('星链收入支持火箭研发')).toBeTruthy();
    expect(screen.queryByText('暂不处理')).toBeNull();
  });

  it('无卡片无记录时什么也不渲染', () => {
    const { container } = render(
      <DecisionCard pending={null} resolved={null} resolving={false} {...noop} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
