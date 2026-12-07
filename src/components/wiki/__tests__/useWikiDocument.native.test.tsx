import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWikiDocument } from '../useWikiDocument';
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

const rel = 'questions/主题.md';
const legacy = '---\nstatus: 未解答\nbook_ids: []\n---\n\n原来的正文。';

beforeEach(() => {
  vi.useFakeTimers();
  mocks.files.clear();
  mocks.files.set(rel, legacy);
  mocks.readFile.mockReset().mockImplementation(async (_root, path) => mocks.files.get(path));
  mocks.writeFile.mockReset().mockImplementation(async (_root, path, text) => { mocks.files.set(path, text); });
  mocks.commitWiki.mockReset().mockResolvedValue(undefined);
  mocks.markUserEdit.mockReset().mockResolvedValue(undefined);
  mocks.review.noteUserSave.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

async function open(path = rel) {
  const hook = renderHook(({ path }) => useWikiDocument(path), { initialProps: { path } });
  await act(async () => { await Promise.resolve(); });
  return hook;
}

describe('主题原生自动保存', () => {
  it('旧主题打开转换，修改后重新打开仍是同一份原生正文和资料关联', async () => {
    const hook = await open();
    expect(hook.result.current.document?.content?.[0].content?.[0].text).toBe('原来的正文。');
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(parseNativeTopic(mocks.files.get(rel)!)?.doc).toEqual(hook.result.current.document);
    expect(mocks.review.noteUserSave).not.toHaveBeenCalled();
    const doc = structuredClone(hook.result.current.document!);
    doc.content![0].content = [{ type: 'text', text: '用户继续编辑', marks: [{ type: 'bold' }] }];
    act(() => { hook.result.current.setDocument(doc); hook.result.current.setBookIds(['book-1']); });
    const materials = { folders: [{ id: 'folder', name: '背景', parentId: null }], placements: { 'book:book-1': 'folder' } };
    act(() => { hook.result.current.setMaterials(materials); });
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    const saved = parseNativeTopic(mocks.files.get(rel)!)!;
    expect(saved.doc).toEqual(doc);
    expect(saved.head).toContain('book-1');
    expect(saved.materials).toEqual(materials);
    hook.unmount();
    const reopened = await open();
    expect(reopened.result.current.document).toEqual(doc);
    expect(reopened.result.current.materials).toEqual(materials);
    expect(reopened.result.current.unsaved).toBe(false);
    reopened.unmount();
  });

  it('迁移保存失败保留原文和草稿，flush 可重试', async () => {
    mocks.writeFile.mockRejectedValueOnce(new Error('disk full'));
    const hook = await open();
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(hook.result.current.saveState).toBe('error');
    expect(mocks.files.get(rel)).toBe(legacy);
    expect(hook.result.current.document).toBeDefined();
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    expect(parseNativeTopic(mocks.files.get(rel)!)).not.toBeNull();
    hook.unmount();
  });

  it('文件夹保存失败仍保留草稿，重试成功后重新打开可读取', async () => {
    mocks.files.set(rel, serializeNativeTopic(migrateTopicMarkdown(legacy)));
    const hook = await open();
    const materials = { folders: [{ id: 'folder', name: '背景', parentId: null }], placements: {} };
    act(() => { hook.result.current.setMaterials(materials); });
    mocks.writeFile.mockRejectedValueOnce(new Error('disk full'));
    await act(async () => { expect(await hook.result.current.flush()).toBe(false); });
    expect(hook.result.current.materials).toEqual(materials);
    expect(parseNativeTopic(mocks.files.get(rel)!)?.materials).toBeUndefined();
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    expect(parseNativeTopic(mocks.files.get(rel)!)?.materials).toEqual(materials);
    hook.unmount();
  });

  it('保存途中再次改文件夹并导入资料，不用旧结果覆盖新目录或关联', async () => {
    mocks.files.set(rel, serializeNativeTopic(migrateTopicMarkdown(legacy)));
    const hook = await open();
    const first = { folders: [{ id: 'folder', name: '背景', parentId: null }], placements: {} };
    const second = { ...first, folders: [{ ...first.folders[0], name: '背景知识' }], placements: { 'book:new-book': 'folder' } };
    let finish!: () => void;
    mocks.writeFile.mockImplementationOnce((_root, path, text) => new Promise<void>(resolve => {
      finish = () => { mocks.files.set(path, text); resolve(); };
    }));
    act(() => { hook.result.current.setMaterials(first); });
    await act(async () => { vi.advanceTimersByTime(800); });
    act(() => { hook.result.current.setMaterials(second); hook.result.current.setBookIds(['new-book']); });
    await act(async () => { finish(); });
    expect(hook.result.current.materials).toEqual(second);
    expect(parseNativeTopic(hook.result.current.fullText)?.head).toContain('new-book');
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    expect(parseNativeTopic(mocks.files.get(rel)!)?.materials).toEqual(second);
    expect(parseNativeTopic(mocks.files.get(rel)!)?.head).toContain('new-book');
    hook.unmount();
  });

  it('未知结构报错，绝不自动保存删减后的内容', async () => {
    const native = migrateTopicMarkdown(legacy);
    native.doc.content![0].attrs = { futureStyle: 'keep' };
    const raw = serializeNativeTopic(native);
    mocks.files.set(rel, raw);
    const hook = await open();
    expect(hook.result.current.error).toContain('暂不支持');
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.files.get(rel)).toBe(raw);
    hook.unmount();
  });

  it('切主题的首次渲染即标记读取中，避免上一页草稿进入新主题关系', async () => {
    const seen: boolean[] = [];
    const hook = renderHook(({ path }) => {
      const doc = useWikiDocument(path);
      seen.push(doc.loading);
      return doc;
    }, { initialProps: { path: rel } });
    await act(async () => { await Promise.resolve(); });
    expect(hook.result.current.loading).toBe(false);
    mocks.readFile.mockImplementationOnce(() => new Promise(() => {}));
    seen.length = 0;
    hook.rerender({ path: 'questions/第二主题.md' });
    expect(seen[0]).toBe(true);
    hook.unmount();
  });

  it('迁移保存途中切主题，不把上一份正文带到新主题', async () => {
    const second = 'questions/第二主题.md';
    const other = serializeNativeTopic(migrateTopicMarkdown('第二主题正文'));
    mocks.files.set(second, other);
    let finish!: () => void;
    mocks.writeFile.mockImplementationOnce((_root, path, text) => new Promise<void>(resolve => {
      finish = () => { mocks.files.set(path, text); resolve(); };
    }));
    const hook = await open();
    await act(async () => { vi.advanceTimersByTime(800); });
    hook.rerender({ path: second });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { finish(); });
    expect(hook.result.current.document).toEqual(parseNativeTopic(other)?.doc);
    expect(hook.result.current.content).toBe(other);
    expect(hook.result.current.saveState).toBe('saved');
    expect(mocks.files.get(second)).toBe(other);
    hook.unmount();
  });

  it('研究笔记已删：挂载时读进来的旧正文迟到写回被挡住，标记不丢，改拿盘上那份当基线；之后改状态照常存', async () => {
    mocks.files.set(rel, serializeNativeTopic(migrateTopicMarkdown(legacy)));
    const hook = await open();
    const doc = structuredClone(hook.result.current.document!);
    doc.content![0].content = [{ type: 'text', text: '删之前没存上的字' }];
    act(() => { hook.result.current.setDocument(doc); });
    // 别处删了研究笔记（没经过作废保存）：盘上已经带标记
    const deleted = serializeNativeTopic({
      ...parseNativeTopic(mocks.files.get(rel)!)!, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, noResearchNote: true,
    });
    mocks.files.set(rel, deleted);
    mocks.writeFile.mockClear();

    await act(async () => { vi.advanceTimersByTime(800); });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.files.get(rel)).toBe(deleted);
    expect(hook.result.current.content).toBe(deleted);
    expect(hook.result.current.unsaved).toBe(false);
    expect(hook.result.current.saveState).toBe('saved');

    act(() => { hook.result.current.setStatus('已回答'); });
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    const saved = parseNativeTopic(mocks.files.get(rel)!)!;
    expect(saved.noResearchNote).toBe(true);
    expect(saved.doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(saved.head).toContain('status: 已回答');
    hook.unmount();
  });

  it('adoptSavedContent：应用刚写下去的全文直接当基线并推审查快照，不再写一遍', async () => {
    mocks.files.set(rel, serializeNativeTopic(migrateTopicMarkdown(legacy)));
    const hook = await open();
    const next = serializeNativeTopic({
      ...parseNativeTopic(mocks.files.get(rel)!)!, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, noResearchNote: true,
    });
    mocks.files.set(rel, next);
    mocks.writeFile.mockClear();
    act(() => { hook.result.current.adoptSavedContent(next); });
    expect(hook.result.current.content).toBe(next);
    expect(hook.result.current.document).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(hook.result.current.unsaved).toBe(false);
    expect(mocks.review.noteUserSave).toHaveBeenCalledWith(next);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(mocks.writeFile).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('外部文件损坏后恢复为同一份合法原文，重新聚焦能恢复编辑', async () => {
    const original = serializeNativeTopic(migrateTopicMarkdown(legacy));
    mocks.files.set(rel, original);
    const hook = await open();
    mocks.readFile.mockRejectedValueOnce(new Error('JSON damaged'));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(hook.result.current.error).toBe('JSON damaged');
    await act(async () => { vi.advanceTimersByTime(2001); window.dispatchEvent(new Event('focus')); });
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.document).toEqual(parseNativeTopic(original)?.doc);
    hook.unmount();
  });
});
