/**
 * 助手面板的确认条：执行命令那种照旧（标题「要执行这条命令吗？」+ 命令）；用应用那种（kind 'app'）标题就是那句话、
 * 不列命令，三个按钮都在（本次对话都允许恒有），答完收成一行。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentStore } from '@/stores/agentStore';
import { AgentMessages } from '../AgentMessages';

const answerAgent = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/services/agentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agentService')>()),
  answerAgent,
}));

afterEach(() => {
  cleanup();
  useAgentStore.setState({ blocks: [], busy: false });
  answerAgent.mockClear();
});

describe('确认条', () => {
  it('用应用：标题是那句话，不列命令；「本次对话都允许」回 session', () => {
    useAgentStore.setState({
      busy: true,
      blocks: [
        { kind: 'user', text: '记一下' },
        { kind: 'confirm', id: 'c1', command: '助手要在右侧打开「便签」', allowAll: true, confirmKind: 'app', text: '助手要在右侧打开「便签」' },
      ],
    });
    render(<AgentMessages onOpenPage={() => {}} />);
    expect(screen.getByText('助手要在右侧打开「便签」')).toBeTruthy();
    expect(screen.queryByText('要执行这条命令吗？')).toBeNull();
    expect(document.querySelector('pre.ag-item-desc')).toBeNull();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '允许' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '本次对话都允许' }));
    expect(answerAgent).toHaveBeenCalledWith('c1', 'session');
    // 答完收成一行
    expect(screen.queryByRole('button', { name: '允许' })).toBeNull();
    expect(screen.getByText('本次对话都允许')).toBeTruthy();
  });

  it('执行命令：照旧显示标题和命令', () => {
    useAgentStore.setState({
      busy: true,
      blocks: [
        { kind: 'user', text: '下载' },
        { kind: 'confirm', id: 'c2', command: 'curl -L -o a.mp4 https://x', allowAll: false },
      ],
    });
    render(<AgentMessages onOpenPage={() => {}} />);
    expect(screen.getByText('要执行这条命令吗？')).toBeTruthy();
    expect(screen.getByText('curl -L -o a.mp4 https://x').tagName).toBe('PRE');
    expect(screen.queryByRole('button', { name: '本次对话都允许' })).toBeNull();
  });
});
