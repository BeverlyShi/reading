/**
 * useWikiAutoSave.test.ts — 无模式编辑的自动保存（wiki 编辑器 · 批 3）
 *
 * 没有保存按钮之后，落盘时机全靠这只钩子。三件事必须钉死：
 * 敲字期间不反复写盘、一次连续写作只提交一次 git、换页面时 flush 的是**上一页**
 * （拿当前 props 会把上一页的正文写进新页面，这是能静默毁数据的那种错）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWikiAutoSave } from '@/components/wiki/useWikiAutoSave';

const writeFile = vi.fn(async () => {});
const commitWiki = vi.fn(async () => {});
const markUserEdit = vi.fn(async () => {});

vi.mock('@/services/wiki/wikiService', () => ({
  writeFile: (...args: unknown[]) => writeFile(...(args as [])),
  commitWiki: (...args: unknown[]) => commitWiki(...(args as [])),
}));
vi.mock('@/services/wiki/pageAttribution', () => ({
  markUserEdit: (...args: unknown[]) => markUserEdit(...(args as [])),
}));

const BASE = { root: '/wiki', rel: 'questions/甲.md', baseline: '原文', enabled: true };

beforeEach(() => {
  vi.useFakeTimers();
  writeFile.mockClear();
  commitWiki.mockClear();
  markUserEdit.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('自动保存', () => {
  it('内容没变就不写盘', async () => {
    renderHook(() => useWikiAutoSave({ ...BASE, text: '原文', onSaved: () => {} }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('停笔后落盘一次，且只落最后那一版', async () => {
    const onSaved = vi.fn();
    const { rerender } = renderHook(
      ({ text }) => useWikiAutoSave({ ...BASE, text, onSaved }),
      { initialProps: { text: '改了一点' } },
    );
    // 连续敲字：闹钟一路后推，中途不该写盘
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    rerender({ text: '改了很多' });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(writeFile).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith('/wiki', 'questions/甲.md', '改了很多', expect.objectContaining({ commit: false }));
    // 归属得在写完立刻推上去，否则自己的保存会被对账当成外部 agent 改的
    expect(markUserEdit).toHaveBeenCalledWith('/wiki', 'questions/甲.md', '改了很多');
    expect(onSaved).toHaveBeenCalledWith('改了很多');
  });

  it('落盘后静置才提交 git，一次连续写作只提交一次', async () => {
    const { rerender } = renderHook(
      ({ text }) => useWikiAutoSave({ ...BASE, text, onSaved: () => {} }),
      { initialProps: { text: '第一版' } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(commitWiki).not.toHaveBeenCalled();

    // 提交静置期内又改了：提交往后推，不该攒出第二次提交
    rerender({ text: '第二版' });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(commitWiki).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(commitWiki).toHaveBeenCalledTimes(1);
    expect(commitWiki).toHaveBeenCalledWith('/wiki', 'questions/甲.md');
  });

  it('换页面时把上一页欠着的内容落到上一页，不写进新页面', async () => {
    const { rerender } = renderHook(
      ({ rel, text, baseline }) => useWikiAutoSave({ ...BASE, rel, text, baseline, onSaved: () => {} }),
      { initialProps: { rel: 'questions/甲.md', text: '甲的新内容', baseline: '甲的原文' } },
    );
    // 还没到落盘时间就换页
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await act(async () => {
      rerender({ rel: 'questions/乙.md', text: '乙的原文', baseline: '乙的原文' });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith('/wiki', 'questions/甲.md', '甲的新内容', expect.objectContaining({ commit: false }));
    expect(commitWiki).toHaveBeenCalledWith('/wiki', 'questions/甲.md');
  });

  it('写盘失败标错并留着改动等下次重试', async () => {
    writeFile.mockRejectedValueOnce(new Error('磁盘满了'));
    const onSaved = vi.fn();
    const { result } = renderHook(() =>
      useWikiAutoSave({ ...BASE, text: '改了', onSaved }));

    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(result.current.state).toBe('error');
    expect(onSaved).not.toHaveBeenCalled();

    // 改动没被吞掉：手动 flush 能把它重新写出去
    await act(async () => { await result.current.flush(); });
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledWith('改了');
  });

  it('enabled 为假时一动不动', async () => {
    renderHook(() => useWikiAutoSave({ ...BASE, enabled: false, text: '改了', onSaved: () => {} }));
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(writeFile).not.toHaveBeenCalled();
  });
});
