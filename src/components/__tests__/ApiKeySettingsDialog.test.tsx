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

import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';

describe('ApiKeySettingsDialog', () => {
  it('renders the extension connection info section', async () => {
    render(<ApiKeySettingsDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByText('浏览器插件 · 连接信息')).toBeInTheDocument();
  });

  it('renders API key inputs', async () => {
    render(<ApiKeySettingsDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByText('DeepSeek API Key')).toBeInTheDocument();
    expect(screen.getByText('Embedding Proxy Token')).toBeInTheDocument();
  });
});
