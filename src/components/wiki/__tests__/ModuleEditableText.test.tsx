import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditableText } from '../ModuleEditableText';

let texts: Record<string, string>;
let editing: boolean;
let setText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  texts = {};
  editing = false;
  setText = vi.fn((id: string, value: string) => {
    texts = { ...texts, [id]: value };
    window.dispatchEvent(new Event('reading:texts'));
  });
  vi.stubGlobal('readingModule', { getText: (id: string, fallback: string) => texts[id] ?? fallback, isTextEditing: () => editing, setText });
});
afterEach(() => vi.unstubAllGlobals());
const edit = () => act(() => { editing = true; window.dispatchEvent(new Event('reading:text-editing')); });

describe('模块文字编辑', () => {
  it('普通模式显示原文，编辑保存后保留同一个 DOM；空文本及外部撤销可恢复', () => {
    const view = render(<EditableText id="title">原文</EditableText>);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    edit();
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '新标题\n第二行' } });
    expect(setText).toHaveBeenLastCalledWith('title', '新标题\n第二行');
    expect(screen.getByRole('textbox')).toBe(input);
    fireEvent.change(input, { target: { value: '' } });
    expect(texts.title).toBe('');
    act(() => { texts = {}; window.dispatchEvent(new Event('reading:texts')); });
    expect(input).toHaveValue('原文');
    view.unmount();
  });

  it('中文组合输入结束前不回写，超限失败保留已保存内容并提示', () => {
    const view = render(<EditableText id="body">说明</EditableText>);
    edit();
    const input = screen.getByRole('textbox');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '学习' } });
    expect(setText).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    expect(texts.body).toBe('学习');
    setText.mockImplementation(() => { throw new Error('模块文字最多 64 KB'); });
    fireEvent.change(input, { target: { value: '超限内容' } });
    expect(input).toHaveValue('学习');
    expect(screen.getByRole('alert')).toHaveTextContent('64 KB');
    view.unmount();
  });
});
