/**
 * 正文里的书链接：不带别名的是摘录条目的段尾角标（画成小图标，点了连位置一起交出去），
 * 带别名的仍是一段普通链接文字（老格式摘录条目的「原文位置」行就是这么写的）。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

import { WikiEditor } from '@/components/wiki/WikiEditor';

const POSITION = 'epubcfi(/6/14!/4/2,/1:0,/1:12)';

function renderBody(body: string, onOpenBook = vi.fn()) {
  render(<WikiEditor body={body} readOnly names={new Map()} rel="excerpts/某本书.md" onOpenBook={onOpenBook} onOpenPage={vi.fn()} />);
  return onOpenBook;
}

describe('正文里的书链接', () => {
  it('带位置的「原文位置」：把解码后的位置一起给出去', async () => {
    const onOpenBook = renderBody(`[[book:b1?pos=${encodeURIComponent(POSITION)}|原文位置]]`);
    const link = await waitFor(() => screen.getByText('原文位置'));
    link.click();
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1', { position: POSITION });
  });

  it('不带位置的书链接：只给 book id', async () => {
    const onOpenBook = renderBody('[[book:b1|某本书]]');
    const link = await waitFor(() => screen.getByText('某本书'));
    link.click();
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1');
  });

  it('不带别名的书角标：画成角标而不是裸文本，点了连位置一起交出去', async () => {
    const onOpenBook = renderBody(`原文一段 [[book:b1?pos=${encodeURIComponent(POSITION)}]]`);
    const mark = await waitFor(() => screen.getByLabelText('原文 · 跳到原文位置'));
    expect(mark.tagName).toBe('SUP');
    expect(screen.queryByText(/\[\[book:/)).not.toBeInTheDocument();
    mark.click();
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1', { position: POSITION });
  });

  it('没有位置的书角标（转写稿）：提示只说「原文」，点了只给 book id', async () => {
    const onOpenBook = renderBody('原文一段 [[book:b1]]');
    const mark = await waitFor(() => screen.getByLabelText('原文'));
    mark.click();
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1');
  });

  it('书角标不参与页面出处的序号计数', async () => {
    renderBody('一段 [[某页#^aaa111]] 又一段 [[book:b1]] 再一段 [[某页#^bbb222]]');
    await waitFor(() => screen.getByLabelText('原文'));
    expect(screen.getAllByText(/^[12]$/).map(node => node.textContent)).toEqual(['1', '2']);
  });
});
