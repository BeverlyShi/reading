import { describe, it, expect, vi, beforeEach } from 'vitest';

const readFile = vi.hoisted(() => vi.fn());
const writeFile = vi.hoisted(() => vi.fn(async () => {}));
const createTopicOutput = vi.hoisted(() => vi.fn(async () => 'outputs/京都 · 挑选.md'));
const refreshIndex = vi.hoisted(() => vi.fn(async () => {}));
const wikiState = vi.hoisted(() => ({
  root: '/wiki' as string | null,
  tree: [{ relPath: 'outputs/已有.md' }],
  noteExternalWrite: vi.fn(),
  refreshTree: vi.fn(async () => {}),
}));
const index = vi.hoisted(() => ({
  byRel: new Map([['questions/旅行.md', { rel: 'questions/旅行.md', title: '旅行' }]]),
}));

vi.mock('@/services/wiki/wikiService', () => ({ readFile, writeFile }));
vi.mock('@/services/topics/createOutput', () => ({ createTopicOutput }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: vi.fn(async () => {}) }));
vi.mock('@/services/wiki/citeTo', () => ({ flashElement: vi.fn() }));
vi.mock('@/components/wiki/citeSource', () => ({ openEditorsFor: () => [] }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => wikiState } }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index, refresh: refreshIndex }) } }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => ({ books: [{ id: 'alb1', title: '京都' }] }) } }));

const { putPhotosIntoSummary } = await import('../putIntoSummary');
const { parsePhotoFence } = await import('@reading/core/wikiPhotoFence');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('putPhotosIntoSummary', () => {
  it('新建：挂在照片集所在主题下，名字「照片集名 · 挑选」，正文就是照片模块', async () => {
    const rel = await putPhotosIntoSummary({ albumId: 'alb1', photoIds: ['p1', 'p2'], target: 'new', topicRel: 'questions/旅行.md' });
    expect(rel).toBe('outputs/京都 · 挑选.md');
    const [root, topicTitle, taken, opts] = createTopicOutput.mock.calls[0] as unknown as [string, string, string[], { name: string; body: string }];
    expect(root).toBe('/wiki');
    expect(topicTitle).toBe('旅行');
    expect(taken).toEqual(['questions/旅行.md', 'outputs/已有.md']);
    expect(opts.name).toBe('京都 · 挑选');
    expect(opts.body.endsWith('```\n')).toBe(true);
    expect(parsePhotoFence(opts.body)).toMatchObject({ album: 'alb1', photos: ['p1', 'p2'], groups: null, keep: [] });
    expect(wikiState.refreshTree).toHaveBeenCalled();
    expect(refreshIndex).toHaveBeenCalled();
  });

  it('追加到没开着的总结页：读盘、空一行接在末尾、写回并通知重读', async () => {
    readFile.mockResolvedValue('---\ntopic: 旅行\n---\n\n已有的一段。\n\n\n');
    const rel = await putPhotosIntoSummary({ albumId: 'alb1', photoIds: ['p3'], target: { rel: 'outputs/已有.md' }, topicRel: 'questions/旅行.md' });
    expect(rel).toBe('outputs/已有.md');
    const [, writtenRel, content] = writeFile.mock.calls[0] as unknown as [string, string, string];
    expect(writtenRel).toBe('outputs/已有.md');
    expect(content).toMatch(/已有的一段。\n\n```reading-photos \{"version":1\}\n\{"album":"alb1",.*"photos":\["p3"\].*\}\n```\n$/);
    expect(wikiState.noteExternalWrite).toHaveBeenCalledWith('outputs/已有.md');
    expect(refreshIndex).toHaveBeenCalled();
    expect(createTopicOutput).not.toHaveBeenCalled();
  });
});
