import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PresentationLockMenu } from '../PresentationLockMenu';

describe('PresentationLockMenu', () => {
  it('没有可锁定基线时不显示', () => {
    const { container } = render(<PresentationLockMenu onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('显示布局锁与呈现锁，并传递 CAS 期望值', async () => {
    const onChange = vi.fn().mockResolvedValue(undefined);
    render(<PresentationLockMenu layout={false} presentation onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'AI 布局与呈现保护' }));
    const layout = screen.getByRole('menuitemcheckbox', { name: /布局锁/ });
    const presentation = screen.getByRole('menuitemcheckbox', { name: /呈现锁/ });
    expect(layout).toHaveAttribute('aria-checked', 'false');
    expect(presentation).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(layout);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('layout', false, true));
  });

  it('区域标题条使用始终可见的区域按钮样式', () => {
    render(<PresentationLockMenu variant="region" layout={false} onChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'AI 布局与呈现保护' });
    expect(trigger).toHaveClass('tpl-region-btn');
    expect(trigger).not.toHaveClass('writing-card-head-btn');
  });
});
