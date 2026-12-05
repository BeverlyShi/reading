/**
 * agentStore.stream.test.ts — 流式增量按帧合批：一帧里的 text / thinking 增量下一帧一次写进 blocks；
 * 其他事件到达前先把攒着的写进去（顺序不乱）；换对话时攒着的旧增量扔掉。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WenjiEvent } from '@reading/core/agent';

const mocks = vi.hoisted(() => ({ handler: null as null | ((e: WenjiEvent) => void) }));

vi.mock('@/services/agentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agentService')>()),
  getAgentModel: vi.fn(async () => 'deepseek-flash'),
  onAgentEvent: vi.fn(async (h: (e: WenjiEvent) => void) => { mocks.handler = h; return () => {}; }),
  closeAgent: vi.fn(async () => {}),
}));

const { useAgentStore, coalesceDeltas } = await import('../agentStore');

const emit = (e: WenjiEvent) => mocks.handler!(e);
const text = (delta: string) => ({ type: 'text', delta }) as WenjiEvent;
const thinking = (delta: string) => ({ type: 'thinking', delta }) as WenjiEvent;

beforeEach(async () => {
  vi.useFakeTimers();
  if (!mocks.handler) await useAgentStore.getState().init();
  useAgentStore.setState({ blocks: [{ kind: 'user', text: '问' }], busy: true, panelOpen: true });
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('agentStore 流式合批', () => {
  it('同一帧的增量不立刻写，下一帧并成一次写进去', () => {
    const seen: number[] = [];
    const unsub = useAgentStore.subscribe(s => seen.push(s.blocks.length));
    emit(thinking('想'));
    emit(thinking('一想'));
    emit(text('答'));
    emit(text('案'));
    expect(useAgentStore.getState().blocks).toHaveLength(1);
    vi.advanceTimersByTime(20);
    unsub();
    expect(seen).toHaveLength(1);
    expect(useAgentStore.getState().blocks.slice(1)).toEqual([
      { kind: 'thinking', text: '想一想' },
      { kind: 'text', text: '答案' },
    ]);
  });

  it('别的事件到了：先写攒着的增量再处理它，顺序不乱', () => {
    emit(text('先说一句'));
    emit({ type: 'tool_start', id: 't1', tool: 'read', args: {} } as WenjiEvent);
    emit(text('再说'));
    emit({ type: 'done', aborted: false } as WenjiEvent);
    expect(useAgentStore.getState().blocks.slice(1).map(b => b.kind)).toEqual(['text', 'tool', 'text']);
    expect(useAgentStore.getState().busy).toBe(false);
  });

  it('开新对话：攒着的旧增量扔掉，不会写进新对话', async () => {
    useAgentStore.setState({ busy: false });
    emit(text('旧对话的字'));
    await useAgentStore.getState().newChat();
    vi.advanceTimersByTime(20);
    expect(useAgentStore.getState().blocks).toEqual([]);
  });

  it('coalesceDeltas 只并相邻同类', () => {
    expect(coalesceDeltas([text('a'), text('b'), thinking('c'), text('d')] as never)).toEqual([text('ab'), thinking('c'), text('d')]);
  });
});
