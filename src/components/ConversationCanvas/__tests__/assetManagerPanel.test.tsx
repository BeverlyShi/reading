/**
 * assetManagerPanel.test.tsx — 我的资产面板（画布资产 V2.2 · 批 7）
 *
 * 面板只是 assetInventory 的界面，这里钉三件事：三类资产 + 草稿都摆得出来、筛选把草稿
 * 挑得出来、删除要按两下（改名 / 删除的库口径在 services/__tests__/canvasAssetInventory.test.ts 里验）。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetManagerPanel } from '../AssetManagerPanel';
import type { AssetInventoryItem } from '@/services/presentation/assetInventory';

const item = (over: Partial<AssetInventoryItem>): AssetInventoryItem => ({
  key: 'style_preset:warm',
  kind: 'style_preset',
  id: 'warm',
  draftId: null,
  name: '暖色',
  version: 2,
  status: 'published',
  published: true,
  updatedAt: 1_700_000_000_000,
  source: '',
  tokens: { '--canvas-accent': '#ff8800' },
  description: '偏暖的阅读风格',
  versions: [
    { version: 2, name: '暖色', status: 'published', createdAt: 1_700_000_000_000 },
    { version: 1, name: '暖色', status: 'published', createdAt: 1_600_000_000_000 },
  ],
  ...over,
});

const PRESET = item({});
const DRAFT = item({
  key: 'draft:d-1',
  kind: 'component',
  id: 'asset-1',
  draftId: 'd-1',
  name: '进度条',
  version: null,
  status: 'needs_user_review',
  published: false,
  tokens: {},
  description: '',
  versions: [],
  source: `<!--@component
{"name":"进度条","height":120,"fields":[{"key":"pct","label":"百分比","default":"60"}]}
--><div class="bar"></div>`,
});

const service = vi.hoisted(() => ({
  listCanvasAssets: vi.fn(),
  renameCanvasAsset: vi.fn(),
  deleteCanvasAsset: vi.fn(),
}));

vi.mock('@/services/presentation/assetInventory', () => service);

beforeEach(() => {
  service.listCanvasAssets.mockReset().mockResolvedValue([PRESET, DRAFT]);
  service.renameCanvasAsset.mockReset().mockResolvedValue(undefined);
  service.deleteCanvasAsset.mockReset().mockResolvedValue(undefined);
});

describe('AssetManagerPanel', () => {
  it('已发布资产与草稿都列得出来，历史版本挂在详情里', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('asset-manager-row')).toHaveLength(2));
    expect(screen.getAllByText('暖色').length).toBeGreaterThan(0);
    expect(screen.getByText('进度条')).toBeInTheDocument();
    // 默认选中第一条：样式预设的 token 与历史版本都摊开
    expect(screen.getByText('--canvas-accent')).toBeInTheDocument();
    expect(screen.getByText(/v1 · 已发布/)).toBeInTheDocument();
  });

  it('筛「草稿」只留没发布的那些', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('asset-manager-row')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: '草稿' }));
    await waitFor(() => expect(screen.getAllByTestId('asset-manager-row')).toHaveLength(1));
    expect(screen.queryByText('暖色')).not.toBeInTheDocument();
    // 草稿不给改名（名字跟着内容走）
    expect(screen.queryByTestId('asset-manager-rename')).not.toBeInTheDocument();
  });

  it('删除要按两下，确认之后才动库', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('asset-manager-delete')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('asset-manager-delete'));
    expect(service.deleteCanvasAsset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('asset-manager-delete-confirm'));
    await waitFor(() => expect(service.deleteCanvasAsset)
      .toHaveBeenCalledWith(expect.objectContaining({ id: 'warm' })));
  });

  it('改名把新名字原样交给 service', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('asset-manager-rename')).toBeInTheDocument());
    fireEvent.change(screen.getByDisplayValue('暖色'), { target: { value: '暖色 II' } });
    fireEvent.click(screen.getByTestId('asset-manager-rename'));
    await waitFor(() => expect(service.renameCanvasAsset)
      .toHaveBeenCalledWith(expect.objectContaining({ id: 'warm' }), '暖色 II'));
  });
});
