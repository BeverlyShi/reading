/**
 * NewKnowledgeDialog.test.tsx — 起名弹窗：六种状态的提示与主按钮、说明行的主题数、相近列表与「挂过来」、
 * 回车提交与组字中不提交、取消。索引用真的 buildWikiIndex。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { NewKnowledgeDialog, type NewKnowledgeTarget } from '../NewKnowledgeDialog';

const files: Record<string, string> = {
  'questions/主题一.md': '---\nbook_ids: [b1]\n---\n\n',
  'questions/主题二.md': '---\nbook_ids: [b1]\n---\n\n',
  'questions/主题三.md': '---\nbook_ids: [b2]\n---\n\n',
  'sources/来源.md': '---\nbook_id: b1\n---\n\n[[上下文工程]]',
  'concepts/上下文工程.md': '正文',
  'concepts/工程.md': '正文',
  'concepts/Harness.md': '---\nbook_ids: [b2]\n---\n\n正文',
  'concepts/Harness 层.md': '---\nbook_ids: [b1]\n---\n\n正文',
  'entities/Anthropic.md': '正文',
};

let index: WikiIndex;
beforeEach(async () => {
  index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
});

function renderDialog(target: NewKnowledgeTarget | null, overrides: Partial<React.ComponentProps<typeof NewKnowledgeDialog>> = {}) {
  const props = {
    target,
    index,
    onCancel: vi.fn(),
    onCreate: vi.fn(),
    onAttach: vi.fn(),
    onOpen: vi.fn(),
    ...overrides,
  };
  const view = render(<NewKnowledgeDialog {...props} />);
  return { props, view };
}

const concept = (bookId = 'b1', bookTitle = '第一本书'): NewKnowledgeTarget => ({ kind: 'concept', bookId, bookTitle });
const input = () => screen.getByRole('textbox');
const hint = () => screen.getByRole('status');
const primary = () => {
  const buttons = within(screen.getByRole('dialog')).getAllByRole('button');
  return buttons[buttons.length - 1];
};
const type = (value: string) => fireEvent.change(input(), { target: { value } });

describe('NewKnowledgeDialog', () => {
  it('标题、说明、placeholder；打开即聚焦；资料在多个主题里时写出主题数', async () => {
    renderDialog(concept());
    expect(screen.getByRole('heading', { name: '新建概念' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('挂到「第一本书」下。这份资料在 2 个主题里，新概念会同时出现在这些主题。');
    expect(input()).toHaveAttribute('placeholder', '概念名，比如：上下文工程');
    await waitFor(() => expect(input()).toHaveFocus());
  });

  it('只在 1 个主题里不追加；不在任何主题里写「还没放进主题」；实体的 placeholder；书名截 30 字', () => {
    const { view } = renderDialog(concept('b2', '一'.repeat(40)));
    expect(screen.getByRole('dialog')).toHaveTextContent(`挂到「${'一'.repeat(30)}…」下。`);
    expect(screen.getByRole('dialog')).not.toHaveTextContent('个主题里');
    view.unmount();

    renderDialog({ kind: 'entity', bookId: 'b9', bookTitle: '孤书' });
    expect(screen.getByRole('heading', { name: '新建实体' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('挂到「孤书」下。这份资料还没放进主题。');
    expect(input()).toHaveAttribute('placeholder', '实体名，比如：Anthropic');
  });

  it('六种状态的提示与主按钮', () => {
    const { props } = renderDialog(concept());
    expect(hint()).toHaveTextContent('名字就是这一页的身份，全库唯一。库里已有同名概念时，会直接挂过来。');
    expect(primary()).toHaveTextContent('新建');
    expect(primary()).toBeDisabled();

    type('a:b');
    expect(hint()).toHaveTextContent('名字里不能有 / \\ : * ? " < > |，也不能以 . 开头');
    expect(hint()).toHaveClass('text-destructive');
    expect(primary()).toBeDisabled();

    type('主题一');
    expect(hint()).toHaveTextContent('「主题一」已经是一个主题的名字。页面名字全库不能重复，换一个吧。');
    expect(primary()).toHaveTextContent('新建');
    expect(primary()).toBeDisabled();

    type('harness');
    expect(hint()).toHaveTextContent('库里已有概念「Harness」。挂过来就行，不会多出一份。');
    expect(primary()).toHaveTextContent('挂到这份资料下');
    fireEvent.click(primary());
    expect(props.onAttach).toHaveBeenCalledWith('concepts/Harness.md');

    type('上下文工程');
    expect(hint()).toHaveTextContent('「上下文工程」已经挂在这份资料下了。');
    expect(primary()).toHaveTextContent('打开');
    fireEvent.click(primary());
    expect(props.onOpen).toHaveBeenCalledWith('concepts/上下文工程.md');

    type('  提示词  ');
    expect(hint()).toHaveTextContent('会新建概念「提示词」，建好直接打开编辑。');
    expect(primary()).toHaveTextContent('新建');
    expect(primary()).toBeEnabled();
    fireEvent.click(primary());
    expect(props.onCreate).toHaveBeenCalledWith('提示词');
  });

  it('列表：「库里已有」命中行 + 「相近的概念」，未挂的「挂过来」、已挂的写「已挂在这里」', () => {
    const { props } = renderDialog(concept());
    type('harness');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('库里已有');
    const hit = screen.getAllByRole('group', { name: 'Harness' })[0];
    expect(within(hit).getByText('已在用')).toBeInTheDocument();
    expect(hit).not.toHaveTextContent(/\d/);
    expect(dialog).toHaveTextContent('相近的概念');
    const near = screen.getByRole('group', { name: 'Harness 层' });
    expect(near).toHaveTextContent('已在用');
    expect(near).not.toHaveTextContent(/\d/);
    expect(near).toHaveTextContent('已挂在这里');

    type('工程');
    const other = screen.getByRole('group', { name: '上下文工程' });
    expect(other).toHaveTextContent('已挂在这里');

    renderDialog(concept('b2', '第二本书'), { onAttach: props.onAttach });
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[inputs.length - 1], { target: { value: '工程' } });
    const groups = screen.getAllByRole('group', { name: '上下文工程' });
    fireEvent.click(within(groups[groups.length - 1]).getByRole('button', { name: '挂过来' }));
    expect(props.onAttach).toHaveBeenCalledWith('concepts/上下文工程.md');
  });

  it('busy 时主按钮与「挂过来」都禁用', () => {
    renderDialog(concept('b2', '第二本书'), { busy: true });
    type('工程');
    expect(primary()).toBeDisabled();
    expect(within(screen.getByRole('group', { name: '上下文工程' })).getByRole('button', { name: '挂过来' })).toBeDisabled();
  });

  it('回车 = 主按钮；输入法组字中回车不提交；不可提交时回车无事发生', () => {
    const { props } = renderDialog(concept());
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(props.onCreate).not.toHaveBeenCalled();

    type('提示词');
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    expect(props.onCreate).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(props.onCreate).toHaveBeenCalledWith('提示词');

    type('Harness');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(props.onAttach).toHaveBeenCalledWith('concepts/Harness.md');
  });

  it('取消与 Esc 都走 onCancel；重新打开时输入清空', () => {
    const { props, view } = renderDialog(concept());
    type('提示词');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledTimes(2);

    view.rerender(<NewKnowledgeDialog {...props} target={null} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.rerender(<NewKnowledgeDialog {...props} target={concept()} />);
    expect(input()).toHaveValue('');
  });
});
