/**
 * ReviewAnnotation.test.tsx — 审查零件（问题导向知识库 · 批 4b）
 *
 * 组件本身只管画，动作的方向（保留落快照 / 撤销写盘）钉在 WikiReadingView.test.tsx。
 * 这里盯两件容易漏的事：横幅的计数与「一条都没有时整条不占位」，以及三类条目各自的样子。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { ReviewAnnotation, ReviewBanner } from '@/components/wiki/ReviewAnnotation';
import { emptyRelations } from '@/services/wiki/frontmatter';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import type { WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';

function page(title: string, type: WikiPageType): WikiPage {
  return {
    rel: `${type}s/${title}.md`,
    type,
    title,
    status: '未解答',
    createdAt: null,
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

function change(over: Partial<ReviewChange> = {}): ReviewChange {
  return {
    id: 'c1',
    kind: 'rewritten',
    oldText: '旧的一段',
    newText: '新的一段',
    anchorIndex: 1,
    snapshotIndex: 1,
    isFrontmatter: false,
    ...over,
  };
}

describe('ReviewBanner', () => {
  const pages = [page('久期是什么', 'question'), page('折现率', 'concept')];

  it('不报页数，展开后能跳到页面（问题之外的类型也算）', () => {
    const onOpenPage = vi.fn();
    render(<ReviewBanner pages={pages} onOpenPage={onOpenPage} />);
    expect(screen.getByText('有页面存在未审查改动')).toBeTruthy();
    expect(screen.queryByText(/\d/)).toBeNull();
    fireEvent.click(screen.getByText('有页面存在未审查改动'));
    fireEvent.click(screen.getByTitle('concepts/折现率.md'));
    expect(onOpenPage).toHaveBeenCalledWith('concepts/折现率.md');
  });

  it('一个都没有时整条不渲染，不占位', () => {
    const { container } = render(<ReviewBanner pages={[]} onOpenPage={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('ReviewAnnotation', () => {
  it('原生节点批注展示可读正文，属性变化也有提示', () => {
    const node = { type: 'image', attrs: { src: 'picture.png', alt: '图片', width: 200 } };
    const { container } = render(<ReviewAnnotation
      change={change({
        isTiptap: true,
        oldText: JSON.stringify(node),
        newText: JSON.stringify({ ...node, attrs: { ...node.attrs, width: 400 } }),
      })}
      busy={false}
      onAccept={vi.fn()}
      onRevert={vi.fn()}
    />);
    expect(screen.getByText('格式或属性已更新')).toBeTruthy();
    expect(screen.getAllByText('![图片](picture.png)')).toHaveLength(2);
    expect(container.textContent).not.toContain('"attrs"');
  });

  it('改写：原来与现在都出，两枚按钮各触发各的动作', () => {
    const onAccept = vi.fn();
    const onRevert = vi.fn();
    render(<ReviewAnnotation change={change()} busy={false} onAccept={onAccept} onRevert={onRevert} />);
    expect(screen.getByText('原来')).toBeTruthy();
    expect(screen.getByText('现在')).toBeTruthy();
    fireEvent.click(screen.getByText('✓ 保留'));
    fireEvent.click(screen.getByText('✗ 撤销'));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onRevert).toHaveBeenCalledTimes(1);
  });

  it('新增只有现在，删除只有原来', () => {
    const { unmount } = render(
      <ReviewAnnotation
        change={change({ kind: 'added', oldText: undefined })}
        busy={false}
        onAccept={vi.fn()}
        onRevert={vi.fn()}
      />,
    );
    expect(screen.getByText('新增')).toBeTruthy();
    expect(screen.queryByText('原来')).toBeNull();
    unmount();

    render(
      <ReviewAnnotation
        change={change({ kind: 'removed', newText: undefined })}
        busy={false}
        onAccept={vi.fn()}
        onRevert={vi.fn()}
      />,
    );
    expect(screen.getByText('删除')).toBeTruthy();
    expect(screen.queryByText('现在')).toBeNull();
  });

  it('处理中两枚按钮都禁用，防重复点', () => {
    render(<ReviewAnnotation change={change()} busy onAccept={vi.fn()} onRevert={vi.fn()} />);
    expect(screen.getByText('✓ 保留').hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('✗ 撤销').hasAttribute('disabled')).toBe(true);
  });
});
