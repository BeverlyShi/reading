/**
 * assetReviewPanel.test.tsx — 资产审核面板（画布资产 V2.2 · 批 6）
 *
 * 面板是代码资产唯一的人肉闸门，这里只钉两件事：待审草稿摆到了用户面前（含三档测试数据
 * 的切换），以及三个按钮把裁定原样交给 resolveDraftReview（谁也别替用户改口径）。
 * 库那一层的状态机在 services/__tests__/canvasAssetDrafts.test.ts 里验。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetReviewPanel, buildTestData } from '../AssetReviewPanel';
import type { AssetReviewDraft } from '@/services/presentation/assetDrafts';

const DRAFT: AssetReviewDraft = {
  draftId: 'draft-1',
  assetKind: 'component',
  assetId: 'asset-1',
  name: '进度条',
  code: `<!--@component
{"name":"进度条","height":120,"fields":[{"key":"pct","label":"百分比","default":"60"}]}
--><div class="bar"></div>`,
  tokens: {},
  description: '',
  contentHash: 'fnv1a32:abcdef12',
  updatedAt: 1_700_000_000_000,
  validation: { valid: true, issues: [] },
};

const service = vi.hoisted(() => ({
  listDraftsForReview: vi.fn(),
  resolveDraftReview: vi.fn(),
}));

vi.mock('@/services/presentation/assetDrafts', () => service);

beforeEach(() => {
  service.listDraftsForReview.mockReset().mockResolvedValue([DRAFT]);
  service.resolveDraftReview.mockReset().mockResolvedValue({ status: 'draft', approvalToken: null });
});

describe('AssetReviewPanel', () => {
  it('把待审草稿连同三档测试数据摆到用户面前', async () => {
    render(<AssetReviewPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText('进度条').length).toBeGreaterThan(0));
    expect(screen.getByText(/内容 abcdef12/)).toBeInTheDocument();
    for (const label of ['少量', '典型', '超量']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
  });

  it('批准发布 = 请求签发凭证，不代发布', async () => {
    render(<AssetReviewPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('asset-review-approve')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('asset-review-approve'));
    await waitFor(() => expect(service.resolveDraftReview).toHaveBeenCalledWith('draft-1', 'approve', ''));
  });

  it('要求修改把用户的原话带下去', async () => {
    render(<AssetReviewPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '要求修改' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '要求修改' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '数字太小看不清' } });
    fireEvent.click(screen.getByRole('button', { name: '发出修改意见' }));
    await waitFor(() => expect(service.resolveDraftReview)
      .toHaveBeenCalledWith('draft-1', 'request_changes', '数字太小看不清'));
  });
});

describe('三档测试数据', () => {
  const fields = [
    { key: 'title', label: '标题', default: '季度复盘' },
    { key: 'items', label: '条目', default: '[{"t":"一"},{"t":"二"}]' },
  ];

  it('典型档就是说明书里的默认值', () => {
    expect(buildTestData(fields, 'typical')).toEqual({ title: '季度复盘', items: fields[1].default });
  });

  it('少量档掏空文本、只留一条列表项', () => {
    const data = buildTestData(fields, 'sparse');
    expect(data.title).toBe('');
    expect(JSON.parse(data.items)).toEqual([{ t: '一' }]);
  });

  it('超量档把文本拉长、列表撑满', () => {
    const data = buildTestData(fields, 'heavy');
    expect(data.title.length).toBeGreaterThan('季度复盘'.length * 4);
    expect(JSON.parse(data.items)).toHaveLength(12);
  });
});
