/**
 * TopicDialogs.test.tsx — 删除文档确认框：标题、有反链时的「N 个页面链接到它」、确认与取消、执行中按钮禁用；
 * 删除主题确认框的多个主题形态：标题报个数、列前 4 个标题、其余并成「以及另外 N 个」；
 * 新建主题：没有说明文字、名称与简介都必填、名称框回车先跳简介。
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeleteOutputDialog, DeleteTopicDialog, NewTopicDialog } from '../TopicDialogs';

describe('DeleteOutputDialog', () => {
  it('有页面链接到它时，说明里追加 N 句', () => {
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 2 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('删除总结「稿一」？')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('删除后无法在应用里恢复。有 2 个页面链接到它，删除后这些链接会失效。');
  });

  it('没有反链时不出那一句；删除、取消各走各的回调', () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 0 }} busy={false} onOpenChange={onOpenChange} onConfirm={onConfirm} />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('删除后无法在应用里恢复。');
    expect(dialog).not.toHaveTextContent('链接到它');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('执行中两个按钮都禁用', () => {
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 0 }} busy onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '删除中…' })).toBeDisabled();
  });
});

describe('DeleteTopicDialog', () => {
  it('多个主题：标题「删除 N 个主题？」，列前 4 个标题，其余并成一行，文案说「这些主题」', () => {
    const titles = ['一', '二', '三', '四', '五', '六'];
    render(<DeleteTopicDialog target={{ titles, outputs: 0, materials: 3, exclusive: 0 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('删除 6 个主题？')).toBeInTheDocument();
    expect(within(within(dialog).getByRole('list')).getAllByRole('listitem').map(li => li.textContent))
      .toEqual(['一', '二', '三', '四', '以及另外 2 个']);
    expect(dialog).toHaveTextContent('里面的 3 份资料不会删，只是不再属于这些主题。');
  });

  it('单个主题：文案不变，没有标题列表', () => {
    render(<DeleteTopicDialog target={{ titles: ['研究'], outputs: 1, materials: 2, exclusive: 1 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('删除主题「研究」？')).toBeInTheDocument();
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(dialog).toHaveTextContent('归属它的 1 篇总结、概念、实体会一起删除。里面的 2 份资料不会删，只是不再属于这个主题，其中 1 份会放进「待整理」。');
  });
});

describe('NewTopicDialog', () => {
  it('标题下没有说明；名称与简介都填了才能创建，回调拿到 trim 过的值与状态', async () => {
    const onCreate = vi.fn(async () => true);
    render(<NewTopicDialog open initialStatus="未解答" onOpenChange={vi.fn()} onCreate={onCreate} />);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveTextContent('用一个你想弄清楚的问题来命名');
    const create = within(dialog).getByRole('button', { name: '创建' });
    expect(create).toBeDisabled();

    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题名称' }), { target: { value: ' 美债 ' } });
    expect(create).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '  收益率由什么决定 ' } });
    expect(create).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('radio', { name: /研究中/ }));
    fireEvent.click(create);
    expect(onCreate).toHaveBeenCalledWith('美债', '收益率由什么决定', '部分回答');
  });

  it('名称框回车：简介空着就跳到简介框，不创建', async () => {
    const onCreate = vi.fn(async () => true);
    render(<NewTopicDialog open initialStatus="未解答" initialTitle="美债" onOpenChange={vi.fn()} onCreate={onCreate} />);
    const dialog = await screen.findByRole('dialog');
    fireEvent.keyDown(within(dialog).getByRole('textbox', { name: '主题名称' }), { key: 'Enter' });
    expect(onCreate).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('textbox', { name: '主题简介' })).toHaveFocus();
  });
});
