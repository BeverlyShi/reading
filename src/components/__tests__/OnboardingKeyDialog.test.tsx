import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// 两把必填 Key 的探测口径：DeepSeek 走 llmClient，硅基流动走 embeddingService
const hasProviderKey = vi.fn(async () => false);
const getSiliconflowKey = vi.fn(async () => '');
vi.mock('@/services/llm/llmClient', () => ({
  hasProviderKey: (...args: unknown[]) => hasProviderKey(...(args as [])),
}));
vi.mock('@/services/embeddingService', () => ({
  getSiliconflowKey: () => getSiliconflowKey(),
}));

import { OnboardingKeyDialog } from '@/components/OnboardingKeyDialog';

describe('OnboardingKeyDialog', () => {
  beforeEach(() => {
    localStorage.clear();
    hasProviderKey.mockClear();
    getSiliconflowKey.mockClear();
    hasProviderKey.mockResolvedValue(false);
    getSiliconflowKey.mockResolvedValue('');
  });

  it('两把必填 key 都没有时弹引导', async () => {
    render(<OnboardingKeyDialog onOpenSettings={vi.fn()} />);
    expect(await screen.findByText('先填两把 key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '去设置' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '稍后' })).toBeInTheDocument();
  });

  it('已有任意一把必填 key 时不弹', async () => {
    getSiliconflowKey.mockResolvedValue('sk-xxx');
    render(<OnboardingKeyDialog onOpenSettings={vi.fn()} />);
    await Promise.resolve();
    expect(screen.queryByText('先填两把 key')).not.toBeInTheDocument();
  });

  it('看过一次就不再弹', async () => {
    localStorage.setItem('wenji.onboarding.keys.seen', '1');
    render(<OnboardingKeyDialog onOpenSettings={vi.fn()} />);
    await Promise.resolve();
    expect(screen.queryByText('先填两把 key')).not.toBeInTheDocument();
    expect(hasProviderKey).not.toHaveBeenCalled();
  });
});
