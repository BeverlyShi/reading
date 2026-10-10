/**
 * 主题工作区头部的专注态：面包屑接「/ 书名」+ 按下态的 ⤢ +「Esc 退出」，主题名变可点，⤢ 与主题名都退出专注。
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { TopicWorkspaceHeader } from '../TopicWorkspaceHeader';

afterEach(cleanup);

async function renderHeader(focus?: { title: string; onExit: () => void } | null) {
  const index = await buildWikiIndex({ listTree: async () => [], readFile: async () => '' });
  render(
    <TopicWorkspaceHeader
      title="美债"
      topicRel="questions/美债.md"
      index={index}
      activeRel={null}
      status="部分回答"
      pinned={false}
      editable
      focus={focus}
      onOpenTopicsRoot={vi.fn()}
      onSetStatus={vi.fn()}
      onTogglePin={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
}

describe('TopicWorkspaceHeader · 专注态', () => {
  it('不在专注态：主题名是当前页，没有书名与 ⤢', async () => {
    await renderHeader(null);
    expect(screen.getByRole('heading', { name: '美债' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('button', { name: '退出整屏阅读' })).toBeNull();
    expect(screen.queryByText('Esc 退出')).toBeNull();
  });

  it('专注态：接书名、按下态的 ⤢ 与「Esc 退出」；⤢ 和主题名都退出', async () => {
    const onExit = vi.fn();
    await renderHeader({ title: 'The Busy Brain Cure', onExit });
    expect(screen.getByText('The Busy Brain Cure')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Esc 退出')).toBeInTheDocument();
    const exit = screen.getByRole('button', { name: '退出整屏阅读' });
    expect(exit).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(exit);
    fireEvent.click(screen.getByRole('button', { name: '美债' }));
    expect(onExit).toHaveBeenCalledTimes(2);
  });
});
