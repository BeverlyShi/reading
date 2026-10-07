/**
 * TopicFolderCard.test.tsx — 文件夹卡的纸张内容（封面图 / 标题兜底 / 空主题）与翻盖计数，点文件夹打开主题、点标题原地改名。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { TopicFolderCard } from '../TopicFolderCard';

const book = (id: string, overrides: Partial<Book> = {}): Book => ({
  id, filePath: `/${id}`, title: `资料${id}`, author: '', language: 'zh', format: 'article', createdAt: 1, ...overrides,
});

const page = { rel: 'questions/研究.md', title: '研究', status: '部分回答' } as WikiPage;

function renderCard(materials: Book[], editing = false) {
  const onOpen = vi.fn();
  const onStartRename = vi.fn();
  const { container, unmount } = render(
    <TopicFolderCard
      page={page}
      materials={materials}
      pinned={false}
      editing={editing}
      onOpen={onOpen}
      onTogglePin={vi.fn()}
      onSetStatus={vi.fn()}
      onDelete={vi.fn()}
      onStartRename={onStartRename}
      validateRename={() => null}
      onCommitRename={vi.fn(async () => null)}
      onCancelRename={vi.fn()}
    />,
  );
  return { container, unmount, onOpen, onStartRename, cover: container.querySelector<HTMLElement>('.topic-folder__paper--cover')! };
}

describe('TopicFolderCard', () => {
  it('第一份资料有封面时封面纸渲染图片，加载失败退回标题', () => {
    const { cover } = renderCard([book('b1', { coverData: 'data:image/png;base64,xx', format: 'epub' }), book('b2', { format: 'pdf' })]);
    const img = cover.querySelector('img')!;
    expect(img).toHaveAttribute('src', 'data:image/png;base64,xx');
    expect(cover).toHaveClass('topic-folder__paper--epub');
    fireEvent.error(img);
    expect(cover.querySelector('img')).toBeNull();
    expect(cover).toHaveTextContent('资料b1');
  });

  it('没有封面时封面纸显示资料标题，中间纸带第二份资料的类型色', () => {
    const { container, cover } = renderCard([book('b1'), book('b2', { format: 'transcript' })]);
    expect(cover.querySelector('img')).toBeNull();
    expect(cover).toHaveTextContent('资料b1');
    expect(container.querySelector('.topic-folder__paper--middle')).toHaveClass('topic-folder__paper--transcript');
  });

  it('翻盖上不写资料数与主题页数', () => {
    const { container } = renderCard([book('b1'), book('b2')]);
    expect(container.querySelector('.topic-folder__flap')).toHaveTextContent('');
    expect(container).not.toHaveTextContent(/份资料|篇文档|篇主题页/);
  });

  it('空主题：三张都是横线纸，封面纸不显示标题', () => {
    const { container, cover } = renderCard([]);
    expect(container.querySelectorAll('.topic-folder__paper > .topic-folder__lines')).toHaveLength(3);
    expect(cover.textContent).toBe('');
    expect(container.querySelector('.topic-folder__paper--typed')).toBeNull();
  });

  it('点文件夹打开主题', () => {
    const { container, onOpen } = renderCard([book('b1')]);
    fireEvent.click(container.querySelector('.topic-folder')!);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('点标题进入改名、不打开主题；改名中卡片不可拖，标题变成输入框', () => {
    const first = renderCard([book('b1')]);
    fireEvent.click(screen.getByRole('button', { name: '重命名：研究' }));
    expect(first.onStartRename).toHaveBeenCalledTimes(1);
    expect(first.onOpen).not.toHaveBeenCalled();
    expect(first.container.querySelector('[data-topic-card]')).toHaveAttribute('draggable', 'true');
    first.unmount();

    const { container } = renderCard([book('b1')], true);
    expect(container.querySelector('[data-topic-card]')).toHaveAttribute('draggable', 'false');
    expect(screen.getByRole('textbox', { name: '主题名称' })).toHaveValue('研究');
  });
});
