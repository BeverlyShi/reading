/**
 * 正文里的书链接：摘录页那一行「原文位置」带着 `?pos=`，点了要连位置一起交出去；
 * 普通书链接照旧只给 book id（第二个参数不传，调用方行为不变）。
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
});
