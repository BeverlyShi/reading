/**
 * 沙箱 import 路径 `@/lib/reading-app`：callApp、useModuleContext、useTopicData（首次读、订阅广播、写回、写失败退回）（学习路线 · 批 0）
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireModule } from '../reactModuleSandbox';

type ReadingApp = {
  callApp: (action: string, params?: Record<string, unknown>) => Promise<unknown>;
  useModuleContext: () => { page: string; topic: string | null; id: string | null };
  useTopicData: <T extends Record<string, unknown>>(name: string, initial: T) => [T, (next: T | ((previous: T) => T)) => Promise<void>];
};
const app = requireModule('@/lib/reading-app') as ReadingApp;

let call: ReturnType<typeof vi.fn>;
let context: { page: string; topic: string | null; id: string | null };
beforeEach(() => {
  context = { page: 'AI/路线.md', topic: 'AI', id: 'route' };
  call = vi.fn(async (action: string) => (action === 'data.read' ? { n: 3 } : null));
  vi.stubGlobal('readingModule', { call, getContext: () => context });
});
afterEach(() => vi.unstubAllGlobals());

let setter: (next: { n: number } | ((previous: { n: number }) => { n: number })) => Promise<void>;
function Counter() {
  const [data, setData] = app.useTopicData('demo', { n: 0 });
  const where = app.useModuleContext();
  setter = setData;
  return <p>{where.topic}:{data.n}</p>;
}

describe('@/lib/reading-app', () => {
  it('callApp 原样转给桥', async () => {
    await app.callApp('page.open', { path: '第一周' });
    expect(call).toHaveBeenCalledWith('page.open', { path: '第一周' });
  });

  it('useTopicData：先显示初值，读到后换成盘上的；收到同名广播跟着变，别的名字不理', async () => {
    render(<Counter />);
    expect(screen.getByText('AI:0')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('AI:3')).toBeInTheDocument());
    expect(call).toHaveBeenCalledWith('data.read', { name: 'demo' });
    act(() => { window.dispatchEvent(new CustomEvent('reading:data', { detail: { name: 'other', value: { n: 9 } } })); });
    expect(screen.getByText('AI:3')).toBeInTheDocument();
    act(() => { window.dispatchEvent(new CustomEvent('reading:data', { detail: { name: 'demo', value: { n: 7 } } })); });
    expect(screen.getByText('AI:7')).toBeInTheDocument();
    act(() => { window.dispatchEvent(new CustomEvent('reading:data', { detail: { name: 'demo', value: null } })); });
    expect(screen.getByText('AI:0')).toBeInTheDocument();
  });

  it('setValue 整体写回（支持函数式）；写失败退回原值并 reject', async () => {
    render(<Counter />);
    await waitFor(() => expect(screen.getByText('AI:3')).toBeInTheDocument());
    await act(() => setter(previous => ({ n: previous.n + 1 })));
    expect(call).toHaveBeenLastCalledWith('data.write', { name: 'demo', value: { n: 4 } });
    expect(screen.getByText('AI:4')).toBeInTheDocument();
    call.mockRejectedValueOnce(new Error('已拒绝这个模块的请求'));
    let failed: unknown;
    await act(async () => { await setter({ n: 10 }).catch(error => { failed = error; }); });
    expect((failed as Error).message).toBe('已拒绝这个模块的请求');
    expect(screen.getByText('AI:4')).toBeInTheDocument();
  });
});
