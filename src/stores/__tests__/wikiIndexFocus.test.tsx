import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { listTree, readFile, type WikiEntry } from '@/services/wiki/wikiService';
import { useWikiStore } from '../wikiStore';
import { __resetWikiIndexScheduling, setWikiWatchedRoot, useWikiIndex, useWikiIndexStore } from '../wikiIndexStore';

vi.mock('@/services/wiki/wikiService', () => ({ listTree: vi.fn(), readFile: vi.fn() }));
vi.mock('@/services/wiki/pageAttribution', () => ({ reconcile: vi.fn(async () => new Map()) }));
vi.mock('@/services/wiki/reviewEngine', () => ({
  isReviewable: () => false,
  loadReviewRows: vi.fn(async () => []),
  collectReviewStates: () => new Map(),
  getReviewRow: vi.fn(async () => null),
  pageReviewState: () => 'clean',
}));

const PAGES = 120;
const pages: WikiEntry[] = Array.from({ length: PAGES }, (_, i) => ({
  relPath: `questions/页面${i}.md`, name: `页面${i}.md`, isDir: false, mtimeMs: 1000 + i,
}));
const body = (i: number) => `# 页面${i}\n\n${'正文 [[页面' + ((i + 1) % PAGES) + ']] '.repeat(200)}`;

/** 主题页上同时挂着的几处索引消费者（顶栏、开屏、页面、文档）各用一次 */
function Consumer() {
  useWikiIndex();
  return null;
}

async function flush() {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}

beforeEach(() => {
  __resetWikiIndexScheduling();
  useWikiIndexStore.setState(useWikiIndexStore.getInitialState(), true);
  useWikiStore.setState({ root: '/wiki/a' });
  vi.mocked(listTree).mockReset().mockResolvedValue(pages);
  vi.mocked(readFile).mockReset().mockImplementation(async (_root, rel) => body(Number(rel.match(/\d+/)![0])));
});
afterEach(() => vi.useRealTimers());


async function mountConsumers(count = 4) {
  render(<>{Array.from({ length: count }, (_, i) => <Consumer key={i} />)}</>);
  await flush();
  vi.mocked(readFile).mockClear();
  vi.mocked(listTree).mockClear();
}

/** 往后拨钟再切回窗口（节流按时间算） */
async function focusAfter(ms: number) {
  vi.setSystemTime(Date.now() + ms);
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
}

describe('useWikiIndex · 切回窗口', () => {
  it('四处消费者同时挂着，切回一次只整库读一遍', async () => {
    await mountConsumers(4);
    const t0 = performance.now();
    await focusAfter(60_000);
    if (process.env.WIKI_FOCUS_BENCH) {
      process.stdout.write(`BENCH listTree=${vi.mocked(listTree).mock.calls.length} readFile=${vi.mocked(readFile).mock.calls.length} ms=${(performance.now() - t0).toFixed(1)}\n`);
    }
    expect(listTree).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledTimes(PAGES);
  });

  it('盘面没变：索引、归属、审查三态都还是原来的对象，loading 不闪', async () => {
    await mountConsumers(2);
    const before = useWikiIndexStore.getState();
    const changes: string[] = [];
    const off = useWikiIndexStore.subscribe((s, prev) => {
      for (const key of ['index', 'attribution', 'reviewStates', 'loading', 'warnings'] as const) if (s[key] !== prev[key]) changes.push(key);
    });
    await focusAfter(60_000);
    off();
    expect(readFile).toHaveBeenCalledTimes(PAGES);
    expect(changes).toEqual([]);
    expect(useWikiIndexStore.getState().index).toBe(before.index);
  });

  it('外部工具改了一页：切回后索引换成新内容', async () => {
    await mountConsumers(2);
    const before = useWikiIndexStore.getState().index;
    vi.mocked(readFile).mockImplementation(async (_root, rel) =>
      rel === 'questions/页面0.md' ? '# 页面0\n\n改过了，链到 [[页面5]]' : body(Number(rel.match(/\d+/)![0])));
    await focusAfter(60_000);
    const after = useWikiIndexStore.getState().index;
    expect(after).not.toBe(before);
    expect(after.byRel.get('questions/页面0.md')?.outLinks).toContain('questions/页面5.md');
  });

  it('2 秒内连着切回不重复读', async () => {
    await mountConsumers(2);
    await focusAfter(60_000);
    await focusAfter(500);
    expect(listTree).toHaveBeenCalledTimes(1);
  });

  it('文件监听接上后：切回不整库重读，5 分钟后才兜底一次；断开后恢复', async () => {
    await mountConsumers(2);
    setWikiWatchedRoot('/wiki/a');
    await focusAfter(60_000);
    expect(listTree).not.toHaveBeenCalled();
    await focusAfter(5 * 60_000);
    expect(listTree).toHaveBeenCalledTimes(1);
    setWikiWatchedRoot(null);
    await focusAfter(3000);
    expect(listTree).toHaveBeenCalledTimes(2);
  });

  it('后台这一趟途中索引被单页增量改过：以增量为准，这一趟作废', async () => {
    await mountConsumers(1);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(listTree).mockImplementationOnce(async () => { await gate; return pages; });
    vi.setSystemTime(Date.now() + 60_000);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(useWikiIndexStore.getState().loading).toBe(false);
    useWikiIndexStore.getState().applyDraft('questions/页面1.md', '# 页面1\n\n草稿链到 [[页面9]]');
    const drafted = useWikiIndexStore.getState().index;
    expect(drafted.byRel.get('questions/页面1.md')?.outLinks).toContain('questions/页面9.md');
    release();
    await flush();
    expect(useWikiIndexStore.getState().index).toBe(drafted);
  });

  it('卸载最后一个消费者后不再听切回', async () => {
    const view = render(<Consumer />);
    await flush();
    view.unmount();
    vi.mocked(listTree).mockClear();
    await focusAfter(60_000);
    expect(listTree).not.toHaveBeenCalled();
  });
});
