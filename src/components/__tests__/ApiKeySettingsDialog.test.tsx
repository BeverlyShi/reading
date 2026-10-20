import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// 弹窗打开时会去 keychain 读各家密钥；测试里全部换成空串，只关心渲染结构。
vi.mock('@/services/translationService', () => ({ getApiKey: vi.fn(async () => '') }));
vi.mock('@/services/embeddingService', () => ({
  getSiliconflowKey: vi.fn(async () => ''),
  saveSiliconflowKey: vi.fn(async () => {}),
}));
vi.mock('@/services/transcriptionService', () => ({
  getDashscopeKey: vi.fn(async () => ''),
  saveDashscopeKey: vi.fn(async () => {}),
}));
vi.mock('@/services/apiKeyStore', () => ({
  getKeychainKey: vi.fn(async () => ''),
  saveKeychainKey: vi.fn(async () => {}),
}));
vi.mock('@/stores/translationStore', () => ({
  useTranslationStore: (selector: any) => selector({ setApiKey: vi.fn(async () => {}) }),
}));
// 「去获取」走外部浏览器，jsdom 里没有桌面壳
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  openUrl: vi.fn(async () => {}),
}));

import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';

describe('ApiKeySettingsDialog', () => {
  it('renders the extension connection info section', async () => {
    render(<ApiKeySettingsDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByText('浏览器插件 · 连接信息')).toBeInTheDocument();
  });

  it('renders API key inputs', async () => {
    render(<ApiKeySettingsDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByText(/DeepSeek API Key/)).toBeInTheDocument();
    expect(screen.getByText(/硅基流动 API Key/)).toBeInTheDocument();
    expect(screen.getByText(/阿里云百炼 API Key/)).toBeInTheDocument();
  });

  it('每把 key 都标了必填/可选、写清管哪些功能，并给「去获取」入口', async () => {
    render(<ApiKeySettingsDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByText('对话、翻译、wiki 提炼')).toBeInTheDocument();
    expect(screen.getByText('向量检索与精排')).toBeInTheDocument();
    expect(screen.getAllByText('必填')).toHaveLength(2);
    expect(screen.getAllByText('可选')).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: '去获取' })).toHaveLength(5);
  });

  it('顶部说明讲清 BYOK 与 key 的存放位置', async () => {
    render(<ApiKeySettingsDialog open onOpenChange={vi.fn()} />);
    expect(
      await screen.findByText(/深读不带 AI 账号，AI 功能用你自己的 API key/),
    ).toBeInTheDocument();
  });
});
