/**
 * AgentMessages.window.test.tsx — 长对话只挂最近 12 轮；新来的轮接在后面不挤掉已挂的；换对话重新从末尾数。
 */
import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentBlock } from '@/stores/agentStore';

const { AgentMessages } = await import('../AgentMessages');
const { useAgentStore } = await import('@/stores/agentStore');

const history = (n: number, tag = ''): AgentBlock[] =>
  Array.from({ length: n }, (_, i) => [{ kind: 'user', text: `${tag}问 ${i}` }, { kind: 'text', text: `答 ${i}` }] as AgentBlock[]).flat();

describe('AgentMessages 长对话窗口', () => {
  it('只挂最后 12 轮，新的一轮接在后面，换对话后重新数', () => {
    useAgentStore.setState({ blocks: history(30), busy: false });
    const { container, getByText, queryByText } = render(<AgentMessages onOpenPage={() => {}} />);
    expect(container.querySelectorAll('.ag-turn')).toHaveLength(12);
    expect(queryByText('问 17')).toBeNull();
    getByText('问 18');

    act(() => useAgentStore.setState(s => ({ blocks: [...s.blocks, { kind: 'user', text: '新问题' }] })));
    expect(container.querySelectorAll('.ag-turn')).toHaveLength(13);
    getByText('问 18');

    act(() => useAgentStore.setState({ blocks: history(3, '另一段') }));
    expect(container.querySelectorAll('.ag-turn')).toHaveLength(3);
  });
});
