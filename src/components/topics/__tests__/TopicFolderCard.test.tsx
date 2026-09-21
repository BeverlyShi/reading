/**
 * TopicFolderCard.test.tsx — 文件夹卡的纸张内容（封面图 / 标题兜底 / 空主题）与翻盖计数，点文件夹打开主题。
 */
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { TopicFolderCard } from '../TopicFolderCard';

const book = (id: string, overrides: Partial<Book> = {}): Book => ({
  id, filePath: `/${id}`, title: `资料${id}`, author: '', language: 'zh', format: 'article', createdAt: 1, ...overrides,
});

const page = { rel: 'questions/研究.md', title: '研究', status: '部分回答' } as WikiPage;

function renderCard(materials: Book[], outputCount = 0) {
  const onOpen = vi.fn();
  const { container } = render(
    <TopicFolderCard
      page={page}
      materials={materials}
      outputCount={outputCount}
      pinned={false}
      edited={null}
      onOpen={onOpen}
      onTogglePin={vi.fn()}
      onSetStatus={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  return { container, onOpen, cover: container.querySelector<HTMLElement>('.topic-folder__paper--cover')! };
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

  it('翻盖写资料数与文档数；没有文档时不写后半截', () => {
    const { container } = renderCard([book('b1'), book('b2')], 3);
    expect(container.querySelector('.topic-folder__meta')).toHaveTextContent('2 份资料 · 3 篇主题页');
  });

  it('空主题：三张都是横线纸，封面纸不显示标题，计数只写 0 份资料', () => {
    const { container, cover } = renderCard([]);
    expect(container.querySelectorAll('.topic-folder__paper > .topic-folder__lines')).toHaveLength(3);
    expect(cover.textContent).toBe('');
    expect(container.querySelector('.topic-folder__paper--typed')).toBeNull();
    const meta = container.querySelector('.topic-folder__meta')!;
    expect(meta).toHaveTextContent('0 份资料');
    expect(meta).not.toHaveTextContent('篇主题页');
  });

  it('点文件夹打开主题', () => {
    const { container, onOpen } = renderCard([book('b1')]);
    fireEvent.click(container.querySelector('.topic-folder')!);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
