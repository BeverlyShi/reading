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
    mtimeMs: null,
    mergedFrom: [],
    relations: emptyRelations(),
    bookId: null,
    summary: '',
    outLinks: [],
    danglingLinks: [],
    linkNames: [],
    parseWarnings: [],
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
    render(<QuestionColumns questions={pages} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);
    expect(within(column('未解答')).getByText('久期是什么')).toBeTruthy();
    expect(within(column('未解答')).getByText('估值只看盈利吗')).toBeTruthy();
    expect(within(column('未解答')).getByText('2')).toBeTruthy();
    expect(within(column('部分回答')).getByText('利率如何影响估值')).toBeTruthy();
    expect(within(column('已回答')).getByText('通胀怎么传导')).toBeTruthy();
  });

  it('有创建日期才显示时间，缺失就整条不出', () => {
    render(<QuestionColumns questions={pages} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);
    expect(screen.getByText('8月3日创建')).toBeTruthy();
    expect(within(column('未解答')).queryByText(/创建$/)).toBeTruthy(); // 估值那张有日期
    expect(screen.queryByText('null创建')).toBeNull();
  });

  it('空列出轻空态，不放占位框', () => {
    render(<QuestionColumns questions={[question('孤零零', '未解答')]} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);
    expect(screen.getByText('还没有部分回答的问题')).toBeTruthy();
    expect(screen.getByText('还没有已回答的问题')).toBeTruthy();
  });

  it('编辑者头像组三态：只 AI / 只用户 / 两者都有', () => {
    const attribution = new Map([
      ['questions/久期是什么.md', { user: false, ai: true }],
      ['questions/估值只看盈利吗.md', { user: true, ai: false }],
      ['questions/通胀怎么传导.md', { user: true, ai: true }],
    ]);
    render(<QuestionColumns questions={pages} attribution={attribution} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);

    const card = (title: string) => screen.getByText(title).parentElement!;
    expect(within(card('久期是什么')).queryAllByTitle('AI 编辑')).toHaveLength(1);
    expect(within(card('久期是什么')).queryAllByTitle('你编辑过')).toHaveLength(0);
    expect(within(card('估值只看盈利吗')).queryAllByTitle('你编辑过')).toHaveLength(1);
    expect(within(card('估值只看盈利吗')).queryAllByTitle('AI 编辑')).toHaveLength(0);
    expect(within(card('通胀怎么传导')).queryAllByTitle('你编辑过')).toHaveLength(1);
    expect(within(card('通胀怎么传导')).queryAllByTitle('AI 编辑')).toHaveLength(1);
  });

  it('没有归属记录的卡片静默，不出头像', () => {
    render(<QuestionColumns questions={pages} attribution={new Map()} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);
    expect(screen.queryByTitle('AI 编辑')).toBeNull();
    expect(screen.queryByTitle('你编辑过')).toBeNull();
  });

  it('审查三态点：三态各出各的色与提示，没算出来的卡片不出点', () => {
    const reviewStates = new Map<string, 'never' | 'dirty' | 'clean'>([
      ['questions/久期是什么.md', 'never'],
      ['questions/估值只看盈利吗.md', 'dirty'],
      ['questions/通胀怎么传导.md', 'clean'],
    ]);
    render(<QuestionColumns questions={pages} reviewStates={reviewStates} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);

    const card = (title: string) => screen.getByText(title).parentElement!;
    expect(within(card('久期是什么')).getByTitle('从未审查').className).toContain('bg-muted-foreground/40');
    expect(within(card('估值只看盈利吗')).getByTitle('有未审查改动').className).toContain('bg-warning');
    expect(within(card('通胀怎么传导')).getByTitle('已审查').className).toContain('bg-success');
    // 利率那张没有状态：三枚提示各只有一处
    expect(screen.queryAllByTitle('从未审查')).toHaveLength(1);
    expect(within(card('利率如何影响估值')).queryByTitle(/审查/)).toBeNull();
  });

  it('没有审查状态的清单静默，一枚点都不出', () => {
    render(<QuestionColumns questions={pages} reviewStates={new Map()} onOpen={vi.fn()} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);
    expect(screen.queryByTitle('从未审查')).toBeNull();
    expect(screen.queryByTitle('有未审查改动')).toBeNull();
    expect(screen.queryByTitle('已审查')).toBeNull();
  });

  it('点卡片带 rel 回调', () => {
    const onOpen = vi.fn();
    render(<QuestionColumns questions={pages} onOpen={onOpen} onDelete={vi.fn()} onMoveStatus={vi.fn()} />);
    fireEvent.click(screen.getByText('利率如何影响估值'));
    expect(onOpen).toHaveBeenCalledWith('questions/利率如何影响估值.md');
  });
});
