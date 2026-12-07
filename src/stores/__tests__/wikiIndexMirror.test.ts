/**
 * wikiIndexStore 作为服务索引的镜像（任务 9b）：拉快照、收批次、草稿先发、立即对盘、resync 重拉、审查两态细判。
 * 服务用一个假的预加载桥（window.wenji.api）顶替：call 回信封，onChange 由测试手动推批次。
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeMessage, PageMeta, TopicMeta } from '@reading/core/api';
import { __setApiForTests } from '@/services/api';
import { __resetEntityCache, getEntitySnapshot } from '../entityCache';
import { __resetWikiIndexScheduling, useWikiIndexStore } from '../wikiIndexStore';
import { useWikiStore } from '../wikiStore';

vi.mock('@/services/bookLocationService', () => ({
  getBookLocations: vi.fn(async () => new Map([['b1', 'AI/书.pdf']])),
  onBookLocationsChanged: vi.fn(() => () => {}),
}));
const reads = vi.hoisted(() => ({ text: new Map<string, string>() }));
vi.mock('@/services/wiki/wikiService', async orig => ({
  ...(await orig<typeof import('@/services/wiki/wikiService')>()),
  readFile: vi.fn(async (_root: string, rel: string) => reads.text.get(rel) ?? ''),
  listTree: vi.fn(async () => []),
}));
vi.mock('@/services/wiki/reviewEngine', async orig => ({
  ...(await orig<typeof import('@/services/wiki/reviewEngine')>()),
  getReviewRow: vi.fn(async (_root: string, rel: string) => ({ rel, reviewSnapshot: '快照', reviewedAt: 1, editedByUser: true })),
}));

function meta(rel: string, over: Partial<PageMeta> = {}): PageMeta {
  const title = rel.split('/').pop()!.replace(/\.md$/, '');
  return {
    rel, type: 'output', title, status: '未解答', topic: null, createdAt: null, mtimeMs: 1, hash: `h-${rel}`, version: 0,
    summary: '', bookId: null, bookIds: [], referenceBooks: {}, mergedFrom: [], outLinks: [], danglingLinks: [], linkNames: [],
    parseWarnings: [], noResearchNote: false, review: 'clean', editedBy: { user: false, ai: false }, ...over,
  };
}

interface Fake {
  pages: PageMeta[];
  topics: TopicMeta[];
  root: string | null;
  calls: Array<{ op: string; args: unknown }>;
  handlers: Set<(m: ChangeMessage) => void>;
  seq: number;
}
let fake: Fake;

function push(changes: unknown[]) {
  const msg = { type: 'changes', seq: ++fake.seq, instance: 'svc', origin: 'watcher', requestId: null, at: 0, changes } as ChangeMessage;
  for (const h of fake.handlers) h(msg);
}

function installFakeService() {
  fake = { pages: [], topics: [], root: '/wiki', calls: [], handlers: new Set(), seq: 0 };
  (window as unknown as { wenji: unknown }).wenji = {
    api: {
      call: async (op: string, args: unknown) => {
        fake.calls.push({ op, args });
        if (op === 'pages.snapshot') return { ok: true, result: { seq: fake.seq, pages: fake.pages, warnings: [], readFailures: [], root: fake.root, sources: [{ rel: 'AI/书 引用.md', kind: 'ref', bookId: 'b2' }] } };
        if (op === 'topics.list') return { ok: true, result: fake.topics };
        if (op === 'pages.refresh') return { ok: true, result: { seq: fake.seq } };
        return { ok: false, error: { code: 'unknown_op', message: op } };
      },
      cancel: () => {},
      onChange: (h: (m: ChangeMessage) => void) => { fake.handlers.add(h); return () => fake.handlers.delete(h); },
    },
  };
}

async function load() {
  useWikiStore.setState({ root: '/wiki' });
  await useWikiIndexStore.getState().refresh();
}

beforeEach(() => {
  __resetEntityCache();
  __resetWikiIndexScheduling();
  useWikiIndexStore.setState({ indexedRoot: null, loading: false, error: null, reviewStates: new Map(), attribution: new Map() });
  installFakeService();
  __setApiForTests(null);
  reads.text.clear();
});

afterEach(() => {
  delete (window as unknown as { wenji?: unknown }).wenji;
  __setApiForTests(null);
});

describe('快照', () => {
  it('拉快照灌进实体缓存，拼回老形状的索引', async () => {
    fake.pages = [
      meta('AI/主题.md', { type: 'question', title: 'AI', outLinks: ['AI/乙.md'], editedBy: { user: true, ai: false } }),
      meta('AI/乙.md', { title: '乙', editedBy: { user: false, ai: true } }),
      meta('AI/甲.md', { title: '甲', outLinks: ['AI/乙.md'] }),
      meta('AI/书 摘录.md', { type: 'excerpt', bookId: 'b1' }),
    ];
    await load();
    const s = useWikiIndexStore.getState();
    expect(s.indexedRoot).toBe('/wiki');
    expect(s.loading).toBe(false);
    expect([...s.index.byRel.keys()]).toHaveLength(4);
    expect(s.index.byType.output.map(p => p.title)).toEqual(['甲', '乙']);
    expect(s.index.backlinks.get('AI/乙.md')).toEqual(['AI/甲.md', 'AI/主题.md'].sort((a, b) => a.localeCompare(b)));
    expect(s.index.topicDirs).toEqual(new Set(['AI']));
    expect(s.index.bookIdToExcerpts.get('b1')).toEqual(['AI/书 摘录.md']);
    expect(s.index.sourceRefs?.get('AI/书 引用.md')).toBe('b2');
    expect(s.index.bookLocations?.get('b1')).toBe('AI/书.pdf');
    expect(s.attribution.get('AI/乙.md')).toEqual({ user: false, ai: true });
    expect(s.attribution.has('AI/甲.md')).toBe(false);
    expect(getEntitySnapshot().wikiReady).toBe(true);
  });

  it('服务还在别的根上：不收这份快照', async () => {
    vi.useFakeTimers();
    try {
      fake.root = '/old';
      fake.pages = [meta('x.md')];
      useWikiStore.setState({ root: '/wiki' });
      void useWikiIndexStore.getState().refresh();
      await vi.advanceTimersByTimeAsync(10);
      expect(useWikiIndexStore.getState().indexedRoot).toBeNull();
      // 服务换过来了：重试拿到新根的
      fake.root = '/wiki';
      await vi.advanceTimersByTimeAsync(300);
      expect(useWikiIndexStore.getState().indexedRoot).toBe('/wiki');
    } finally {
      vi.useRealTimers();
    }
  });

  it('resync(wiki) 重拉：没变的页沿用旧对象', async () => {
    fake.pages = [meta('a.md'), meta('b.md')];
    await load();
    const a = useWikiIndexStore.getState().index.byRel.get('a.md');
    fake.pages = [meta('a.md'), meta('b.md', { summary: '新' })];
    for (const h of fake.handlers) h({ type: 'resync', seq: ++fake.seq, instance: 'svc', scope: 'wiki', reason: 't', at: 0 });
    await vi.waitFor(() => expect(useWikiIndexStore.getState().index.byRel.get('b.md')?.summary).toBe('新'));
    expect(useWikiIndexStore.getState().index.byRel.get('a.md')).toBe(a);
  });
});

describe('批次', () => {
  it('page / backlinks 批次增量应用：别的页、别的类型列表沿用旧引用', async () => {
    fake.pages = [meta('a.md'), meta('b.md'), meta('AI/x 摘录.md', { type: 'excerpt', bookId: 'b1' })];
    await load();
    const before = useWikiIndexStore.getState().index;
    push([
      { entity: 'page', op: 'upsert', key: 'b.md', data: meta('b.md', { outLinks: ['a.md'] }) },
      { entity: 'backlinks', op: 'upsert', key: 'a.md', data: ['b.md'] },
    ]);
    const after = useWikiIndexStore.getState().index;
    expect(after).not.toBe(before);
    expect(after.byRel.get('a.md')).toBe(before.byRel.get('a.md'));
    expect(after.byRel.get('b.md')?.outLinks).toEqual(['a.md']);
    expect(after.backlinks.get('a.md')).toEqual(['b.md']);
    expect(after.byType.excerpt).toBe(before.byType.excerpt);
    expect(after.bookIdToExcerpts).toBe(before.bookIdToExcerpts);
    expect(after.topicDirs).toBe(before.topicDirs);
  });

  it('删页、新页：按类型列表跟着变', async () => {
    fake.pages = [meta('a.md'), meta('b.md')];
    await load();
    push([{ entity: 'page', op: 'remove', key: 'a.md' }, { entity: 'page', op: 'upsert', key: 'c.md', data: meta('c.md', { title: '丙' }) }]);
    const index = useWikiIndexStore.getState().index;
    expect(index.byType.output.map(p => p.rel).sort()).toEqual(['b.md', 'c.md']);
  });

  it('source 批次：替身表跟着变', async () => {
    await load();
    push([{ entity: 'source', op: 'remove', key: 'AI/书 引用.md' }, { entity: 'source', op: 'upsert', key: 'AI/快照.md', data: { rel: 'AI/快照.md', kind: 'snapshot', bookId: null } }]);
    const index = useWikiIndexStore.getState().index;
    expect(index.sourceRefs?.size).toBe(0);
    expect(index.sourceSnapshots?.has('AI/快照.md')).toBe(true);
  });

  it('topic 批次进实体缓存的主题表', async () => {
    fake.topics = [{ rel: 'AI/主题.md', dir: 'AI', name: 'AI', topicId: null, status: '未解答', intro: '', version: 0 }];
    await load();
    expect(getEntitySnapshot().topics.get('AI/主题.md')?.name).toBe('AI');
    push([{ entity: 'topic', op: 'remove', key: 'AI/主题.md' }]);
    expect(getEntitySnapshot().topics.size).toBe(0);
  });
});

describe('写盘后立刻跟上', () => {
  it('syncPages / refresh 请服务立刻对盘', async () => {
    await load();
    await useWikiIndexStore.getState().syncPages(['a.md', 'a.md', 'b.md']);
    await useWikiIndexStore.getState().refresh();
    const refreshes = fake.calls.filter(c => c.op === 'pages.refresh').map(c => c.args);
    expect(refreshes).toEqual([{ rels: ['a.md', 'b.md'] }, {}]);
  });
});

describe('草稿', () => {
  it('链接变了才发本地批次；服务侧字段沿用上一版', async () => {
    fake.pages = [
      meta('AI/主题.md', { type: 'question', title: 'AI' }),
      meta('AI/a.md', { title: 'a', hash: 'H', editedBy: { user: true, ai: false } }),
      meta('AI/b.md', { title: 'b' }),
    ];
    await load();
    useWikiIndexStore.getState().applyDraft('AI/a.md', '正文没有链接\n');
    const unchanged = useWikiIndexStore.getState().index;
    expect(unchanged.byRel.get('AI/a.md')?.outLinks).toEqual([]);

    useWikiIndexStore.getState().applyDraft('AI/a.md', '写了 [[b]]\n');
    const index = useWikiIndexStore.getState().index;
    const a = index.byRel.get('AI/a.md') as PageMeta;
    expect(a.outLinks).toEqual(['AI/b.md']);
    expect(a.hash).toBe('H');
    expect(a.editedBy).toEqual({ user: true, ai: false });
    expect(index.backlinks.get('AI/b.md')).toEqual(['AI/a.md']);
    expect(index.byRel.get('AI/b.md')).toBe(unchanged.byRel.get('AI/b.md'));
  });
});

describe('审查两态', () => {
  it('服务粗判 dirty 的才读正文细判；clean 直接 clean；用户没写过的不进表', async () => {
    reads.text.set('d.md', '改过的正文');
    reads.text.set('e.md', '快照');
    fake.pages = [
      meta('c.md', { editedBy: { user: true, ai: false }, review: 'clean' }),
      meta('d.md', { editedBy: { user: true, ai: true }, review: 'dirty' }),
      meta('e.md', { editedBy: { user: true, ai: true }, review: 'dirty' }),
      meta('f.md', { review: 'clean' }),
    ];
    await load();
    await vi.waitFor(() => expect(useWikiIndexStore.getState().reviewStates.get('e.md')).toBe('clean'));
    const states = useWikiIndexStore.getState().reviewStates;
    expect(states.get('c.md')).toBe('clean');
    expect(states.get('d.md')).toBe('dirty');
    expect(states.has('f.md')).toBe(false);
  });
});

describe('界面不再自己建索引', () => {
  it('src 里非测试代码不调 buildWikiIndex', () => {
    const root = path.resolve(__dirname, '../..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(abs); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        if (abs.endsWith(path.join('services', 'wiki', 'wikiIndex.ts'))) continue;
        if (/\bbuildWikiIndex\s*\(/.test(fs.readFileSync(abs, 'utf8'))) offenders.push(path.relative(root, abs));
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
