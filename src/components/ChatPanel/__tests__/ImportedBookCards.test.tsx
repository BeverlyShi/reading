/**
 * ImportedBookCards.test.tsx — 对话内导入的书卡片
 *
 * 重点钉「宽度不许被内容撑开」这条：卡片的宿主气泡是 items-start 的列 flex，
 * 不给定宽就按 shrink-to-fit 算，长英文标题会把整张卡顶出面板右边界（实测过）。
 * jsdom 不做布局，测不了真实像素，所以退而钉住那条约束链上的类名与截断契约——
 * 这几个类被谁顺手删掉，用例就红。
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ImportedBookCards } from '../components/ImportedBookCards';
import type { ImportedBookCard } from '@/services/agentV2/protocol';

const LONG_TITLE = '/show-me: compact visual representations for coding agents';

const card = (over: Partial<ImportedBookCard> = {}): ImportedBookCard => ({
  bookId: 'b1',
  title: LONG_TITLE,
  format: 'article',
  status: 'imported',
  topicName: 'AI 编程与工具',
  ...over,
});

describe('ImportedBookCards · 宽度约束', () => {
  it('外层给定宽，不走 shrink-to-fit（否则长标题会把卡片顶出面板）', () => {
    const { container } = render(<ImportedBookCards books={[card()]} />);
    const root = container.firstElementChild!;
    expect(root.className).toContain('w-full');
    expect(root.className).toContain('min-w-0');
  });

  it('卡片本体不许超出外层，且自己裁掉溢出', () => {
    render(<ImportedBookCards books={[card()]} />);
    const button = screen.getByRole('button');
    expect(button.className).toContain('w-full');
    expect(button.className).toContain('min-w-0');
    expect(button.className).toContain('max-w-full');
    expect(button.className).toContain('overflow-hidden');
  });

  it('标题单行省略号截断，并把全名挂在 title 上供悬停查看', () => {
    render(<ImportedBookCards books={[card()]} />);
    const title = screen.getByText(LONG_TITLE);
    expect(title.className).toContain('truncate');
    expect(title.getAttribute('title')).toBe(LONG_TITLE);
    // 截断要生效，中间那层必须解除 flex 子项的 min-width:auto
    expect(title.parentElement!.className).toContain('min-w-0');
    expect(title.parentElement!.className).toContain('overflow-hidden');
  });

  it('主题 chip 用 inline-block 截断——inline-flex 里 text-overflow 不生效', () => {
    render(<ImportedBookCards books={[card()]} />);
    const chip = screen.getByText('AI 编程与工具');
    expect(chip.className).toContain('inline-block');
    expect(chip.className).toContain('truncate');
    expect(chip.className).toContain('max-w-[150px]');
  });

  it('「正在建立索引中」那行也能截断，不把 meta 行顶宽', () => {
    render(<ImportedBookCards books={[card()]} />);
    const sub = screen.getByText('正在建立索引中');
    expect(sub.className).toContain('truncate');
    expect(sub.className).toContain('min-w-0');
  });

  it('多本紧凑模式走同一套约束（每张卡都 w-full + 截断）', () => {
    render(
      <ImportedBookCards
        books={[card(), card({ bookId: 'b2', title: `${LONG_TITLE} 2`, topicName: null })]}
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    for (const b of buttons) {
      expect(b.className).toContain('w-full');
      expect(b.className).toContain('min-w-0');
      expect(b.className).toContain('overflow-hidden');
    }
    expect(screen.getByText(LONG_TITLE).className).toContain('truncate');
    expect(screen.getByText(`${LONG_TITLE} 2`).className).toContain('truncate');
  });

  it('没有主题时不渲染 chip（转写中的书还没有主题）', () => {
    render(<ImportedBookCards books={[card({ status: 'transcribing', topicName: undefined })]} />);
    expect(screen.queryByText('AI 编程与工具')).toBeNull();
    expect(screen.getByText('正在转写中，完成后自动归类')).toBeTruthy();
  });
});
