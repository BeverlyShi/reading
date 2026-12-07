/**
 * useWikiDocument — 编辑器自治（架构改造任务 4）
 *
 * 每键只记一笔、递读函数；停笔 EDIT_SYNC_DELAY 才同步进状态。要守住的是「最后几个字不丢」：
 * 停笔同步之前就换页 / 失焦 / 卸载，flush 也得现取编辑器里的那一版落盘。
 */
import { act, renderHook } from '@testing-library/react';
import type { JSONContent } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EDIT_SYNC_DELAY, useWikiDocument } from '../useWikiDocument';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';

const mocks = vi.hoisted(() => ({
  files: new Map<string, string>(), readFile: vi.fn(), writeFile: vi.fn(), commitWiki: vi.fn(),
  markUserEdit: vi.fn(), updatePageSoon: vi.fn(),
  review: { state: null, noteUserSave: vi.fn() },
}));
vi.mock('@/services/wiki/wikiService', () => ({ readFile: mocks.readFile, writeFile: mocks.writeFile, commitWiki: mocks.commitWiki }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: mocks.markUserEdit }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: (select: (s: { root: string }) => unknown) => select({ root: '/wiki' }) }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndex: () => ({ index: { byRel: new Map() }, updatePageSoon: mocks.updatePageSoon, applyDraft: () => {} }), useWikiIndexStore: (select: (s: never) => unknown) => select(({ index: { byRel: new Map() }, updatePageSoon: mocks.updatePageSoon, applyDraft: () => {} }) as never) }));
vi.mock('../usePageReview', () => ({ usePageReview: () => mocks.review }));

const topic = 'questions/主题.md';
const other = 'questions/另一个.md';
const page = 'outputs/总结.md';
const paragraph = (text: string): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const savedText = (rel: string) => parseNativeTopic(mocks.files.get(rel)!)?.doc.content?.[0].content?.[0].text;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.files.clear();
  mocks.files.set(topic, serializeNativeTopic(migrateTopicMarkdown('---\nstatus: 未解答\n---\n\n原来的正文。')));
  mocks.files.set(other, serializeNativeTopic(migrateTopicMarkdown('---\nstatus: 未解答\n---\n\n另一页。')));
  mocks.files.set(page, '---\ntype: output\n---\n\n原来的总结。\n');
  mocks.readFile.mockReset().mockImplementation(async (_root, path) => mocks.files.get(path));
  mocks.writeFile.mockReset().mockImplementation(async (_root, path, text) => { mocks.files.set(path, text); });
  mocks.commitWiki.mockReset().mockResolvedValue(undefined);
  mocks.markUserEdit.mockReset().mockResolvedValue(undefined);
  mocks.review.noteUserSave.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

async function open(path = topic) {
  const hook = renderHook(({ path }) => useWikiDocument(path), { initialProps: { path } });
  await act(async () => { await Promise.resolve(); });
  return hook;
}

/** 模拟编辑器：每键递一个现取全文的读函数 */
function type(hook: Awaited<ReturnType<typeof open>>, text: string, read = vi.fn(() => paragraph(text))) {
  act(() => { hook.result.current.onEdit(read); });
  return read;
}

describe('编辑器自治', () => {
  it('打字期间不取全文、不改 document；停笔后才同步一次，再照常自动保存', async () => {
    const hook = await open();
    const before = hook.result.current.document;
    let read = type(hook, '一');
    for (const text of ['一二', '一二三', '一二三四']) read = type(hook, text);
    expect(read).not.toHaveBeenCalled();
    expect(hook.result.current.document).toBe(before);
    expect(hook.result.current.unsaved).toBe(true);
    expect(hook.result.current.saveState).toBe('pending');
    await act(async () => { vi.advanceTimersByTime(EDIT_SYNC_DELAY); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(hook.result.current.document?.content?.[0].content?.[0].text).toBe('一二三四');
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(savedText(topic)).toBe('一二三四');
    expect(hook.result.current.unsaved).toBe(false);
    expect(hook.result.current.saveState).toBe('saved');
    hook.unmount();
  });

  it('停笔前卸载：最后几个字照样落盘', async () => {
    const hook = await open();
    type(hook, '最后几个字');
    await act(async () => { hook.unmount(); await Promise.resolve(); });
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(savedText(topic)).toBe('最后几个字');
  });

  it('停笔前换页：最后几个字写进上一页，不串到新页', async () => {
    const hook = await open();
    type(hook, '写给上一页');
    await act(async () => { hook.rerender({ path: other }); await Promise.resolve(); });
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(savedText(topic)).toBe('写给上一页');
    expect(savedText(other)).toBe('另一页。');
    expect(hook.result.current.unsaved).toBe(false);
    hook.unmount();
  });

  it('停笔前窗口失焦：立刻落盘', async () => {
    const hook = await open();
    type(hook, '切走之前');
    await act(async () => { window.dispatchEvent(new Event('blur')); await Promise.resolve(); });
    expect(savedText(topic)).toBe('切走之前');
    hook.unmount();
  });

  it('flush 拿编辑器里的最新版，而不是已排队的旧版', async () => {
    const hook = await open();
    type(hook, '中间版本');
    await act(async () => { vi.advanceTimersByTime(EDIT_SYNC_DELAY); });
    type(hook, '最终版本');
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    expect(savedText(topic)).toBe('最终版本');
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it('改回原样再 flush：排着的那笔旧改动作废，不写盘', async () => {
    const hook = await open();
    const original = structuredClone(hook.result.current.document!);
    type(hook, '临时改动');
    await act(async () => { vi.advanceTimersByTime(EDIT_SYNC_DELAY); });
    act(() => { hook.result.current.onEdit(() => structuredClone(original)); });
    await act(async () => { await hook.result.current.flush(); });
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(savedText(topic)).toBe('原来的正文。');
    expect(hook.result.current.unsaved).toBe(false);
    hook.unmount();
  });

  it('Markdown 页面：同步进 draft，页头原样拼回', async () => {
    const hook = await open(page);
    const initialDraft = hook.result.current.draft;
    type(hook, '新的总结');
    expect(hook.result.current.draft).toBe(initialDraft);
    await act(async () => { await hook.result.current.flush(); });
    expect(mocks.files.get(page)).toMatch(/^---\ntype: output\n---\n+新的总结\n$/);
    expect(hook.result.current.draft).toBe('新的总结');
    hook.unmount();
  });
});
