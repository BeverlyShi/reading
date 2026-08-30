import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

import { QuestionColumns } from '@/components/wiki/QuestionColumns';
import { emptyRelations, type QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';

function question(title: string, status: QuestionStatus, createdAt: string | null = null): WikiPage {
  return {
    rel: `questions/${title}.md`,
    type: 'question',
    title,
    status,
    createdAt,
    mergedFrom: [],
    relations: emptyRelations(),
    bookId: null,
    outLinks: [],
    danglingLinks: [],
  };
}

/** 某一列（按列头文字定位）的容器 */
function column(status: QuestionStatus): HTMLElement {
  return screen.getByText(status).closest('div')!.parentElement!;
}

describe('QuestionColumns', () => {
  const pages = [
    question('利率如何影响估值', '部分回答', '2026-08-03'),
    question('久期是什么', '未解答'),
    question('估值只看盈利吗', '未解答', '2026-07-01'),
    question('通胀怎么传导', '已回答', '2026-06-15'),
  ];

  it('三列固定顺序，卡片按状态落列并显示计数', () => {
    render(<QuestionColumns questions={pages} onOpen={vi.fn()} />);
    expect(within(column('未解答')).getByText('久期是什么')).toBeTruthy();
    expect(within(column('未解答')).getByText('估值只看盈利吗')).toBeTruthy();
    expect(within(column('未解答')).getByText('2')).toBeTruthy();
    expect(within(column('部分回答')).getByText('利率如何影响估值')).toBeTruthy();
    expect(within(column('已回答')).getByText('通胀怎么传导')).toBeTruthy();
  });

  it('有创建日期才显示时间，缺失就整条不出', () => {
    render(<QuestionColumns questions={pages} onOpen={vi.fn()} />);
    expect(screen.getByText('8月3日创建')).toBeTruthy();
    expect(within(column('未解答')).queryByText(/创建$/)).toBeTruthy(); // 估值那张有日期
    expect(screen.queryByText('null创建')).toBeNull();
  });

  it('空列出轻空态，不放占位框', () => {
    render(<QuestionColumns questions={[question('孤零零', '未解答')]} onOpen={vi.fn()} />);
    expect(screen.getByText('还没有部分回答的问题')).toBeTruthy();
    expect(screen.getByText('还没有已回答的问题')).toBeTruthy();
  });

  it('点卡片带 rel 回调', () => {
    const onOpen = vi.fn();
    render(<QuestionColumns questions={pages} onOpen={onOpen} />);
    fireEvent.click(screen.getByText('利率如何影响估值'));
    expect(onOpen).toHaveBeenCalledWith('questions/利率如何影响估值.md');
  });
});
