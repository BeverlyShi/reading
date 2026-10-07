/**
 * InlineTopicTitle.test.tsx — 原地改名：点标题进编辑并全选、回车提交、Esc 取消、组字中回车不提交、
 * 重名报错且回车不提交、失焦（合法提交 / 有错还原）、提交失败留在编辑态显示错误。
 */
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InlineTopicTitle } from '../InlineTopicTitle';

const validate = (next: string) => (next === '已有' ? `已有同名主题「${next}」` : null);

/** 带 editing state 的宿主：成功提交后退出编辑，模拟页面的 editingRel */
function Host({ onCommit, onCancel, onOuterClick }: {
  onCommit: (next: string) => Promise<string | null>;
  onCancel?: () => void;
  onOuterClick?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('原标题');
  return (
    <div onClick={onOuterClick}>
      <InlineTopicTitle
        title={title}
        editing={editing}
        onStartEdit={() => setEditing(true)}
        validate={validate}
        onCommit={async next => {
          const error = await onCommit(next);
          if (!error) { setTitle(next); setEditing(false); }
          return error;
        }}
        onCancel={() => { onCancel?.(); setEditing(false); }}
      />
    </div>
  );
}

function setup(commit: (next: string) => Promise<string | null> = async () => null) {
  const onCommit = vi.fn(commit);
  const onCancel = vi.fn();
  const onOuterClick = vi.fn();
  render(<Host onCommit={onCommit} onCancel={onCancel} onOuterClick={onOuterClick} />);
  const start = () => {
    fireEvent.click(screen.getByRole('button', { name: '重命名：原标题' }));
    return screen.getByRole('textbox', { name: '主题名称' }) as HTMLInputElement;
  };
  return { onCommit, onCancel, onOuterClick, start };
}

describe('InlineTopicTitle', () => {
  it('点标题进入编辑：输入框聚焦并全选，点击不冒泡', () => {
    const { start, onOuterClick } = setup();
    const input = start();
    expect(onOuterClick).not.toHaveBeenCalled();
    expect(input).toHaveValue('原标题');
    expect(input).toHaveFocus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
    fireEvent.click(input);
    expect(onOuterClick).not.toHaveBeenCalled();
  });

  it('回车提交 trim 后的新标题，成功后回到显示态', async () => {
    const { start, onCommit } = setup();
    const input = start();
    fireEvent.change(input, { target: { value: '  新标题 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('新标题');
    expect(await screen.findByRole('button', { name: '重命名：新标题' })).toBeInTheDocument();
  });

  it('没改动或清空后回车 = 取消，不提交', () => {
    const { start, onCommit, onCancel } = setup();
    fireEvent.keyDown(start(), { key: 'Enter' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    const input = start();
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Esc 取消，标题不变', () => {
    const { start, onCommit, onCancel } = setup();
    const input = start();
    fireEvent.change(input, { target: { value: '改了' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '重命名：原标题' })).toBeInTheDocument();
  });

  it('输入法组字中的回车不提交', () => {
    const { start, onCommit } = setup();
    const input = start();
    fireEvent.change(input, { target: { value: '新' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toBeInTheDocument();
  });

  it('重名实时报错、标红，回车不提交，改掉后错误消失', () => {
    const { start, onCommit } = setup();
    const input = start();
    fireEvent.change(input, { target: { value: '已有' } });
    expect(screen.getByRole('alert')).toHaveTextContent('已有同名主题「已有」');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '已有二' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('失焦：有改动且合法就提交，有错就静默还原', async () => {
    const { start, onCommit, onCancel } = setup();
    let input = start();
    fireEvent.change(input, { target: { value: '已有' } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '重命名：原标题' })).toBeInTheDocument();

    input = start();
    fireEvent.change(input, { target: { value: '失焦提交' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith('失焦提交');
    expect(await screen.findByRole('button', { name: '重命名：失焦提交' })).toBeInTheDocument();
  });

  it('提交中输入框禁用并转圈；失败显示错误、留在编辑态', async () => {
    let resolve!: (value: string | null) => void;
    const { start } = setup(() => new Promise(r => { resolve = r; }));
    const input = start();
    fireEvent.change(input, { target: { value: '新标题' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toBeDisabled();
    expect(screen.getByLabelText('正在重命名')).toBeInTheDocument();
    fireEvent.blur(input);
    await act(async () => { resolve('磁盘写不进去'); });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('磁盘写不进去'));
    expect(input).toBeEnabled();
    expect(input).toHaveValue('新标题');
    expect(screen.queryByLabelText('正在重命名')).toBeNull();
  });
});
