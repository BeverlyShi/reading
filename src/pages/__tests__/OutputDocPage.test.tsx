import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { OutputEditor } from '@/components/output/OutputEditor';
import type { WikiPageShell } from '@/components/wiki/WikiPageShell';
import { buildWikiIndex, updateWikiIndexPage, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiStore } from '@/stores/wikiStore';
import { OutputDocPage } from '../OutputDocPage';

const REL = '输出/草稿.md';
const CONCEPT = 'concepts/概念.md';
const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  readOutputDoc: vi.fn(), writeFile: vi.fn(), commitWiki: vi.fn(), markUserEdit: vi.fn(),
  applyDraft: vi.fn(), syncPages: vi.fn(async () => {}), refresh: vi.fn(async () => {}), toast: Object.assign(vi.fn(), { error: vi.fn() }),
  editorMounts: 0,
}));
vi.mock('sonner', () => ({ toast: state.toast }));
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).createDataHooksMock(() => ({ index: state.index })));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, applyDraft: state.applyDraft, syncPages: state.syncPages, refresh: state.refresh }),
  useWikiIndexStore: (select: (s: unknown) => unknown) => select({ index: state.index, applyDraft: state.applyDraft, syncPages: state.syncPages, refresh: state.refresh }),
  useWikiIndexLoader: () => {},
}));
vi.mock('@/services/output/outputService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/output/outputService')>()), readOutputDoc: state.readOutputDoc,
}));
vi.mock('@/services/wiki/wikiService', () => ({ writeFile: state.writeFile, commitWiki: state.commitWiki }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));

// The editor keeps its initial document and imperative insertion contract. Actual TipTap selection is tested separately.
vi.mock('@/components/output/OutputEditor', async () => {
  const { useImperativeHandle, useRef, useState } = await import('react');
  return {
    OutputEditor: ({ markdown, onChange, editorRef }: ComponentProps<typeof OutputEditor>) => {
      const [instance] = useState(() => ++state.editorMounts);
      const [text, setText] = useState(markdown);
      const current = useRef(text);
      const input = useRef<HTMLTextAreaElement>(null);
      const edit = (next: string) => { current.current = next; setText(next); onChange(next); };
      useImperativeHandle(editorRef, () => ({ insertWikiLink: title => { edit(`${current.current}[[${title}]]`); input.current?.focus(); } }));
      return <textarea ref={input} aria-label="输出正文" data-instance={instance} value={text} onChange={event => edit(event.target.value)} />;
    },
  };
});
vi.mock('@/components/wiki/WikiPageShell', () => ({
  WikiPageShell: ({ body, outputMap, page, onOpenPage, beforeOpenMap }: ComponentProps<typeof WikiPageShell>) => (
    <div>
      {body(onOpenPage)}
      <div data-testid="output-map-context" data-home={page.rel} data-count={outputMap?.citedRels.size} data-blocks={JSON.stringify([...(outputMap?.citedBlocks ?? [])])}>
        <button onClick={() => outputMap?.onCite(state.index.byRel.get(CONCEPT)!)}>引用概念</button>
        <button onClick={outputMap?.onBrowse}>浏览知识库</button>
        <button onClick={() => void beforeOpenMap?.()}>放大地图</button>
      </div>
    </div>
  ),
}));

const callbacks = { onBack: vi.fn(), onRenamed: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onBrowse: vi.fn() };
const documentView = () => <OutputDocPage rel={REL} {...callbacks} />;
async function mount() {
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(documentView()); });
  return view;
}
async function save() { await act(async () => { await vi.advanceTimersByTimeAsync(800); }); }
function refreshSavedIndex(view: ReturnType<typeof render>, content: string) {
  state.index = updateWikiIndexPage(state.index, REL, content, 2);
  view.rerender(documentView());
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  state.editorMounts = 0;
  const files = { [REL]: '', [CONCEPT]: '概念正文。 ^block1' };
  state.index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel as keyof typeof files],
  });
  useWikiStore.setState({ root: '/wiki' });
  state.readOutputDoc.mockResolvedValue('');
  state.writeFile.mockResolvedValue(undefined);
  state.commitWiki.mockResolvedValue(undefined);
  state.markUserEdit.mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); });

describe('OutputDocPage · 统一地图引用', () => {
  it('无引用→有引用→无引用与索引同步，未保存草稿不改变地图上下文', async () => {
    const view = await mount();
    const editor = screen.getByRole('textbox', { name: '输出正文' });
    const instance = editor.getAttribute('data-instance');
    expect(screen.getByTestId('output-map-context').getAttribute('data-count')).toBe('0');
    fireEvent.change(editor, { target: { value: '[[概念#^block1]]' } });
    expect(screen.getByTestId('output-map-context').getAttribute('data-count')).toBe('0');
    expect(screen.getByTestId('output-map-context').getAttribute('data-blocks')).toBe('[]');
    await save();
    expect(state.applyDraft).toHaveBeenCalledWith(REL, expect.any(String));
    expect(screen.getByTestId('output-map-context').getAttribute('data-count')).toBe('0');
    refreshSavedIndex(view, '[[概念#^block1]]');
    expect(screen.getByTestId('output-map-context').getAttribute('data-count')).toBe('1');
    expect(screen.getByTestId('output-map-context').getAttribute('data-blocks')).toContain('block1');
    fireEvent.change(editor, { target: { value: '' } });
    await save();
    expect(screen.getByTestId('output-map-context').getAttribute('data-count')).toBe('1');
    refreshSavedIndex(view, '');
    expect(screen.getByTestId('output-map-context').getAttribute('data-count')).toBe('0');
    expect(screen.getByRole('textbox', { name: '输出正文' }).getAttribute('data-instance')).toBe(instance);
    expect(state.readOutputDoc).toHaveBeenCalledExactlyOnceWith('/wiki', REL);
  });

  it('地图引用沿用编辑器插入、成功提示和自动保存，追加引用不重建编辑器', async () => {
    const view = await mount();
    const editor = screen.getByRole('textbox', { name: '输出正文' });
    const instance = editor.getAttribute('data-instance');
    fireEvent.click(screen.getByText('引用概念'));
    expect((editor as HTMLTextAreaElement).value).toBe('[[概念]]');
    expect(document.activeElement).toBe(editor);
    expect(state.toast).toHaveBeenCalledWith('已插入正文', { duration: 1500 });
    await save();
    expect(state.writeFile).toHaveBeenCalledWith('/wiki', REL, '[[概念]]', expect.objectContaining({ commit: false }));
    refreshSavedIndex(view, '[[概念]]');
    fireEvent.click(screen.getByText('引用概念'));
    await save();
    expect(state.writeFile).toHaveBeenLastCalledWith('/wiki', REL, '[[概念]][[概念]]', expect.objectContaining({ commit: false }));
    expect(screen.getByRole('textbox', { name: '输出正文' }).getAttribute('data-instance')).toBe(instance);
    expect(screen.getByTestId('output-map-context').getAttribute('data-home')).toBe(REL);
  });

  it('无引用仍可浏览知识库，放大前flush尚未落盘的正文', async () => {
    await mount();
    fireEvent.click(screen.getByText('浏览知识库'));
    expect(callbacks.onBrowse).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByRole('textbox', { name: '输出正文' }), { target: { value: '待保存正文' } });
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    expect(state.writeFile).toHaveBeenCalledWith('/wiki', REL, '待保存正文', expect.objectContaining({ commit: false }));
    expect(state.commitWiki).toHaveBeenCalledWith('/wiki', REL);
  });
});
