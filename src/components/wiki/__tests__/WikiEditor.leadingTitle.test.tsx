import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: null }) => unknown) => select({ root: null }),
}));

/** 页面名在页头当大标题：编辑器装载时去掉开头与页面名同名的那行 `# `，只改装进去的这一份、不触发保存 */
describe('打开页面时开头的一级标题', () => {
  it('与页面名重复 → 编辑器里只剩正文；不编辑就不回调保存，编辑后写回的是处理过的样子', async () => {
    const rel = '输出/AI日报索引.md';
    const onChange = vi.fn();
    const view = render(<WikiEditor body={'\n# AI日报索引\n\n今天的日报。\n'} onChange={onChange} names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const editor = openEditorsFor(rel)[0];
    expect(editor.getJSON().content?.map(node => node.type)).toEqual(['paragraph']);
    expect(onChange).not.toHaveBeenCalled();

    act(() => { editor.view.dispatch(editor.state.tr.insertText('新的', 1)); });
    expect(onChange.mock.lastCall?.[0]).toBe('新的今天的日报。');
    view.unmount();
  });

  it('与页面名不同 → 原样保留一级标题', async () => {
    const rel = 'sources/[AINews] Quasi-Riemann-Hypothesis.md';
    const view = render(<WikiEditor body={'# AINews 2026-10-05～10-06 总结\n\n正文'} names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const first = openEditorsFor(rel)[0].getJSON().content?.[0];
    expect(first).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    view.unmount();
  });

  it('原生文档同一套口径；不编辑不回调保存', async () => {
    const rel = 'questions/主题甲.md';
    const document: JSONContent = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '主题甲' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
    ] };
    const onDocumentChange = vi.fn();
    const view = render(<WikiEditor document={document} onDocumentChange={onDocumentChange} names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    expect(openEditorsFor(rel)[0].getJSON().content?.map(node => node.type)).toEqual(['paragraph']);
    expect(onDocumentChange).not.toHaveBeenCalled();
    view.unmount();
  });

  it('审查态逐块渲染的片段不处理', async () => {
    const rel = 'concepts/片段.md';
    const view = render(<WikiEditor body={'# 片段'} fragment names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    expect(openEditorsFor(rel)[0].getJSON().content?.[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    view.unmount();
  });
});
