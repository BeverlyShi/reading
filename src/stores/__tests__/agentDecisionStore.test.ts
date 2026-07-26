/**
 * agentDecisionStore.test.ts — 挂起决策卡状态（BEV-361 §6）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAgentDecisionStore } from '../agentDecisionStore';
import { AGENT_V2_SCHEMA_VERSION, type AgentController, type PendingDecision } from '@/services/agentV2';

function clarify(over: Partial<PendingDecision> = {}): PendingDecision {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    id: 'decision:1', taskId: 'task-1', taskRef: 'task-1', kind: 'clarify',
    question: '你说的「第二个观点」是指哪一个？',
    options: [
      { id: 'message:m-1', label: '规模扩张会降低成本', targetRefs: ['message:m-1'] },
      { id: 'message:m-2', label: '星链收入支持火箭研发', targetRefs: ['message:m-2'] },
    ],
    sourceOperationId: 'op', nextProbeAttempt: 1, createdAt: '2026-07-25T00:00:00.000Z',
    ...over,
  };
}

function controller(): AgentController {
  return {
    taskId: 'task-1',
    getState: () => 'awaiting_clarification',
    subscribe: () => () => undefined,
    resolveDecision: vi.fn(),
    cancel: vi.fn(),
    stop: vi.fn(),
  };
}

beforeEach(() => {
  useAgentDecisionStore.setState({
    pending: null, resolving: false, resolved: null, controller: null,
  });
});

describe('agentDecisionStore', () => {
  it('点击候选项 → 带 optionId 解析并折叠成一条记录', () => {
    const ctrl = controller();
    const store = useAgentDecisionStore.getState();
    store.bind(ctrl);
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().choose('message:m-2');

    expect(ctrl.resolveDecision).toHaveBeenCalledWith(
      { optionId: 'message:m-2' },
      'decision:1:message:m-2',
    );
    const state = useAgentDecisionStore.getState();
    expect(state.pending).toBeNull();
    expect(state.resolved).toEqual({
      id: 'decision:1',
      question: '你说的「第二个观点」是指哪一个？',
      choiceLabel: '星链收入支持火箭研发',
    });
  });

  it('重复点击不重复提交（连点不得二次启动研究任务）', () => {
    const ctrl = controller();
    useAgentDecisionStore.getState().bind(ctrl);
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().choose('message:m-1');
    useAgentDecisionStore.getState().choose('message:m-1');

    expect(ctrl.resolveDecision).toHaveBeenCalledTimes(1);
  });

  it('输入框补充说明同样作为对当前卡片的回答', () => {
    const ctrl = controller();
    useAgentDecisionStore.getState().bind(ctrl);
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().answerWithText('  就是讲成本的那个  ');

    expect(ctrl.resolveDecision).toHaveBeenCalledWith(
      { freeText: '就是讲成本的那个' },
      'decision:1:text',
    );
    expect(useAgentDecisionStore.getState().pending).toBeNull();
  });

  it('空白补充说明不提交（不把空回答当决定）', () => {
    const ctrl = controller();
    useAgentDecisionStore.getState().bind(ctrl);
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().answerWithText('   ');

    expect(ctrl.resolveDecision).not.toHaveBeenCalled();
    expect(useAgentDecisionStore.getState().pending).not.toBeNull();
  });

  it('新卡片替换旧的未解决卡片，不形成并列等待', () => {
    useAgentDecisionStore.getState().bind(controller());
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().present(clarify({ id: 'decision:2', question: '第二问' }));

    const state = useAgentDecisionStore.getState();
    expect(state.pending?.id).toBe('decision:2');
    expect(state.resolved).toBeNull();
  });

  it('暂不处理 → 结束挂起任务，不留折叠记录', () => {
    const ctrl = controller();
    useAgentDecisionStore.getState().bind(ctrl);
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().dismiss();

    expect(ctrl.cancel).toHaveBeenCalledTimes(1);
    const state = useAgentDecisionStore.getState();
    expect(state.pending).toBeNull();
    expect(state.resolved).toBeNull();
  });

  it('无卡片时的动作是空操作', () => {
    const ctrl = controller();
    useAgentDecisionStore.getState().bind(ctrl);
    useAgentDecisionStore.getState().choose('x');
    useAgentDecisionStore.getState().answerWithText('随便说点什么');
    useAgentDecisionStore.getState().dismiss();

    expect(ctrl.resolveDecision).not.toHaveBeenCalled();
    expect(ctrl.cancel).not.toHaveBeenCalled();
  });

  it('换任务重新绑定时清掉旧卡片与旧记录', () => {
    useAgentDecisionStore.getState().bind(controller());
    useAgentDecisionStore.getState().present(clarify());
    useAgentDecisionStore.getState().bind(controller());

    const state = useAgentDecisionStore.getState();
    expect(state.pending).toBeNull();
    expect(state.resolved).toBeNull();
  });
});
