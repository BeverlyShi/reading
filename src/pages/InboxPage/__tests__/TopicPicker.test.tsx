/**
 * TopicPicker.test.tsx — 「搜索或新建主题」选择器（订阅页表格化方案 §7）。
 *
 * 覆盖：列表（全部主题 + 未分类，当前打勾）、输入过滤、不同名才出「新建主题「xxx」」（trim、大小写不敏感、
 * 「未分类」不能新建）、点别的移动 / 点当前只关、回车三条规则（同名 → 它；否则第一个；都没有 → 新建）、Esc 关；
 * 给了 onRename 才有铅笔：行内改名（回车 / 失焦保存、Esc 取消且弹层不关、空名 / 未改动直接退出、「未分类」不能改、
 * 与别的主题同名不保存并提示「已有同名主题」），不给就没有铅笔。
 */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FeedFolder } from '@/services/feed/types';
import { TopicPicker, topicNameTaken, topicPickerModel } from '../TopicPicker';

const folder = (id: string, name: string): FeedFolder => ({ id, name, sortOrder: 0, createdAt: 0 });
const FOLDERS = [folder('d1', '科技'), folder('d2', 'AI 前沿'), folder('d3', '设计')];

function Harness({ current, onPick, onCreate, onRename, onDelete }: {
  current: string | null | undefined;
  onPick: (id: string | null) => void;
  onCreate: (name: string) => void;
  onRename?: (folderId: string, name: string) => void;
  onDelete?: (folderId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <TopicPicker
      folders={FOLDERS}
      current={current}
      open={open}
      onOpenChange={setOpen}
      onPick={onPick}
      onCreate={onCreate}
      onRename={onRename}
      onDelete={onDelete}
      trigger={<button type="button">所在分类</button>}
    />
  );
}

/** 不传 = 当前在「科技」；显式传 undefined = 几个源不在同一主题 */
const setup = (...args: [current?: string | null]) => {
  const current = args.length ? args[0] : 'd1';
  const onPick = vi.fn();
  const onCreate = vi.fn();
  render(<Harness current={current} onPick={onPick} onCreate={onCreate} />);
  fireEvent.click(screen.getByRole('button', { name: '所在分类' }));
  const input = screen.getByRole('textbox', { name: '搜索或新建分类' });
  const type = (value: string) => fireEvent.change(input, { target: { value } });
  const enter = () => fireEvent.keyDown(input, { key: 'Enter' });
  const options = () => screen.queryAllByRole('option').map(o => o.textContent);
  return { onPick, onCreate, input, type, enter, options };
};
/** 传了 onRename 的选择器（管理订阅用的那种） */
const setupRename = () => {
  const onPick = vi.fn();
  const onCreate = vi.fn();
  const onRename = vi.fn();
  render(<Harness current="d1" onPick={onPick} onCreate={onCreate} onRename={onRename} />);
  fireEvent.click(screen.getByRole('button', { name: '所在分类' }));
  const startEdit = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: `给分类改名：${name}` }));
    return screen.getByRole('textbox', { name: '分类新名称' });
  };
  return { onPick, onCreate, onRename, startEdit };
};
const closed = () => waitFor(() => expect(screen.queryByRole('textbox', { name: '搜索或新建分类' })).not.toBeInTheDocument());

describe('topicPickerModel', () => {
  it('不同名才能新建（trim、大小写不敏感）；「未分类」等于选它', () => {
    expect(topicPickerModel(FOLDERS, '  ai 前沿 ').canCreate).toBe(false);
    expect(topicPickerModel(FOLDERS, 'ai').canCreate).toBe(true);
    expect(topicPickerModel(FOLDERS, '未分类')).toMatchObject({ canCreate: false, defaultValue: '__unfiled__' });
    expect(topicPickerModel(FOLDERS, '').canCreate).toBe(false);
  });
});

describe('TopicPicker', () => {
  it('打开即聚焦输入框；列出全部主题 + 未分类，当前主题打勾', () => {
    const { input, options } = setup('d1');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('placeholder', '搜索或新建分类…');
    expect(options()).toEqual(['科技', 'AI 前沿', '设计', '未分类']);
    expect(screen.getByRole('option', { name: '科技' })).toHaveAttribute('data-checked', 'true');
    expect(screen.getByRole('option', { name: '设计' })).toHaveAttribute('data-checked', 'false');
  });

  it('未分类的源：「未分类」打勾', () => {
    setup(null);
    expect(screen.getByRole('option', { name: '未分类' })).toHaveAttribute('data-checked', 'true');
  });

  it('选中的几个不在同一主题（current = undefined）：谁都不勾', () => {
    setup(undefined);
    for (const option of screen.getAllByRole('option')) expect(option).toHaveAttribute('data-checked', 'false');
  });

  it('输入过滤（大小写不敏感）；与任何主题都不同名时末尾出「新建主题「xxx」」', () => {
    const { type, options } = setup();
    type('ai');
    expect(options()).toEqual(['AI 前沿', '新建分类「ai」']);
    type(' AI 前沿 ');
    expect(options()).toEqual(['AI 前沿']);
    type('未分类');
    expect(options()).toEqual(['未分类']);
  });

  it('点别的主题立即移动并关；点当前主题只关', async () => {
    const first = setup('d1');
    fireEvent.click(screen.getByRole('option', { name: '设计' }));
    expect(first.onPick).toHaveBeenCalledWith('d3');
    await closed();

    fireEvent.click(screen.getByRole('button', { name: '所在分类' }));
    fireEvent.click(screen.getByRole('option', { name: '科技' }));
    expect(first.onPick).toHaveBeenCalledTimes(1);
    await closed();
  });

  it('回车：同名主题 → 选它（哪怕它不是第一个筛选结果）', () => {
    const { type, enter, onPick, onCreate } = setup('d1');
    type('设计');
    enter();
    expect(onPick).toHaveBeenCalledWith('d3');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('回车：没有同名但有筛选结果 → 第一个', () => {
    const first = setup('d1');
    first.type('a');
    first.enter();
    expect(first.onPick).toHaveBeenCalledWith('d2');
    expect(first.onCreate).not.toHaveBeenCalled();
  });

  it('回车：输入「未分类」等于选未分类，不新建', () => {
    const { type, enter, onPick, onCreate } = setup('d1');
    type('未分类');
    enter();
    expect(onPick).toHaveBeenCalledWith(null);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('回车：没有任何结果 → 新建（名字 trim 过）；点「新建主题」同样', () => {
    const { type, enter, onCreate, onPick } = setup('d1');
    type('  读书笔记 ');
    enter();
    expect(onCreate).toHaveBeenCalledWith('读书笔记');
    expect(onPick).not.toHaveBeenCalled();
  });

  it('点「+ 新建主题「xxx」」新建', () => {
    const { type, onCreate } = setup('d1');
    type('ai 产品');
    fireEvent.click(screen.getByRole('option', { name: /新建分类「ai 产品」/ }));
    expect(onCreate).toHaveBeenCalledWith('ai 产品');
  });

  it('Esc 关闭，不移动', async () => {
    const { input, onPick } = setup('d1');
    fireEvent.keyDown(input, { key: 'Escape' });
    await closed();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('不给 onRename：没有铅笔', () => {
    setup('d1');
    expect(screen.queryByRole('button', { name: /给分类改名/ })).not.toBeInTheDocument();
  });
});

describe('TopicPicker · 删除', () => {
  it('给了 onDelete：每个分类行铅笔旁有垃圾桶（悬停才出），「未分类」没有；点了删那个分类、不移动', () => {
    const onPick = vi.fn();
    const onDelete = vi.fn();
    render(<Harness current="d1" onPick={onPick} onCreate={vi.fn()} onRename={vi.fn()} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: '所在分类' }));
    expect(screen.getByRole('button', { name: '删除分类「设计」' })).toHaveClass('opacity-0', 'group-hover/topic:opacity-100');
    expect(screen.queryByRole('button', { name: '删除分类「未分类」' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '删除分类「设计」' }));
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('不给 onDelete：没有垃圾桶', () => {
    setupRename();
    expect(screen.queryByRole('button', { name: /^删除分类/ })).not.toBeInTheDocument();
  });
});

describe('TopicPicker · 改名', () => {
  it('每个主题行有铅笔（悬停才出），「未分类」没有', () => {
    setupRename();
    for (const name of ['科技', 'AI 前沿', '设计']) {
      expect(screen.getByRole('button', { name: `给分类改名：${name}` })).toHaveClass('opacity-0', 'group-hover/topic:opacity-100');
    }
    expect(screen.queryByRole('button', { name: '给分类改名：未分类' })).not.toBeInTheDocument();
  });

  it('回车保存（trim 过），不移动、弹层不关', async () => {
    const { startEdit, onRename, onPick } = setupRename();
    const input = startEdit('设计');
    expect(input).toHaveValue('设计');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: '  视觉设计 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith('d3', '视觉设计');
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: '分类新名称' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '搜索或新建分类' })).toBeInTheDocument();
  });

  it('失焦也保存', () => {
    const { startEdit, onRename } = setupRename();
    const input = startEdit('科技');
    fireEvent.change(input, { target: { value: '科技新闻' } });
    fireEvent.blur(input);
    expect(onRename).toHaveBeenCalledWith('d1', '科技新闻');
  });

  it('Esc 取消：不保存，弹层不关', async () => {
    const { startEdit, onRename } = setupRename();
    const input = startEdit('科技');
    fireEvent.change(input, { target: { value: '别的' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: '分类新名称' })).not.toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '搜索或新建分类' })).toBeInTheDocument();
  });

  it('空名或没改动：直接退出，不保存', () => {
    const { startEdit, onRename } = setupRename();
    let input = startEdit('科技');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('textbox', { name: '分类新名称' })).not.toBeInTheDocument();
    input = startEdit('科技');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('textbox', { name: '分类新名称' })).not.toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  it('与别的主题同名（trim、大小写不敏感）：不保存，提示「已有同名主题」，改了字提示消失', () => {
    const { startEdit, onRename } = setupRename();
    const input = startEdit('科技');
    fireEvent.change(input, { target: { value: ' ai 前沿 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('已有同名分类');
    expect(screen.getByRole('textbox', { name: '分类新名称' })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'AI 科技' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith('d1', 'AI 科技');
  });

  it('topicNameTaken：「未分类」也算重名；自己原来的名字不算', () => {
    expect(topicNameTaken(FOLDERS, 'd1', '未分类')).toBe(true);
    expect(topicNameTaken(FOLDERS, 'd1', ' 科技 ')).toBe(false);
    expect(topicNameTaken(FOLDERS, 'd1', '设计')).toBe(true);
  });
});
