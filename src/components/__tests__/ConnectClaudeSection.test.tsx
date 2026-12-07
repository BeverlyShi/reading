import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const invoke = vi.fn();

// 记下 relay-status 的监听，用例里手动推状态
let statusListener: ((event: { payload: { state: string; since: number } }) => void) | null = null;
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: (...args: any[]) => invoke(...args),
  listen: vi.fn(async (_name: string, cb: typeof statusListener) => {
    statusListener = cb;
    return () => { statusListener = null; };
  }),
}));

const isDesktop = vi.fn(() => true);
vi.mock('@/services/env', () => ({ isDesktop: () => isDesktop() }));

const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { success: (...a: any[]) => toastSuccess(...a), error: vi.fn() } }));

import { ConnectClaudeSection, RELAY_MCP_URL } from '@/components/ConnectClaudeSection';

function mockCommands(code: { code: string; expires_at: number }) {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'relay_status') return { state: 'connecting', since: 0 };
    if (cmd === 'relay_request_pairing_code') return code;
    throw new Error(`unexpected ${cmd}`);
  });
}

describe('ConnectClaudeSection', () => {
  beforeEach(() => {
    invoke.mockReset();
    toastSuccess.mockReset();
    isDesktop.mockReturnValue(true);
    statusListener = null;
  });

  it('初读状态、听事件更新；打开即申请配对码，可复制', async () => {
    mockCommands({ code: '123456', expires_at: Date.now() + 600_000 });
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });

    render(<ConnectClaudeSection />);
    expect(await screen.findByText('123456')).toBeInTheDocument();
    expect(screen.getByText('连接中')).toBeInTheDocument();
    expect(screen.getByText(/10 分钟内有效/)).toBeInTheDocument();
    expect(screen.getByText(RELAY_MCP_URL)).toBeInTheDocument();

    act(() => statusListener?.({ payload: { state: 'connected', since: 1 } }));
    expect(screen.getByText('已连接')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: '复制' })[0]);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('123456'));
    expect(toastSuccess).toHaveBeenCalledWith('配对码已复制');
  });

  it('过期后显示「已过期」，重新生成再申请一次', async () => {
    mockCommands({ code: '111111', expires_at: Date.now() - 1 });
    render(<ConnectClaudeSection />);
    expect(await screen.findByText(/已过期/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '复制' })[0]).toBeDisabled();

    mockCommands({ code: '222222', expires_at: Date.now() + 600_000 });
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    expect(await screen.findByText('222222')).toBeInTheDocument();
    expect(screen.getByText(/10 分钟内有效/)).toBeInTheDocument();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'relay_request_pairing_code')).toHaveLength(2);
  });

  it('不在桌面版里不调命令', () => {
    isDesktop.mockReturnValue(false);
    render(<ConnectClaudeSection />);
    expect(screen.getByText('未连接')).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
});
