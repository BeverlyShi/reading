import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TopicDocumentOutline } from '../TopicDocumentOutline';

describe('TopicDocumentOutline', () => {
  it('空正文显示提示，新增、改名和移除标题会同步目录', async () => {
    const body = document.createElement('div');
    render(<TopicDocumentOutline body={body} />);
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();

    const heading = document.createElement('h2');
    await act(async () => { heading.textContent = '学习目标'; body.append(heading); });
    expect(screen.getByRole('button', { name: '学习目标' })).toBeInTheDocument();
    await act(async () => { heading.firstChild!.textContent = '学习计划'; });
    expect(screen.queryByRole('button', { name: '学习目标' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '学习计划' })).toBeInTheDocument();
    await act(async () => { heading.remove(); });
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();
  });

  it('重名标题分别定位自身节点，不改写正文锚点', () => {
    const body = document.createElement('div');
    body.innerHTML = '<h2>关键问题</h2><p>内容</p><h3>关键问题</h3>';
    const headings = body.querySelectorAll('h2, h3');
    const firstScroll = vi.fn();
    const secondScroll = vi.fn();
    headings[0].scrollIntoView = firstScroll;
    headings[1].scrollIntoView = secondScroll;
    const original = body.innerHTML;
    render(<TopicDocumentOutline body={body} />);

    const links = screen.getAllByRole('button', { name: '关键问题' });
    fireEvent.click(links[0]);
    expect(firstScroll).toHaveBeenCalledExactlyOnceWith({ behavior: 'smooth', block: 'start' });
    expect(secondScroll).not.toHaveBeenCalled();
    fireEvent.click(links[1]);
    expect(secondScroll).toHaveBeenCalledExactlyOnceWith({ behavior: 'smooth', block: 'start' });
    expect(body.innerHTML).toBe(original);
  });

  it('切换正文后只观察新正文，移除正文后清空目录', async () => {
    const oldBody = document.createElement('div');
    oldBody.innerHTML = '<h2>旧文档</h2>';
    const newBody = document.createElement('div');
    newBody.innerHTML = '<h2>新文档</h2>';
    const { rerender } = render(<TopicDocumentOutline body={oldBody} />);
    rerender(<TopicDocumentOutline body={newBody} />);
    expect(screen.queryByRole('button', { name: '旧文档' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新文档' })).toBeInTheDocument();

    await act(async () => { oldBody.innerHTML = '<h2>旧文档的后续编辑</h2>'; });
    expect(screen.queryByRole('button', { name: '旧文档的后续编辑' })).not.toBeInTheDocument();
    await act(async () => { newBody.innerHTML = '<h2>新文档的后续编辑</h2>'; });
    expect(screen.getByRole('button', { name: '新文档的后续编辑' })).toBeInTheDocument();
    rerender(<TopicDocumentOutline body={null} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();
  });
});
