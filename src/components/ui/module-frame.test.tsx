import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LayoutGrid } from 'lucide-react';
import { ModuleFrame } from './module-frame';

describe('ModuleFrame', () => {
  it('点标题收起：内容 aria-hidden、按钮消失、出概要，来源行一直在；再点展开', () => {
    render(
      <ModuleFrame icon={<LayoutGrid />} title="照片网格" summary="10月18日 – 10月22日" headerExtra={<span>引用自某照片集</span>} actions={<button type="button">添加</button>}>
        <p>正文</p>
      </ModuleFrame>,
    );
    expect(screen.getByRole('region', { name: '照片网格' })).toHaveClass('rounded-xl', 'border-border');
    const toggle = screen.getByRole('button', { name: '收起照片网格' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '添加' })).toBeTruthy();
    expect(screen.queryByText('10月18日 – 10月22日')).toBeNull();
    expect(screen.getByText('引用自某照片集')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle).toHaveAccessibleName('展开照片网格');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('button', { name: '添加' })).toBeNull();
    expect(screen.getByText('10月18日 – 10月22日')).toBeTruthy();
    expect(screen.getByText('引用自某照片集')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '添加' })).toBeTruthy();
  });

  it('全屏时不能收起', () => {
    render(<ModuleFrame icon={<LayoutGrid />} title="照片网格" collapsible={false}><p>正文</p></ModuleFrame>);
    const toggle = screen.getByRole('button', { name: '收起照片网格' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });
});
