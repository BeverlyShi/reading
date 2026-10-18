/**
 * 边看批注边编辑：真编辑器 + liveReview。正文照常可写，改动标在正文里，批注卡的 ✓ / ✗ 各走各的路：
 * ✓ 只交出新快照（正文不动），✗ 是一次普通编辑（onChange 带出撤销后的正文）。
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { reviewNodes } from '@/services/wiki/liveReviewDocs';
import { WikiEditor } from '../WikiEditor';
import type { LiveReviewProps } from '../ReviewMargin';

const REL = '输出/稿子.md';

function setup(snapshotBody: string, currentBody: string, over: Partial<LiveReviewProps> = {}) {
  const live: LiveReviewProps = {
    base: reviewNodes(currentBody, REL),
    snapshot: reviewNodes(snapshotBody, REL),
    busy: false,
    onAccept: vi.fn(),
    onAcceptAll: vi.fn(),
    ...over,
  };
  const onChange = vi.fn();
  const view = render(
    <WikiEditor body={currentBody} onChange={onChange} names={new Map()} rel={REL} onOpenPage={vi.fn()} liveReview={live} />,
  );
  return { live, onChange, view };
}

describe('ReviewMargin（边看批注边编辑）', () => {
  it('改写：正文里新字标蓝、旧字划掉，正文仍可编辑；右边出一张「AI 改写」', async () => {
    const { view } = setup('第一段。\n\n支持 equb 格式。\n\n第三段。', '第一段。\n\n支持 epub 格式。\n\n第三段。');
    await waitFor(() => expect(view.container.querySelector('.review-ins')?.textContent).toBe('epub'));
    expect(view.container.querySelector('.review-del')?.textContent).toBe('equb');
    expect(view.container.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('true');
    expect(screen.getByText('AI 改写')).toBeInTheDocument();
    expect(screen.getByText('有 AI 改动待确认')).toBeInTheDocument();
  });

  it('✗ 撤销：那一段换回快照里的样子，作为普通编辑交给 onChange', async () => {
    const { onChange } = setup('第一段。\n\n旧的第二段。', '第一段。\n\n新的第二段。');
    fireEvent.click(await screen.findByRole('button', { name: '撤销' }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('旧的第二段。')));
    expect(onChange.mock.lastCall?.[0]).not.toContain('新的第二段');
  });

  it('✓ 保留：只交出新快照，最后一条处理完标 settled', async () => {
    const { live, onChange } = setup('第一段。', '第一段。\n\nAI 加的一段。');
    expect(await screen.findByText('AI 新增')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保留' }));
    expect(live.onAccept).toHaveBeenCalledWith(expect.any(Array), true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('删除：旧段落划掉画在原位，不可编辑', async () => {
    const { view } = setup('第一段。\n\n被删的一段。\n\n第三段。', '第一段。\n\n第三段。');
    await waitFor(() => expect(view.container.querySelector('.review-del-block')?.textContent).toContain('被删的一段。'));
    expect(view.container.querySelector('.review-del-block')?.getAttribute('contenteditable')).toBe('false');
    expect(screen.getByText('AI 删除')).toBeInTheDocument();
  });

  it('全部拒绝：AI 的改动全部退回', async () => {
    const { onChange } = setup('一。\n\n二。', '一改。\n\n二。\n\n三。');
    fireEvent.click(await screen.findByRole('button', { name: '全部拒绝' }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('一。\n\n二。'));
  });
});
