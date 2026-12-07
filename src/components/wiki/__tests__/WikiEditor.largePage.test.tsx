import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';
import { DEFER_PARSE_CHARS } from '../initialEditorDoc';
import { isInitialDocLoaded, isLoadingInitialDoc } from '../loadInitialDoc';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: null }) => unknown) => select({ root: null }),
}));

/** 大页面：正文在后台解析（测试环境没有 Worker，退回界面线程、下一帧后解析），首屏先装，其余分帧续装 */
function bigBody(sections: number): string {
  return Array.from({ length: sections }, (_, i) =>
    `## 第 ${i + 1} 节\n\n${'正文'.repeat(60)}\n\n- 要点一\n- 要点二\n\n| a | b |\n|---|---|\n| ${i} | 2 |`,
  ).join('\n\n');
}

describe('打开大页面', () => {
  const body = bigBody(150);

  it('正文够长才拆出去解析', () => {
    expect(body.length).toBeGreaterThan(DEFER_PARSE_CHARS);
  });

  it('解析好之前编辑器锁着、改动不认；装完是整篇，且一个字节没被当成改动', async () => {
    const rel = '主题/大页面.md';
    const onEdit = vi.fn();
    const view = render(<WikiEditor body={body} onEdit={onEdit} names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    const editor = await waitFor(() => {
      const [found] = openEditorsFor(rel);
      expect(found).toBeTruthy();
      return found;
    });
    // openEditorsFor 会先把正文装完；这里要看分帧前的样子，所以直接看实例
    await waitFor(() => expect(isInitialDocLoaded(editor)).toBe(true));
    await waitFor(() => expect(isLoadingInitialDoc(editor)).toBe(false), { timeout: 5000 });
    expect(editor.isEditable).toBe(true);
    expect(docToMarkdown(editor.getJSON())).toBe(docToMarkdown(markdownToDoc(body)));
    expect(onEdit).not.toHaveBeenCalled();
    view.unmount();
  });

  it('还在分帧续装时用户动手：先把剩下的装完，读到的是整篇', async () => {
    const rel = '主题/大页面二.md';
    let read: (() => unknown) | null = null;
    const view = render(<WikiEditor body={body} onEdit={fn => { read = fn; }} names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    // 取实例但不经 openEditorsFor（它会先装完）：等首段装进去
    const editor = await waitFor(() => {
      const el = view.container.querySelector('.ProseMirror') as (HTMLElement & { editor?: unknown }) | null;
      expect(el?.textContent).toContain('第 1 节');
      return (el as unknown as { editor: Parameters<typeof isLoadingInitialDoc>[0] }).editor;
    });
    expect(isLoadingInitialDoc(editor)).toBe(true);
    act(() => { editor.view.dispatch(editor.state.tr.insertText('新', 4)); });
    expect(isLoadingInitialDoc(editor)).toBe(false);
    expect(read).not.toBeNull();
    const text = docToMarkdown(read!() as never);
    expect(text).toContain('第 150 节');
    view.unmount();
  });
});
