import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWikiAutoSave } from '../useWikiAutoSave';

const { writeFile, commitWiki, markUserEdit } = vi.hoisted(() => ({
  writeFile: vi.fn(), commitWiki: vi.fn(), markUserEdit: vi.fn(),
}));
vi.mock('@/services/wiki/wikiService', () => ({ writeFile, commitWiki }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit }));

describe('地图打开前保存输出草稿', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    writeFile.mockReset().mockResolvedValue(undefined);
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { vi.useRealTimers(); });

  const setup = () => renderHook(({ text }) => useWikiAutoSave({
    root: '/wiki', rel: '输出/草稿.md', text, baseline: '', enabled: true, onSaved: vi.fn(),
  }), { initialProps: { text: '新的正文' } });

  it('flush 等待已经开始的自动保存，不会提前允许打开地图', async () => {
    let finish!: () => void;
    writeFile.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const { result } = setup();
    await act(async () => { vi.advanceTimersByTime(800); });
    let completed = false;
    let flushing!: Promise<boolean>;
    await act(async () => {
      flushing = result.current.flush().then(saved => { completed = true; return saved; });
      await Promise.resolve();
    });
    expect(completed).toBe(false);
    await act(async () => { finish(); await flushing; });
    expect(await flushing).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it('写入失败返回 false，保留草稿供重试', async () => {
    writeFile.mockRejectedValueOnce(new Error('disk unavailable'));
    const { result } = setup();
    let saved = true;
    await act(async () => { saved = await result.current.flush(); });
    expect(saved).toBe(false);
    expect(result.current.state).toBe('error');
    await act(async () => { saved = await result.current.flush(); });
    expect(saved).toBe(true);
    expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/草稿.md', '新的正文', { commit: false });
  });

  it('旧版本写入失败不会覆盖等待保存的新输入', async () => {
    let fail!: (error: Error) => void;
    writeFile.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    const { result, rerender } = setup();
    await act(async () => { vi.advanceTimersByTime(800); });
    rerender({ text: '继续编辑后的正文' });
    await act(async () => { fail(new Error('write failed')); });
    await act(async () => { expect(await result.current.flush()).toBe(true); });
    expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/草稿.md', '继续编辑后的正文', { commit: false });
  });
});
