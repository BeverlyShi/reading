/**
 * 主题工作区最上面那一行：首页只有「‹ 主题」回主题列表；专注态是「‹」+ 书名 + 按下态的 ⤢ +「Esc 退出」，‹ 与 ⤢ 都退出专注。
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TopicWorkspaceHeader } from '../TopicWorkspaceHeader';

afterEach(cleanup);

describe('TopicWorkspaceHeader', () => {
  it('首页：只有「‹ 主题」，点了回主题列表；没有书名、⤢ 和「⋯」', () => {
    const onOpenTopicsRoot = vi.fn();
    render(<TopicWorkspaceHeader focus={null} onOpenTopicsRoot={onOpenTopicsRoot} />);
    fireEvent.click(screen.getByRole('button', { name: '主题' }));
    expect(onOpenTopicsRoot).toHaveBeenCalledOnce();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText('Esc 退出')).toBeNull();
  });

  it('专注态：「‹」+ 书名 + 按下态的 ⤢ 与「Esc 退出」；‹ 和 ⤢ 都退出', () => {
    const onExit = vi.fn();
    render(<TopicWorkspaceHeader focus={{ title: 'The Busy Brain Cure', onExit }} onOpenTopicsRoot={vi.fn()} />);
    expect(screen.getByText('The Busy Brain Cure')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Esc 退出')).toBeInTheDocument();
    const [back, maximize] = screen.getAllByRole('button', { name: '退出整屏阅读' });
    expect(maximize).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(back);
    fireEvent.click(maximize);
    expect(onExit).toHaveBeenCalledTimes(2);
  });
});
