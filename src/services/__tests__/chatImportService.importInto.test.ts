/**
 * importIntoFolder 撞重复的落盘（任务 15 第二步）：挪原文、放替身走知识库服务的写入命令（files.move / files.addAliases），
 * 不再在界面里自己挪文件、写替身。导入本身用桩（导入管线另有测试）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('pdfjs-dist', () => ({
  getDocument: () => ({ promise: Promise.resolve({}), destroy: () => Promise.resolve() }),
  GlobalWorkerOptions: { workerSrc: '' },
}));

const { books, calls } = vi.hoisted(() => ({
  books: [] as Array<Record<string, unknown>>,
  calls: [] as Array<[string, unknown]>,
}));

vi.mock('../bookService', () => ({
  getAllBooks: async () => books,
  getAllTopics: async () => [],
}));
vi.mock('../photoService', () => ({ scanImportPaths: async () => null }));
vi.mock('../sources/bookFolders', () => ({ refreshWikiViews: vi.fn(async () => {}) }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ root: '/wiki' }) } }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index: { sourceRefs: [] } }) } }));
vi.mock('../api', () => ({
  getApi: () => ({
    call: async (op: string, args: { entries?: Array<{ rel: string }>; targetDir?: string; destDir?: string }) => {
      calls.push([op, args]);
      if (op === 'files.move') return [{ rel: args.entries![0].rel, status: 'moved', to: `${args.targetDir}/深度工作.pdf` }];
      if (op === 'files.addAliases') return [{ target: 'b1', status: 'created', rel: `${args.destDir}/深度工作 引用.md` }];
      throw new Error(`unexpected ${op}`);
    },
  }),
}));

import { importIntoFolder } from '../chatImportService';

const dupDeps = {
  importBooks: async () => [{ error: 'DUPLICATE', existingBookId: 'b1' }],
  findBookByPath: () => books[0],
  topicNameOf: async () => null,
  notify: () => {},
  isDesktop: () => true,
  now: () => 0,
} as never;

beforeEach(() => {
  calls.length = 0;
  books.length = 0;
});

describe('importIntoFolder 撞重复', () => {
  it('还在待整理：经 files.move 挪进目标文件夹', async () => {
    books.push({ id: 'b1', title: '深度工作', filePath: '/tmp/a.pdf', format: 'pdf', relPath: '待整理/深度工作.pdf', createdAt: 0 });
    const [out] = await importIntoFolder([{ kind: 'url', value: 'https://e.com/a' }], 'AI', { deps: dupDeps });
    expect(calls).toEqual([['files.move', { entries: [{ kind: 'book', rel: '待整理/深度工作.pdf', bookId: 'b1' }], targetDir: 'AI' }]]);
    expect(out).toMatchObject({ status: 'imported', rel: 'AI/深度工作.pdf', movedFromInbox: true });
  });

  it('在别的主题：经 files.addAliases 放替身', async () => {
    books.push({ id: 'b1', title: '深度工作', filePath: '/tmp/a.pdf', format: 'pdf', relPath: '心理学/深度工作.pdf', createdAt: 0 });
    const [out] = await importIntoFolder([{ kind: 'url', value: 'https://e.com/a' }], 'AI', { deps: dupDeps });
    expect(calls).toEqual([['files.addAliases', { bookIds: ['b1'], destDir: 'AI' }]]);
    expect(out).toMatchObject({ status: 'aliased', rel: 'AI/深度工作 引用.md', existingTopic: '心理学' });
  });

  it('目标主题里已有：跳过，不调写入命令', async () => {
    books.push({ id: 'b1', title: '深度工作', filePath: '/tmp/a.pdf', format: 'pdf', relPath: 'AI/深度工作.pdf', createdAt: 0 });
    const [out] = await importIntoFolder([{ kind: 'url', value: 'https://e.com/a' }], 'AI', { deps: dupDeps });
    expect(calls).toEqual([]);
    expect(out).toMatchObject({ status: 'skipped', existingTopic: 'AI' });
  });
});
