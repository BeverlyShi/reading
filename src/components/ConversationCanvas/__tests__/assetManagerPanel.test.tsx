/**
 * assetManagerPanel.test.tsx — 「我的资产」面板（画布资产 V2 · 面板合并）
 *
 * 面板是 assetInventory 与 assetDrafts 的界面，这里钉住合并之后那几件事：四个 tab 各摆各的
 * 一类资产、删除按两下并置成「已退役」后能恢复、待审的卡片能跳到审核 tab、三个裁定原样交给
 * resolveDraftReview，以及审核那栏的交互式预览（模板就地增减槽位、长文本、风格预设的迷你
 * 画布）。库那两层的口径分别在 services/__tests__/canvasAssetInventory.test.ts
 * 与 canvasAssetDrafts.test.ts 里验。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetManagerPanel, buildPreviewData } from '../AssetManagerPanel';
import { useAssetReviewStore } from '@/stores/assetReviewStore';
import { TEMPLATE_SAMPLES } from '@/services/canvas/templateSamples';
import type { AssetInventoryItem } from '@/services/presentation/assetInventory';
import type { AssetReviewDraft } from '@/services/presentation/assetDrafts';

const COMPONENT_CODE = `<!--@component
{"name":"进度条","height":120,"fields":[{"key":"pct","label":"百分比","default":"60"}]}
--><div class="bar"></div>`;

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
const RETIRED = item({
  key: 'style_preset:cold', id: 'cold', name: '冷色', status: 'retired', published: false, versions: [],
});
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
  source: COMPONENT_CODE,
});

const REVIEW_DRAFT: AssetReviewDraft = {
  draftId: 'd-1',
  assetKind: 'component',
  assetId: 'asset-1',
  name: '进度条',
  code: COMPONENT_CODE,
  tokens: {},
  description: '',
  contentHash: 'fnv1a32:abcdef12',
  updatedAt: 1_700_000_000_000,
  validation: { valid: true, issues: [] },
};

/** 时间轴（list 模型，自带两个样例槽位）：拿真模板跑预览，不另造一份假的 */
const TIMELINE_CODE = TEMPLATE_SAMPLES.find(s => s.key === 'timeline')!.source;

const TEMPLATE_DRAFT: AssetReviewDraft = {
  ...REVIEW_DRAFT, draftId: 'd-2', assetKind: 'template', assetId: 'asset-2',
  name: '时间轴', code: TIMELINE_CODE,
};

const STYLE_DRAFT: AssetReviewDraft = {
  ...REVIEW_DRAFT, draftId: 'd-3', assetKind: 'style_preset', assetId: 'asset-3',
  name: '暖色', code: '', tokens: { '--canvas-bg': '#f4ece1', '--canvas-node': '#fffaf3' },
};

const inventory = vi.hoisted(() => ({
  listCanvasAssets: vi.fn(),
  renameCanvasAsset: vi.fn(),
  deleteCanvasAsset: vi.fn(),
  restoreCanvasAsset: vi.fn(),
}));

const drafts = vi.hoisted(() => ({
  listDraftsForReview: vi.fn(),
  resolveDraftReview: vi.fn(),
}));

vi.mock('@/services/presentation/assetInventory', () => inventory);
vi.mock('@/services/presentation/assetDrafts', () => drafts);

beforeEach(() => {
  inventory.listCanvasAssets.mockReset().mockResolvedValue([PRESET, RETIRED, DRAFT]);
  inventory.renameCanvasAsset.mockReset().mockResolvedValue(undefined);
  inventory.deleteCanvasAsset.mockReset().mockResolvedValue(undefined);
  inventory.restoreCanvasAsset.mockReset().mockResolvedValue(undefined);
  drafts.listDraftsForReview.mockReset().mockResolvedValue([REVIEW_DRAFT]);
  drafts.resolveDraftReview.mockReset().mockResolvedValue({ status: 'draft', approvalToken: null });
  useAssetReviewStore.setState({ drafts: [], open: false, tab: 'style_preset' });
});

describe('AssetManagerPanel 四个 tab', () => {
  it('风格 tab 只摆风格预设，已退役的压暗留在原地', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('asset-card')).toHaveLength(2));
    expect(screen.getByText('暖色')).toBeInTheDocument();
    expect(screen.getByText('冷色')).toBeInTheDocument();
    expect(screen.getByText('已退役')).toBeInTheDocument();
    // 组件那张在另一个 tab 里
    expect(screen.queryByText('进度条')).not.toBeInTheDocument();
  });

  it('切到卡片组件 tab 就换成组件那一类', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('asset-card')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('asset-tab-component'));
    await waitFor(() => expect(screen.getAllByTestId('asset-card')).toHaveLength(1));
    expect(screen.getByText('进度条')).toBeInTheDocument();
    expect(screen.getByText('待审核')).toBeInTheDocument();
  });

  it('审核 tab 上挂着待审数量', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(useAssetReviewStore.getState().drafts).toHaveLength(1));
    expect(screen.getByTestId('asset-tab-review')).toHaveTextContent('1');
  });
});

describe('资产卡的操作', () => {
  it('删除要按两下，确认之后才动库', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('asset-manager-delete')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('asset-manager-delete'));
    expect(inventory.deleteCanvasAsset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('asset-manager-delete-confirm'));
    await waitFor(() => expect(inventory.deleteCanvasAsset)
      .toHaveBeenCalledWith(expect.objectContaining({ id: 'warm' })));
  });

  it('已退役的那张给「恢复」而不是「删除」', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('asset-manager-restore')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('asset-manager-restore'));
    await waitFor(() => expect(inventory.restoreCanvasAsset)
      .toHaveBeenCalledWith(expect.objectContaining({ id: 'cold' })));
  });

  it('改名把新名字原样交给 service；草稿不给改名', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('asset-manager-rename-open')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('asset-manager-rename-open'));
    fireEvent.change(screen.getByDisplayValue('暖色'), { target: { value: '暖色 II' } });
    fireEvent.click(screen.getByTestId('asset-manager-rename'));
    await waitFor(() => expect(inventory.renameCanvasAsset)
      .toHaveBeenCalledWith(expect.objectContaining({ id: 'warm' }), '暖色 II'));

    fireEvent.click(screen.getByTestId('asset-tab-component'));
    await waitFor(() => expect(screen.getByTestId('asset-manager-goreview')).toBeInTheDocument());
    expect(screen.queryByTestId('asset-manager-rename-open')).not.toBeInTheDocument();
  });

  it('「去审核」切到审核 tab 并定位到那一条', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('asset-tab-component'));
    fireEvent.click(await screen.findByTestId('asset-manager-goreview'));
    await waitFor(() => expect(useAssetReviewStore.getState().tab).toBe('review'));
    expect(screen.getByTestId('asset-review-row')).toHaveClass('picked');
  });
});

describe('审核 tab', () => {
  beforeEach(() => {
    useAssetReviewStore.setState({ tab: 'review' });
  });

  it('组件按默认数据渲染一份，只多一个长文本开关', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText('进度条').length).toBeGreaterThan(0));
    expect(screen.getByText(/内容 abcdef12/)).toBeInTheDocument();
    expect(screen.getByText('组件为原子块，按默认数据渲染')).toBeInTheDocument();
    const long = screen.getByTestId('asset-review-longtext');
    expect(long).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(long);
    expect(long).toHaveAttribute('aria-checked', 'true');
  });

  it('批准发布 = 请求签发凭证，不代发布', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('asset-review-approve'));
    await waitFor(() => expect(drafts.resolveDraftReview).toHaveBeenCalledWith('d-1', 'approve', ''));
    // 裁定完队列与资产目录一起重读，徽标与卡片状态才跟得上
    await waitFor(() => expect(drafts.listDraftsForReview.mock.calls.length).toBeGreaterThan(1));
    expect(inventory.listCanvasAssets.mock.calls.length).toBeGreaterThan(1);
  });

  it('要求修改把用户的原话带下去', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '要求修改' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '数字太小看不清' } });
    fireEvent.click(screen.getByRole('button', { name: '发出修改意见' }));
    await waitFor(() => expect(drafts.resolveDraftReview)
      .toHaveBeenCalledWith('d-1', 'request_changes', '数字太小看不清'));
  });
});

describe('审核 tab · 模板的交互式预览', () => {
  beforeEach(() => {
    useAssetReviewStore.setState({ tab: 'review' });
    drafts.listDraftsForReview.mockResolvedValue([TEMPLATE_DRAFT]);
  });

  it('加一条 / 减一条改的是槽位数，最少留一条', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    // 时间轴自带两个样例槽位
    await waitFor(() => expect(screen.getByTestId('asset-review-slot-count')).toHaveTextContent('当前 2 条'));

    fireEvent.click(screen.getByTestId('asset-review-slot-plus'));
    expect(screen.getByTestId('asset-review-slot-count')).toHaveTextContent('当前 3 条');

    fireEvent.click(screen.getByTestId('asset-review-slot-minus'));
    fireEvent.click(screen.getByTestId('asset-review-slot-minus'));
    expect(screen.getByTestId('asset-review-slot-count')).toHaveTextContent('当前 1 条');
    // 到底了：再减就没得看了
    expect(screen.getByTestId('asset-review-slot-minus')).toBeDisabled();
  });

  it('加到上限就不给再加了', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('asset-review-slot-plus')).toBeEnabled());
    for (let i = 0; i < 10; i++) fireEvent.click(screen.getByTestId('asset-review-slot-plus'));
    expect(screen.getByTestId('asset-review-slot-count')).toHaveTextContent('当前 12 条');
    expect(screen.getByTestId('asset-review-slot-plus')).toBeDisabled();
  });

  it('长文本开关照样在模板这栏', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    const long = await screen.findByTestId('asset-review-longtext');
    fireEvent.click(long);
    expect(long).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('asset-review-slot-count')).toHaveTextContent('当前 2 条');
  });
});

describe('审核 tab · 风格预设的迷你画布', () => {
  beforeEach(() => {
    useAssetReviewStore.setState({ tab: 'review' });
    drafts.listDraftsForReview.mockResolvedValue([STYLE_DRAFT]);
  });

  it('预设的 token 写成预览容器的内联变量，「对比原样式」摘掉这一层', async () => {
    render(<AssetManagerPanel open onOpenChange={vi.fn()} />);
    const mini = await screen.findByTestId('asset-mini-canvas');
    expect(mini.style.getPropertyValue('--canvas-bg')).toBe('#f4ece1');
    expect(mini.style.getPropertyValue('--canvas-node')).toBe('#fffaf3');

    fireEvent.click(screen.getByTestId('asset-review-style-compare'));
    expect(screen.getByTestId('asset-mini-canvas').style.getPropertyValue('--canvas-bg')).toBe('');
  });
});

describe('组件预览数据', () => {
  const fields = [
    { key: 'title', label: '标题', default: '季度复盘' },
    { key: 'items', label: '条目', default: '["一","二"]' },
  ];

  it('默认就是说明书里的默认值', () => {
    expect(buildPreviewData(fields, false)).toEqual({ title: '季度复盘', items: fields[1].default });
  });

  it('开了长文本把文本字段与列表里的文本一起换掉', () => {
    const data = buildPreviewData(fields, true);
    expect(data.title.length).toBeGreaterThan('季度复盘'.length * 4);
    const items = JSON.parse(data.items) as string[];
    expect(items).toHaveLength(2);
    expect(items[0]).toBe(data.title);
  });
});
