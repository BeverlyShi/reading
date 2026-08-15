/**
 * OutlineChangeCard.test.tsx — Agent 大纲变更结果卡（大纲 2.0 · 阶段 4）
 *
 * 钉四件事：
 *  1. 双态各出各的按钮（已执行 → 撤销本次；待确认 → 全部应用 / 保留原状）；
 *  2. **终态按库里的 status 恢复**——卡片载荷记的是提交那一刻，用户可能早就确认/撤销过了，
 *     历史卡再出一次按钮就是把已经结束的事重演一遍；
 *  3. 三个动作各自调对命令、翻到对的终态，并走现有装载链路刷新画布；
 *  4. 撤销失败要看得见——静默失败会让用户以为撤销成功了，而大纲里的内容还在。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { CanvasChangeSet, CanvasChangeSetStatus } from '@/services/canvas/types';
import type { OutlineChangeCard as OutlineChangeCardData } from '@/services/agentV2/protocol';

const loadChangeSet = vi.fn();
const confirmChangeSet = vi.fn();
const discardChangeSet = vi.fn();
const undoChangeSet = vi.fn();
const loadScope = vi.fn(async () => {});

vi.mock('@/services/canvas/changeSetStore', () => ({
  loadChangeSet: (id: string) => loadChangeSet(id),
}));
vi.mock('@/services/canvas/changeSetExecutor', () => ({
  confirmChangeSet: (id: string) => confirmChangeSet(id),
  discardChangeSet: (id: string) => discardChangeSet(id),
  undoChangeSet: (id: string) => undoChangeSet(id),
}));
vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: { getState: () => ({ scope: { kind: 'project', id: 't1' }, loadScope }) },
}));

import { OutlineChangeCard } from '../components/OutlineChangeCard';

const changeSet = (status: CanvasChangeSetStatus, summaryJson: string | null = null): CanvasChangeSet => ({
  id: 'plan_x', taskId: null, topicId: 't1', status,
  basedOnVersion: 3, sourceMessageIds: ['m1'], summaryJson, createdAt: 1,
});

const APPLIED_CARD: OutlineChangeCardData = {
  planId: 'plan_x',
  topicId: 't1',
  status: 'applied',
  groups: [{ label: '新增观点', count: 2 }],
  items: [
    { seq: 0, label: '新增观点', risk: 'low', target: '午睡不能替代夜间深睡', reason: '本轮结论' },
    { seq: 1, label: '新增观点', risk: 'low', target: '固定起床时间更有效', reason: '本轮结论' },
  ],
};

const AWAITING_CARD: OutlineChangeCardData = {
  planId: 'plan_x',
  topicId: 't1',
  status: 'awaiting_confirm',
  groups: [{ label: '移动节点', count: 1 }],
  items: [{
    seq: 0,
    label: '移动节点',
    risk: 'high',
    target: '一次周末补觉无法完全逆转长期睡眠限制',
    reason: '这条属于策略章',
    riskNote: '跨章节移动会改变文章结构',
    fromPosition: '02 · 睡眠不足造成的损伤',
    toPosition: '03 · 面向学习的睡眠策略',
  }],
};

const planResult = (status: string, summary: string) => ({
  planId: 'plan_x', status, executed: [], pending: [], rejected: [], summary,
  outlineVersion: 5, duplicate: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  loadChangeSet.mockResolvedValue(changeSet('applied'));
});

describe('OutlineChangeCard · 双态', () => {
  it('已直接执行：报改了什么，并给「撤销本次」与承诺边界', async () => {
    render(<OutlineChangeCard card={APPLIED_CARD} />);

    expect(screen.getByText('已直接执行')).toBeTruthy();
    expect(screen.getByText('新增观点 2 项')).toBeTruthy();
    expect(screen.getByText('午睡不能替代夜间深睡')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: /撤销本次/ })).toBeTruthy());
    expect(screen.getByText('本次撤销只覆盖 Agent 这次写入的内容')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '全部应用' })).toBeNull();
  });

  it('待确认：逐条展开预览（当前位置 → 建议位置、理由、风险说明）+ 两键', async () => {
    loadChangeSet.mockResolvedValue(changeSet('awaiting_confirm'));
    render(<OutlineChangeCard card={AWAITING_CARD} />);

    expect(screen.getByText('需要你的确认')).toBeTruthy();
    expect(screen.getByText('02 · 睡眠不足造成的损伤')).toBeTruthy();
    expect(screen.getByText('03 · 面向学习的睡眠策略')).toBeTruthy();
    expect(screen.getByText('这条属于策略章')).toBeTruthy();
    expect(screen.getByText('风险判定：跨章节移动会改变文章结构')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: '全部应用' })).toBeTruthy());
    expect(screen.getByRole('button', { name: '保留原状' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /撤销本次/ })).toBeNull();
  });

  it('已执行档不展开预览（那一档没有需要用户判断的东西）', async () => {
    render(<OutlineChangeCard card={{ ...APPLIED_CARD, items: [AWAITING_CARD.items[0]] }} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /撤销本次/ })).toBeTruthy());
    expect(screen.queryByText('02 · 睡眠不足造成的损伤')).toBeNull();
  });
});

describe('OutlineChangeCard · 终态按库里的 status 恢复', () => {
  it('待确认的历史卡：用户早已确认过 → 渲成「已确认执行」，不再出按钮', async () => {
    loadChangeSet.mockResolvedValue(changeSet('applied'));
    render(<OutlineChangeCard card={AWAITING_CARD} />);

    await waitFor(() => expect(screen.getByText('已确认执行')).toBeTruthy());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('用户当初选了保留原状 → 「已保留原状」+ 执行器写下的那句摘要', async () => {
    loadChangeSet.mockResolvedValue(changeSet('rolled_back', '已保留原状：1 项变更全部未写入大纲。'));
    render(<OutlineChangeCard card={AWAITING_CARD} />);

    await waitFor(() => expect(screen.getByText('已保留原状')).toBeTruthy());
    expect(screen.getByText('已保留原状：1 项变更全部未写入大纲。')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('已执行的卡被撤销过 → 「已撤销」（同落 rolled_back，靠摘要分辨）', async () => {
    loadChangeSet.mockResolvedValue(changeSet('rolled_back', '已撤销本次变更：2 项写入全部回滚。'));
    render(<OutlineChangeCard card={APPLIED_CARD} />);

    await waitFor(() => expect(screen.getByText('已撤销')).toBeTruthy());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('库里查不到这份变更时不出按钮（点了也无处可去）', async () => {
    loadChangeSet.mockResolvedValue(null);
    render(<OutlineChangeCard card={APPLIED_CARD} />);

    await waitFor(() => expect(screen.getByText('已直接执行')).toBeTruthy());
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('OutlineChangeCard · 三个动作', () => {
  it('「全部应用」走 confirmChangeSet，翻到已确认执行并刷新画布', async () => {
    loadChangeSet.mockResolvedValue(changeSet('awaiting_confirm'));
    confirmChangeSet.mockResolvedValue(planResult('applied', '已更新大纲'));
    render(<OutlineChangeCard card={AWAITING_CARD} />);

    fireEvent.click(await screen.findByRole('button', { name: '全部应用' }));

    await waitFor(() => expect(screen.getByText('已确认执行')).toBeTruthy());
    expect(confirmChangeSet).toHaveBeenCalledWith('plan_x');
    expect(loadScope).toHaveBeenCalledWith({ kind: 'project', id: 't1' });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('「保留原状」走 discardChangeSet，翻到已保留原状', async () => {
    loadChangeSet.mockResolvedValue(changeSet('awaiting_confirm'));
    discardChangeSet.mockResolvedValue(planResult('rolled_back', '已保留原状：1 项变更全部未写入大纲。'));
    render(<OutlineChangeCard card={AWAITING_CARD} />);

    fireEvent.click(await screen.findByRole('button', { name: '保留原状' }));

    await waitFor(() => expect(screen.getByText('已保留原状')).toBeTruthy());
    expect(discardChangeSet).toHaveBeenCalledWith('plan_x');
    expect(confirmChangeSet).not.toHaveBeenCalled();
  });

  it('「撤销本次」走 undoChangeSet，翻到已撤销', async () => {
    undoChangeSet.mockResolvedValue(planResult('rolled_back', '已撤销本次变更：2 项写入全部回滚。'));
    render(<OutlineChangeCard card={APPLIED_CARD} />);

    fireEvent.click(await screen.findByRole('button', { name: /撤销本次/ }));

    await waitFor(() => expect(screen.getByText('已撤销')).toBeTruthy());
    expect(undoChangeSet).toHaveBeenCalledWith('plan_x');
    expect(loadScope).toHaveBeenCalled();
  });

  it('撤销失败要说出来，卡片留在原态还能再试一次', async () => {
    undoChangeSet.mockRejectedValue(new Error('这份变更当前是「rolled_back」，没有可撤销的写入'));
    render(<OutlineChangeCard card={APPLIED_CARD} />);

    fireEvent.click(await screen.findByRole('button', { name: /撤销本次/ }));

    await waitFor(() => expect(screen.getByText(/操作没成功/)).toBeTruthy());
    expect(screen.getByText(/没有可撤销的写入/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /撤销本次/ })).toBeTruthy();
  });
});
