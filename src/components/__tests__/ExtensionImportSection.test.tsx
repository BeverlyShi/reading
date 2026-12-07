import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const invoke = vi.fn();
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: (...args: any[]) => invoke(...args),
}));

const isDesktop = vi.fn(() => true);
vi.mock('@/services/env', () => ({ isDesktop: () => isDesktop() }));

import { ExtensionImportSection } from '@/components/ExtensionImportSection';

describe('ExtensionImportSection', () => {
  beforeEach(() => {
    invoke.mockReset();
    isDesktop.mockReturnValue(true);
  });

  it('shows port and truncated token once the endpoint loads', async () => {
    invoke.mockResolvedValue(JSON.stringify({ token: 'abcdefgh12345678', port: 17321 }));
    render(<ExtensionImportSection />);
    expect(await screen.findByText(':17321')).toBeInTheDocument();
    expect(screen.getByText('abcdefgh……')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制' })).toBeInTheDocument();
  });

  it('shows an error hint when the command fails', async () => {
    invoke.mockRejectedValue('端口全被占');
    render(<ExtensionImportSection />);
    expect(await screen.findByText(/连接信息不可用：端口全被占/)).toBeInTheDocument();
  });

  it('stays in loading state outside the desktop app', () => {
    isDesktop.mockReturnValue(false);
    render(<ExtensionImportSection />);
    expect(screen.getByText('读取中……')).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
});
