import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useWikiAutoSave } from '../useWikiAutoSave';

const { writeFile, commitWiki, markUserEdit } = vi.hoisted(() => ({ writeFile: vi.fn(), commitWiki: vi.fn(), markUserEdit: vi.fn() }));
vi.mock('@/services/wiki/wikiService', () => ({ writeFile, commitWiki }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit }));
afterEach(() => { vi.useRealTimers(); });

it('并发 flush 都必须等待最新草稿落盘后才能允许地图导航', async () => {
  vi.useFakeTimers();
  let finishOld!: () => void;
  let finishNew!: () => void;
  writeFile.mockImplementationOnce(() => new Promise<void>(resolve => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise<void>(resolve => { finishNew = resolve; }));
  commitWiki.mockResolvedValue(undefined);
  markUserEdit.mockResolvedValue(undefined);
  const { result, rerender } = renderHook(({ text }) => useWikiAutoSave({
    root: '/wiki', rel: '输出/草稿.md', text, baseline: '', enabled: true, onSaved: vi.fn(),
  }), { initialProps: { text: '旧草稿' } });
  await act(async () => { vi.advanceTimersByTime(800); });
  rerender({ text: '最新草稿' });
  let secondCompleted = false;
  let first!: Promise<boolean>;
  let second!: Promise<boolean>;
  await act(async () => {
    first = result.current.flush();
    second = result.current.flush().then(saved => { secondCompleted = true; return saved; });
  });
  await act(async () => { finishOld(); });
  expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/草稿.md', '最新草稿', expect.objectContaining({ commit: false }));
  const allowedBeforeLatestWrite = secondCompleted;
  await act(async () => { finishNew(); await Promise.all([first, second]); });
  expect(allowedBeforeLatestWrite).toBe(false);
});
