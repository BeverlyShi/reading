/**
 * TabStrip.test.tsx — 标签条上的待审查小点：store 里该页是 dirty 才出，不报数；
 * 标签等宽，点 ✕ 关掉后其余标签先保持原宽，鼠标离开标签条才重排。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { emptyWikiIndex } from '@/services/wiki/wikiIndex';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { TabStrip } from '../TabStrip';
import type { PageTab, Pane } from '../pageTabs';

const tab = (id: string, rel: string, extra: Partial<PageTab> = {}): PageTab =>
  ({ id, rel, history: [rel], cursor: 0, readOnly: false, pinned: false, ...extra });

const pane: Pane = {
  id: 'left',
  tabs: [tab('m', 'questions/主题.md', { main: true, pinned: true }), tab('a', 'concepts/甲.md'), tab('b', 'concepts/乙.md')],
  activeId: 'a',
};

function renderStrip(onClose = vi.fn()) {
  const noop = vi.fn();
  return render(
    <TabStrip
      pane={pane} index={emptyWikiIndex()} mainTitle="主题" drag={null} split={false}
      onActivate={noop} onClose={onClose} onCloseOthers={noop} onCloseRight={noop} onTogglePin={noop}
      onSplit={noop} onOpenPage={noop} onDragStart={noop}
    />,
  );
}

afterEach(() => {
  useWikiIndexStore.setState({ reviewStates: new Map() });
});

describe('TabStrip 待审查小点', () => {
  it('dirty 的标签出小点，clean 的与宿主标签不出', () => {
    useWikiIndexStore.setState({ reviewStates: new Map<string, PageReviewState>([
      ['concepts/甲.md', 'dirty'],
      ['concepts/乙.md', 'clean'],
      ['questions/主题.md', 'dirty'],
    ]) });
    renderStrip();
    const dots = screen.getAllByLabelText('有 AI 改动待确认');
    expect(dots).toHaveLength(1);
    expect(dots[0].closest('[role="tab"]')?.getAttribute('data-tab-id')).toBe('a');
    expect(dots[0].textContent).toBe('');
  });

  it('处理完转 clean 小点就消失', () => {
    useWikiIndexStore.setState({ reviewStates: new Map<string, PageReviewState>([['concepts/甲.md', 'clean']]) });
    renderStrip();
    expect(screen.queryByLabelText('有 AI 改动待确认')).toBeNull();
  });
});

describe('TabStrip 等宽', () => {
  const tabsOf = () => screen.getAllByRole('tab');

  it('每个标签同一个基准宽、可等比例缩窄（宿主标签也一样）', () => {
    renderStrip();
    for (const el of tabsOf()) {
      expect(el).toHaveClass('basis-[200px]', 'min-w-[100px]', 'shrink');
      expect(el.className).not.toMatch(/max-w-/);
    }
  });

  it('点 ✕ 关掉一个：其余标签钉在被关那个的宽度上，鼠标离开标签条才放开', () => {
    const onClose = vi.fn();
    renderStrip(onClose);
    const target = tabsOf().find(el => el.getAttribute('data-tab-id') === 'a')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ width: 168 } as DOMRect);
    fireEvent.click(screen.getByRole('button', { name: /甲|concepts\/甲/ }));
    expect(onClose).toHaveBeenCalledWith('a');
    const other = tabsOf().find(el => el.getAttribute('data-tab-id') === 'b')!;
    expect(other.style.width).toBe('168px');
    fireEvent.mouseLeave(screen.getByRole('tablist'));
    expect(other.style.width).toBe('');
  });
});
