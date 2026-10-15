/**
 * TabStrip.test.tsx — 标签条上的待审查小点：store 里该页是 dirty 才出，不报数。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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

function renderStrip() {
  const noop = vi.fn();
  return render(
    <TabStrip
      pane={pane} index={emptyWikiIndex()} mainTitle="主题" drag={null} split={false}
      onActivate={noop} onClose={noop} onCloseOthers={noop} onCloseRight={noop} onTogglePin={noop}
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
