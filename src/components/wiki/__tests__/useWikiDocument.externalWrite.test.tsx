/**
 * useWikiDocument — 编辑器撞写防护（MCP 工具面 V2 · 批 4）
 *
 * Claude 走 edit_page 改了正开着的那一页（mcpBridgeService 写完调 noteExternalWrite）时的两条路：
 *  ① 手上没有未保存的改动 → 就地重读磁盘，编辑器内容跟着换；
 *  ② 手上有未保存的改动 → 不覆盖任何一边：挂出 externalChange 让版面出提示条、暂停自动保存，
 *     等用户选「载入磁盘版本」（丢弃自己的改动）或「保留我的改动」（下一次落盘覆盖磁盘）。
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { readFile, writeFile, commitWiki, markUserEdit, review } = vi.hoisted(() => ({
  readFile: vi.fn(), writeFile: vi.fn(), commitWiki: vi.fn(), markUserEdit: vi.fn(),
  review: { state: null as 'clean' | 'dirty' | null, noteUserSave: vi.fn() },
}));
vi.mock('@/services/wiki/wikiService', () => ({ readFile, writeFile, commitWiki }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit }));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: { byRel: new Map() }, updatePageSoon: () => {}, applyDraft: () => {} }), useWikiIndexStore: (select: (s: never) => unknown) => select(({ index: { byRel: new Map() }, updatePageSoon: () => {}, applyDraft: () => {} }) as never),
}));
// 审查另有自己的测试，这里只要它别真去读库；state 可调，验「待审查不锁页」
vi.mock('@/components/wiki/usePageReview', () => ({
  usePageReview: () => ({
    state: review.state, changes: [], busy: false,
    accept: () => {}, revert: () => {}, acceptAll: () => {}, noteUserSave: review.noteUserSave,
  }),
}));
vi.mock('@/stores/wikiStore', async () => {
  const { create } = await import('zustand');
  const useWikiStore = create<{
    root: string | null;
    lastExternalWrite: { rel: string; at: number } | null;
  }>(() => ({ root: '/wiki', lastExternalWrite: null }));
  return { useWikiStore };
});

import { seedWikiDocument, useWikiDocument } from '../useWikiDocument';
import { useWikiStore } from '@/stores/wikiStore';

const REL = 'concepts/工具描述即提示词.md';
const HEAD = '---\ncreated_at: 2026-09-21\n---\n';
const DISK = `${HEAD}\n原来的一段。\n`;
const CLAUDE_WROTE = `${HEAD}\nClaude 改过的一段。\n`;

/** 打开这一页并等首次读盘落地 */
async function openPage() {
  const hook = renderHook(() => useWikiDocument(REL));
  await act(async () => { await Promise.resolve(); });
  return hook;
}

/** 磁盘被外部改了：内容换成新的，再通知正开着的编辑器（同 mcpBridgeService 写完那一步） */
async function noteExternalWrite(text: string) {
  readFile.mockResolvedValue(text);
  await act(async () => {
    useWikiStore.setState({ lastExternalWrite: { rel: REL, at: Date.now() } });
    await Promise.resolve();
  });
}

describe('撞写防护', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    readFile.mockReset().mockResolvedValue(DISK);
    writeFile.mockReset().mockResolvedValue(undefined);
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
    review.state = null;
    review.noteUserSave.mockReset();
    useWikiStore.setState({ root: '/wiki', lastExternalWrite: null });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('手上没有未保存的改动：直接重读磁盘，不出提示条', async () => {
    const { result } = await openPage();
    // 页头后面那个空行归正文（splitEditable 的口径），draft 带着它
    expect(result.current.draft).toBe('\n原来的一段。');

    await noteExternalWrite(CLAUDE_WROTE);
    expect(result.current.content).toBe(CLAUDE_WROTE);
    expect(result.current.draft).toBe('\nClaude 改过的一段。');
    expect(result.current.externalChange).toBeNull();
  });

  it('手上有未保存的改动：不覆盖，出提示条并暂停自动保存', async () => {
    const { result } = await openPage();
    await act(async () => { result.current.setDraft('我正在写的一段。'); });
    expect(result.current.unsaved).toBe(true);

    await noteExternalWrite(CLAUDE_WROTE);
    expect(result.current.externalChange).not.toBeNull();
    // 屏幕上仍是用户那一版，磁盘那一版没有顶上来
    expect(result.current.draft).toBe('我正在写的一段。');

    // 停笔 800ms 本该落盘，暂停期间一个字都不写：先落盘就等于把 Claude 那一版冲掉
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('选「载入磁盘版本」：换成磁盘那一版，欠着的自动保存一并作废', async () => {
    const { result } = await openPage();
    await act(async () => { result.current.setDraft('我正在写的一段。'); });
    await noteExternalWrite(CLAUDE_WROTE);

    await act(async () => {
      result.current.loadExternalVersion();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.externalChange).toBeNull();
    expect(result.current.draft).toBe('\nClaude 改过的一段。');
    expect(result.current.unsaved).toBe(false);

    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('选「保留我的改动」：恢复自动保存，下一次落盘覆盖磁盘那一版', async () => {
    const { result } = await openPage();
    await act(async () => { result.current.setDraft('我正在写的一段。'); });
    await noteExternalWrite(CLAUDE_WROTE);

    await act(async () => { result.current.keepLocalVersion(); });
    expect(result.current.externalChange).toBeNull();

    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledWith('/wiki', REL, `${HEAD}我正在写的一段。\n`, { commit: false, base: null });
  });
});

describe('待审查不锁页', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    readFile.mockReset().mockResolvedValue(DISK);
    writeFile.mockReset().mockResolvedValue(undefined);
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
    review.state = 'dirty';
    review.noteUserSave.mockReset();
    useWikiStore.setState({ root: '/wiki', lastExternalWrite: null });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('有待审查改动时照常可写：自动保存落盘，保存即全部保留（快照推到新全文）', async () => {
    const { result } = await openPage();
    expect('editable' in result.current).toBe(false);

    await act(async () => { result.current.setDraft('我接着写的一段。'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });

    const saved = `${HEAD}我接着写的一段。\n`;
    expect(writeFile).toHaveBeenCalledWith('/wiki', REL, saved, expect.objectContaining({ commit: false }));
    expect(review.noteUserSave).toHaveBeenCalledWith(saved);
  });
});

describe('新建页面交来的已知内容', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    readFile.mockReset().mockResolvedValue(DISK);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('打开时直接用，不读盘、第一帧就不是加载中；几秒后丢掉，再打开照常读盘', async () => {
    const rel = '主题/未命名页面.md';
    seedWikiDocument('/wiki', rel, HEAD);
    const { result, unmount } = renderHook(() => useWikiDocument(rel));
    expect(result.current.loading).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(result.current.content).toBe(HEAD);
    expect(readFile).not.toHaveBeenCalled();
    unmount();

    act(() => { vi.advanceTimersByTime(6000); });
    renderHook(() => useWikiDocument(rel));
    await act(async () => { await Promise.resolve(); });
    expect(readFile).toHaveBeenCalledWith('/wiki', rel);
  });
});
