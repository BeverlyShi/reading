import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discardWikiWrites, forceNextWikiWrite, resumeWikiWrites, useWikiAutoSave } from '../useWikiAutoSave';
import { useWikiStore } from '@/stores/wikiStore';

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
    expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/草稿.md', '新的正文', expect.objectContaining({ commit: false }));
  });

  it('旧版本写入失败不会覆盖等待保存的新输入', async () => {
    let fail!: (error: Error) => void;
    writeFile.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    const { result, rerender } = setup();
    await act(async () => { vi.advanceTimersByTime(800); });
    rerender({ text: '继续编辑后的正文' });
    await act(async () => { fail(new Error('write failed')); });
    await act(async () => { expect(await result.current.flush()).toBe(true); });
    expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/草稿.md', '继续编辑后的正文', expect.objectContaining({ commit: false }));
  });
});

describe('删文件前作废欠着的保存', () => {
  const files = new Map<string, string>();
  beforeEach(() => {
    vi.useFakeTimers();
    files.clear();
    writeFile.mockReset().mockImplementation(async (_root: string, rel: string, text: string) => { files.set(rel, text); });
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { vi.useRealTimers(); });

  const setup = (rel = '输出/未命名文档.md') => renderHook(({ text }) => useWikiAutoSave({
    root: '/wiki', rel, text, baseline: '[[主题]]\n\n', enabled: true, onSaved: vi.fn(),
  }), { initialProps: { text: '[[主题]]\n\n' } });

  it('新文档里刚打完字就撤销：作废后删文件，关标签的卸载保存与后续输入都不会把文件写回来', async () => {
    files.set('输出/未命名文档.md', '[[主题]]\n\n');
    const { rerender, unmount, result } = setup();
    rerender({ text: '[[主题]]\n\n刚打的字' });

    await act(async () => {
      const discarding = discardWikiWrites('/wiki', '输出/未命名文档.md');
      files.delete('输出/未命名文档.md');
      await discarding;
    });
    rerender({ text: '[[主题]]\n\n又打了几个字' });
    await act(async () => { vi.advanceTimersByTime(800); });
    await act(async () => { expect(await result.current.flush()).toBe(true); });
    unmount();
    await act(async () => { await Promise.resolve(); });

    expect(writeFile).not.toHaveBeenCalled();
    expect(files.has('输出/未命名文档.md')).toBe(false);
  });

  it('已经发出去的写盘等它落完才 resolve；别的页不受影响', async () => {
    let finish!: () => void;
    writeFile.mockImplementationOnce((_root: string, rel: string, text: string) => new Promise<void>(resolve => {
      finish = () => { files.set(rel, text); resolve(); };
    }));
    const { rerender } = setup();
    const other = setup('输出/另一篇.md');
    rerender({ text: '在路上的一版' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledTimes(1);

    let settled = false;
    let discarding!: Promise<void>;
    await act(async () => {
      discarding = discardWikiWrites('/wiki', '输出/未命名文档.md').then(() => { settled = true; });
      await Promise.resolve();
    });
    expect(settled).toBe(false);
    await act(async () => { finish(); await discarding; });
    expect(settled).toBe(true);

    other.rerender({ text: '另一篇照常保存' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/另一篇.md', '另一篇照常保存', expect.objectContaining({ commit: false }));
  });
});

describe('换页时撤掉对新页的作废', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    writeFile.mockReset().mockResolvedValue(undefined);
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { vi.useRealTimers(); });

  const setup = (rel: string, text = '') => renderHook(props => useWikiAutoSave({
    root: '/wiki', ...props, baseline: '', enabled: true, onSaved: vi.fn(),
  }), { initialProps: { rel, text } });

  it('停在 A 时作废了 B，之后换到 B 并改内容：同一次提交里就排上保存，B 正常落盘', async () => {
    const { rerender } = setup('输出/A.md');
    await act(async () => { await discardWikiWrites('/wiki', '输出/B.md'); });
    rerender({ rel: '输出/B.md', text: '重建后的 B' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledWith('/wiki', '输出/B.md', '重建后的 B', expect.objectContaining({ commit: false }));
  });

  it('停在 X 时作废 X：rel 没变，之后在 X 上的改动照旧不写', async () => {
    const { rerender, result } = setup('输出/X.md');
    await act(async () => { await discardWikiWrites('/wiki', '输出/X.md'); });
    rerender({ rel: '输出/X.md', text: '作废之后的输入' });
    await act(async () => { vi.advanceTimersByTime(800); });
    await act(async () => { expect(await result.current.flush()).toBe(true); });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('X 欠着一笔时作废 X，再换到 Y：X 那一笔不写，Y 上的改动正常落盘', async () => {
    const { rerender } = setup('输出/X.md', 'X 欠着的一笔');
    await act(async () => { await discardWikiWrites('/wiki', '输出/X.md'); });
    await act(async () => { rerender({ rel: '输出/Y.md', text: '' }); });
    expect(writeFile).not.toHaveBeenCalled();
    rerender({ rel: '输出/Y.md', text: 'Y 的正文' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith('/wiki', '输出/Y.md', 'Y 的正文', expect.objectContaining({ commit: false }));
  });

  it('作废 X 后换到 Y 再换回 X（同名页重建后跳回来）：X 正常落盘', async () => {
    const { rerender } = setup('输出/X.md');
    await act(async () => { await discardWikiWrites('/wiki', '输出/X.md'); });
    rerender({ rel: '输出/Y.md', text: '' });
    rerender({ rel: '输出/X.md', text: '新 X 的正文' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledWith('/wiki', '输出/X.md', '新 X 的正文', expect.objectContaining({ commit: false }));
  });
});

describe('写盘前的关卡与恢复保存', () => {
  const REL = 'questions/主题.md';
  beforeEach(() => {
    vi.useFakeTimers();
    writeFile.mockReset().mockResolvedValue(undefined);
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('guard 返回 false：这一版不写，状态回到已保存，flush 不报失败', async () => {
    const guard = vi.fn(async () => false);
    const onSaved = vi.fn();
    const { result } = renderHook(() => useWikiAutoSave({
      root: '/wiki', rel: REL, text: '旧正文', baseline: '', enabled: true, onSaved, guard,
    }));
    await act(async () => { expect(await result.current.flush()).toBe(true); });
    expect(guard).toHaveBeenCalledWith({ root: '/wiki', rel: REL, text: '旧正文' });
    expect(writeFile).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(result.current.state).toBe('saved');
  });

  it('作废之后 resumeWikiWrites：文件还在的页，之后的输入照常保存', async () => {
    const { rerender } = renderHook(({ text }) => useWikiAutoSave({
      root: '/wiki', rel: REL, text, baseline: '', enabled: true, onSaved: vi.fn(),
    }), { initialProps: { text: '删之前' } });
    await act(async () => { await discardWikiWrites('/wiki', REL); });
    rerender({ text: '作废期间' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).not.toHaveBeenCalled();

    resumeWikiWrites('/wiki', REL);
    rerender({ text: '恢复之后' });
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledWith('/wiki', REL, '恢复之后', expect.objectContaining({ commit: false }));
  });
});

describe('撞写防护（经服务的 pages.write）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    writeFile.mockReset().mockResolvedValue('service');
    commitWiki.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { vi.useRealTimers(); });

  const conflict = () => Object.assign(new Error('changed'), { name: 'WikiWriteConflictError' });

  it('带着基线写；服务写的不再记归属、不再自己提交 git', async () => {
    renderHook(() => useWikiAutoSave({ root: '/wiki', rel: '输出/甲.md', text: '新', baseline: '旧', enabled: true, onSaved: vi.fn() }));
    await act(async () => { vi.advanceTimersByTime(800); });
    expect(writeFile).toHaveBeenCalledWith('/wiki', '输出/甲.md', '新', { commit: false, base: '旧' });
    await act(async () => { vi.advanceTimersByTime(7000); });
    expect(markUserEdit).not.toHaveBeenCalled();
    expect(commitWiki).not.toHaveBeenCalled();
  });

  it('撞写：这一笔留着、通知编辑器挂提示条；选「保留我的」后明知覆盖', async () => {
    writeFile.mockRejectedValueOnce(conflict());
    const { result } = renderHook(() => useWikiAutoSave({ root: '/wiki', rel: '输出/乙.md', text: '我的', baseline: '旧', enabled: true, onSaved: vi.fn() }));
    let saved = true;
    await act(async () => { saved = await result.current.flush(); });
    expect(saved).toBe(false);
    expect(result.current.state).toBe('pending');
    expect(useWikiStore.getState().lastExternalWrite?.rel).toBe('输出/乙.md');
    forceNextWikiWrite('/wiki', '输出/乙.md');
    await act(async () => { saved = await result.current.flush(); });
    expect(saved).toBe(true);
    expect(writeFile).toHaveBeenLastCalledWith('/wiki', '输出/乙.md', '我的', { commit: false, base: null });
  });
});
