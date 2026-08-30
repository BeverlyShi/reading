import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { InputDialog } from '@/components/InputDialog';

describe('InputDialog', () => {
  const open = (props: Partial<React.ComponentProps<typeof InputDialog>> = {}) => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <InputDialog
        open
        title="新问题的标题"
        placeholder="想弄清楚的那个问题"
        onSubmit={onSubmit}
        onCancel={onCancel}
        {...props}
      />,
    );
    return { onSubmit, onCancel, input: screen.getByPlaceholderText('想弄清楚的那个问题') };
  };

  it('submits the trimmed value on Enter', () => {
    const { onSubmit, input } = open();
    fireEvent.change(input, { target: { value: '  为什么利率会影响估值  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('为什么利率会影响估值');
  });

  it('does not submit an empty value', () => {
    const { onSubmit, input } = open();
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('prefills the default value (rename case)', () => {
    const { input } = open({ defaultValue: '宏观' });
    expect(input).toHaveValue('宏观');
  });

  it('cancels without submitting', () => {
    const { onSubmit, onCancel } = open();
    fireEvent.click(screen.getByText('取消'));
    expect(onCancel).toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
