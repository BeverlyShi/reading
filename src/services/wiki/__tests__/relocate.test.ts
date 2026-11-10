/**
 * relocate（主题即文件夹 · 批 1）：挪文件 / 挪文件夹之后，按 rel 记的状态一个不漏地改键；
 * 正文里写死路径的引用跟着换；删除后的清理。
 *
 * wiki_page_state 与 books 的 SQL 接真 sqlite（node:sqlite 内存库 + 生产迁移），语句本身一并验到。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import type { PageAttributionPorts } from '../pageAttribution';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  moves: [] as Array<{ from: string; to: string }>,
  commits: [] as string[],
  failMoveTo: null as string | null,
}));

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  },
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
  commitWiki: vi.fn(async (_root: string, _rel?: string, message?: string) => { fs.commits.push(message ?? ''); }),
  moveEntry: vi.fn(async (_root: string, from: string, to: string) => {
    if (to === fs.failMoveTo) throw new Error('目标已存在');
    fs.moves.push({ from, to });
    for (const rel of [...fs.files.keys()]) {
      const next = rel === from ? to : rel.startsWith(`${from}/`) ? `${to}${rel.slice(from.length)}` : null;
      if (next) { fs.files.set(next, fs.files.get(rel)!); fs.files.delete(rel); }
    }
  }),
}));

import { rewritePathRefsInText, relocate, relocateRemoved, rekeyRelState, withExcerptCompanions } from '../relocate';
import { buildWikiIndex } from '../wikiIndex';
import { remapKnowledgeGroups, remapKnowledgeLayouts } from '../knowledgeMapStorage';
import { clearBookLocationStatements, rekeyBookLocationStatements } from '@/services/bookLocationService';
import { remapSavedTabsRels } from '@/components/wiki/pageTabsStorage';
import { readRecent, recentStorageKey } from '@/services/recent/recentStore';
import { TOPIC_PINS_KEY, useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';

const ROOT = '/wiki';

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  const exec = {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
  const ports: PageAttributionPorts = {
    select: exec.select,
    executeBatch: async (statements: BatchStatement[]) => {
      for (const s of statements) await exec.execute(s.sql, s.params);
    },
  };
  return { exec, ports };
}

async function seedState(exec: ReturnType<typeof makeDb>['exec'], rel: string, user = 1, ai = 0) {
  await exec.execute(
    `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [ROOT, rel, `hash:${rel}`, user, ai, `snap:${rel}`, 1, 1],
  );
}

const stateRels = (exec: ReturnType<typeof makeDb>['exec']) =>
  exec.select<Array<{ rel: string; last_seen_hash: string; review_snapshot: string }>>(
    'SELECT rel, last_seen_hash, review_snapshot FROM wiki_page_state ORDER BY rel',
  );

let db: ReturnType<typeof makeDb>;

beforeEach(async () => {
  fs.files.clear();
  fs.moves.length = 0;
  fs.commits.length = 0;
  fs.failMoveTo = null;
  localStorage.clear();
  useTopicPinsStore.setState({ pins: {} });
  useWikiStore.setState({ root: ROOT, tree: [], lastRelMoves: null });
  db = makeDb();
  await migrate(db.exec as unknown as Parameters<typeof migrate>[0]);
});

function seedLocalState() {
  useTopicPinsStore.getState().setRels(ROOT, ['甲/主题.md', 'questions/别的.md']);
  localStorage.setItem('pageTabs:甲/主题.md', JSON.stringify({
    panes: [{ tabs: [
      { rel: '甲/主题.md', history: ['甲/主题.md'], cursor: 0, main: true },
      { rel: '甲/笔记.md', history: ['甲/概念与实体/a.md', '甲/笔记.md'], cursor: 1 },
      { rel: 'book:b1', history: ['book:b1'], cursor: 0 },
    ], active: 1 }],
    focusedPane: 0,
  }));
  localStorage.setItem('pageTabs:questions/别的.md', JSON.stringify({
    panes: [{ tabs: [{ rel: '甲/笔记.md', history: ['甲/笔记.md'], cursor: 0 }], active: 0 }],
    focusedPane: 0,
  }));
  localStorage.setItem(recentStorageKey(ROOT), JSON.stringify([
    { kind: 'wiki', key: '甲/笔记.md' },
    { kind: 'reader', key: '甲/笔记.md' },
    { kind: 'wiki', key: '甲乙/x.md' },
  ]));
}

describe('rekeyRelState · 挪文件夹', () => {
  it('wiki_page_state、固定、标签（键与内容）、最近都按前缀改键，原文标签与名字相近的不动', async () => {
    seedLocalState();
    await seedState(db.exec, '甲/主题.md');
    await seedState(db.exec, '甲/笔记.md');
    await seedState(db.exec, '甲乙/x.md');

    await rekeyRelState(ROOT, [{ from: '甲', to: '乙' }], { statePorts: db.ports, knownRels: ['甲/主题.md', '甲/笔记.md', '甲乙/x.md'] });

    expect(await stateRels(db.exec)).toEqual([
      { rel: '乙/主题.md', last_seen_hash: 'hash:甲/主题.md', review_snapshot: 'snap:甲/主题.md' },
      { rel: '乙/笔记.md', last_seen_hash: 'hash:甲/笔记.md', review_snapshot: 'snap:甲/笔记.md' },
      { rel: '甲乙/x.md', last_seen_hash: 'hash:甲乙/x.md', review_snapshot: 'snap:甲乙/x.md' },
    ]);
    expect(useTopicPinsStore.getState().pins[ROOT]).toEqual(['乙/主题.md', 'questions/别的.md']);
    expect(JSON.parse(localStorage.getItem(TOPIC_PINS_KEY)!)[ROOT]).toEqual(['乙/主题.md', 'questions/别的.md']);

    expect(localStorage.getItem('pageTabs:甲/主题.md')).toBeNull();
    const moved = JSON.parse(localStorage.getItem('pageTabs:乙/主题.md')!);
    expect(moved.panes[0].tabs.map((t: { rel: string }) => t.rel)).toEqual(['乙/主题.md', '乙/笔记.md', 'book:b1']);
    expect(moved.panes[0].tabs[1].history).toEqual(['乙/概念与实体/a.md', '乙/笔记.md']);
    const other = JSON.parse(localStorage.getItem('pageTabs:questions/别的.md')!);
    expect(other.panes[0].tabs[0]).toMatchObject({ rel: '乙/笔记.md', history: ['乙/笔记.md'] });

    expect(readRecent(ROOT)).toEqual([
      { kind: 'wiki', key: '乙/笔记.md' },
      { kind: 'reader', key: '甲/笔记.md' },
      { kind: 'wiki', key: '甲乙/x.md' },
    ]);
    expect(useWikiStore.getState().lastRelMoves?.moves).toEqual(expect.arrayContaining([
      { from: '甲', to: '乙' },
      { from: '甲/主题.md', to: '乙/主题.md' },
      { from: '甲/笔记.md', to: '乙/笔记.md' },
    ]));
  });

  it('挪单个文件；新位置已有行时编辑者标位取并集；notifyOpenViews:false 不通知界面', async () => {
    await seedState(db.exec, '输出/旧.md', 0, 1);
    await seedState(db.exec, '输出/新.md', 1, 0);
    await rekeyRelState(ROOT, [{ from: '输出/旧.md', to: '输出/新.md' }], { statePorts: db.ports, notifyOpenViews: false });
    expect(await db.exec.select('SELECT rel, last_seen_hash, edited_by_user, edited_by_ai FROM wiki_page_state'))
      .toEqual([{ rel: '输出/新.md', last_seen_hash: 'hash:输出/旧.md', edited_by_user: 1, edited_by_ai: 1 }]);
    expect(useWikiStore.getState().lastRelMoves).toBeNull();
  });

  it('没有固定记录的根不落空列表（不挡首次种子）', async () => {
    await rekeyRelState(ROOT, [{ from: 'a.md', to: 'b.md' }], { statePorts: db.ports });
    expect(ROOT in useTopicPinsStore.getState().pins).toBe(false);
  });
});

describe('地图坐标与分组改键（纯函数）', () => {
  it('page: 节点按前缀换，分组值里的主题跟着换，book: 节点不动；false 整条丢掉', () => {
    const layouts = { [ROOT]: { 'page:甲/主题.md': { x: 1, y: 2 }, 'page:甲/a.md': { x: 3, y: 4 }, 'book:b1': { x: 5, y: 6 } }, other: {} };
    const map = (rel: string) => (rel === '甲' || rel.startsWith('甲/') ? `乙${rel.slice(1)}` : null);
    expect(remapKnowledgeLayouts(layouts, ROOT, map)[ROOT]).toEqual({
      'page:乙/主题.md': { x: 1, y: 2 }, 'page:乙/a.md': { x: 3, y: 4 }, 'book:b1': { x: 5, y: 6 },
    });
    const groups = { [ROOT]: { 'page:甲/a.md': 'member:page:甲/主题.md', 'book:b1': 'near:page:甲/主题.md', 'page:x.md': 'between' } };
    expect(remapKnowledgeGroups(groups, ROOT, map)[ROOT]).toEqual({
      'page:乙/a.md': 'member:page:乙/主题.md', 'book:b1': 'near:page:乙/主题.md', 'page:x.md': 'between',
    });
    expect(remapKnowledgeLayouts(layouts, ROOT, () => null)).toBe(layouts);
    expect(remapKnowledgeLayouts(layouts, ROOT, rel => (rel === '甲/a.md' ? false : null))[ROOT])
      .toEqual({ 'page:甲/主题.md': { x: 1, y: 2 }, 'book:b1': { x: 5, y: 6 } });
  });
});

describe('books.rel_path 改键语句', () => {
  it('按文件夹前缀改，名字相近的不动；删除时置空', async () => {
    for (const [id, rel] of [['b1', '甲/论文/a.pdf'], ['b2', '甲乙/b.pdf'], ['b3', '甲/c.pdf'], ['b4', '😀/d.pdf']]) {
      await db.exec.execute('INSERT INTO books (id, file_path, title, created_at, rel_path) VALUES (?, ?, ?, 0, ?)', [id, `/x/${id}`, id, rel]);
    }
    await db.ports.executeBatch(rekeyBookLocationStatements([{ from: '甲', to: '乙' }, { from: '😀', to: '🙂🙂' }]));
    expect(await db.exec.select('SELECT id, rel_path FROM books ORDER BY id')).toEqual([
      { id: 'b1', rel_path: '乙/论文/a.pdf' },
      { id: 'b2', rel_path: '甲乙/b.pdf' },
      { id: 'b3', rel_path: '乙/c.pdf' },
      { id: 'b4', rel_path: '🙂🙂/d.pdf' },
    ]);
    await db.ports.executeBatch(clearBookLocationStatements(['乙/论文']));
    expect(await db.exec.select("SELECT id FROM books WHERE rel_path IS NULL")).toEqual([{ id: 'b1' }]);
  });
});

describe('books.file_path 跟着副本改', () => {
  it('给了 root：指着 wiki 里副本的 file_path 换前缀，指着别处的不动', async () => {
    const rows = [
      ['b1', '/wiki/甲/论文/a.pdf', '甲/论文/a.pdf'],
      ['b2', 'https://example.com/a', '甲/网页.md'],
      ['b3', '/Users/me/Downloads/c.pdf', null],
      ['b4', '/wiki/甲乙/d.pdf', '甲乙/d.pdf'],
    ];
    for (const [id, filePath, rel] of rows) {
      await db.exec.execute('INSERT INTO books (id, file_path, title, created_at, rel_path) VALUES (?, ?, ?, 0, ?)', [id, filePath, id, rel]);
    }
    await db.ports.executeBatch(rekeyBookLocationStatements([{ from: '甲', to: '乙' }], '/wiki/'));
    expect(await db.exec.select('SELECT id, file_path, rel_path FROM books ORDER BY id')).toEqual([
      { id: 'b1', file_path: '/wiki/乙/论文/a.pdf', rel_path: '乙/论文/a.pdf' },
      { id: 'b2', file_path: 'https://example.com/a', rel_path: '乙/网页.md' },
      { id: 'b3', file_path: '/Users/me/Downloads/c.pdf', rel_path: null },
      { id: 'b4', file_path: '/wiki/甲乙/d.pdf', rel_path: '甲乙/d.pdf' },
    ]);
  });
});

describe('照片集的相册文件夹被挪', () => {
  it('photos 的正片与 Live Photo 的 mov 跟着换前缀，缩略图（数据目录）不动', async () => {
    await db.exec.execute('INSERT INTO books (id, file_path, title, format, created_at, rel_path) VALUES (?, ?, ?, ?, 0, ?)', ['p', 'photos://p', '旅行', 'photos', '甲/旅行']);
    await db.exec.execute(
      `INSERT INTO photos (id, album_id, file_path, thumb_path, source_path, file_name, size_bytes, live_video_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['x', 'p', '/wiki/甲/旅行/IMG_1.jpg', '/data/photos/p/thumbs/x.jpg', '/src/IMG_1.HEIC', 'IMG_1.HEIC', 1, '/wiki/甲/旅行/IMG_1_live.mov', 0],
    );
    await db.ports.executeBatch(rekeyBookLocationStatements([{ from: '甲/旅行', to: '乙/旅行' }], '/wiki'));
    expect(await db.exec.select('SELECT file_path, thumb_path, live_video_path FROM photos')).toEqual([
      { file_path: '/wiki/乙/旅行/IMG_1.jpg', thumb_path: '/data/photos/p/thumbs/x.jpg', live_video_path: '/wiki/乙/旅行/IMG_1_live.mov' },
    ]);
    expect(await db.exec.select('SELECT rel_path FROM books')).toEqual([{ rel_path: '乙/旅行' }]);
  });
});

describe('挪原文时旁边的摘录页跟着走', () => {
  it('原文（书的位置或快照）旁边有「 摘录.md」就加一条，改成新名字；不是原文、没有摘录、已经在挪的不加', () => {
    const index = {
      bookLocations: new Map([['b1', '甲/论文/a.pdf'], ['b2', '甲/相册']]),
      sourceSnapshots: new Map([['甲/网页.md', 'b3']]),
    };
    const known = ['甲/论文/a 摘录.md', '甲/网页 摘录.md', '甲/相册 摘录.md', '甲/总结 摘录.md'];
    expect(withExcerptCompanions([
      { from: '甲/论文/a.pdf', to: '乙/b.pdf' },
      { from: '甲/网页.md', to: '乙/网页.md' },
      { from: '甲/总结.md', to: '乙/总结.md' },
      { from: '甲/相册', to: '乙/相册' },
      { from: '甲/相册 摘录.md', to: '乙/x 摘录.md' },
    ], index, known)).toEqual([
      { from: '甲/论文/a.pdf', to: '乙/b.pdf' },
      { from: '甲/网页.md', to: '乙/网页.md' },
      { from: '甲/总结.md', to: '乙/总结.md' },
      { from: '甲/相册', to: '乙/相册' },
      { from: '甲/相册 摘录.md', to: '乙/x 摘录.md' },
      { from: '甲/论文/a 摘录.md', to: '乙/b 摘录.md' },
      { from: '甲/网页 摘录.md', to: '乙/网页 摘录.md' },
    ]);
  });
});

describe('标签内容改键（纯函数）', () => {
  it('没碰到原样返回同一个对象', () => {
    const saved = { panes: [{ tabs: [{ rel: 'book:b1', history: ['book:b1'] }] }] };
    expect(remapSavedTabsRels(saved, () => 'x')).not.toBe(saved);
    expect(remapSavedTabsRels(saved, () => null)).toBe(saved);
  });
});

describe('正文路径引用改写', () => {
  it('带目录的链接、markdown 链接、引用块 src 换新 rel；只写名字的与代码里的不动', () => {
    const text = [
      '见 [[甲/a]] 与 [[甲/a.md|别名]]、[[a]]',
      '[文字](甲/a.md) 和 [外链](https://x.com/甲/a.md)',
      ':::excerpt{src=甲/a.md block=abc123}',
      '引文',
      ':::',
      '`[[甲/a]]`',
    ].join('\n');
    expect(rewritePathRefsInText(text, '甲/a.md', '乙/a.md')).toBe([
      '见 [[乙/a]] 与 [[乙/a.md|别名]]、[[a]]',
      '[文字](乙/a.md) 和 [外链](https://x.com/甲/a.md)',
      ':::excerpt{src=乙/a.md block=abc123}',
      '引文',
      ':::',
      '`[[甲/a]]`',
    ].join('\n'));
  });

  it('主题页挪到文件夹：markdown 链接换的是文件名「主题」不是标题', () => {
    expect(rewritePathRefsInText('[t](甲/主题.md)', '甲/主题.md', '乙/主题.md')).toBe('[t](乙/主题.md)');
    expect(rewritePathRefsInText('[t](questions/题.md)', 'questions/题.md', '题/主题.md')).toBe('[t](题/主题.md)');
  });
});

describe('relocate', () => {
  it('挪文件夹：盘上挪、状态改键、引用方改路径（引用方自己也挪了就写到新位置）、提交一次、通知刷新', async () => {
    fs.files.set('甲/主题.md', '---\nstatus: 未解答\n---\n\n');
    fs.files.set('甲/a.md', '---\n---\n\n见 [[甲/b]]');
    fs.files.set('甲/b.md', '---\n---\n\n正文');
    fs.files.set('输出/稿.md', '---\n---\n\n[x](甲/a.md) 与 [[a]]');
    const index = await buildWikiIndex({
      listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
      readFile: async rel => fs.files.get(rel)!,
    });
    await seedState(db.exec, '甲/a.md');
    useTopicPinsStore.getState().setRels(ROOT, ['甲/主题.md']);

    const done = await relocate(ROOT, [{ from: '甲', to: '乙' }], { index, statePorts: db.ports });

    expect(done).toEqual([{ from: '甲', to: '乙' }]);
    expect(fs.moves).toEqual([{ from: '甲', to: '乙' }]);
    expect(fs.files.get('乙/a.md')).toBe('---\n---\n\n见 [[乙/b]]');
    expect(fs.files.get('输出/稿.md')).toBe('---\n---\n\n[x](乙/a.md) 与 [[a]]');
    expect(await stateRels(db.exec)).toEqual([{ rel: '乙/a.md', last_seen_hash: 'hash:甲/a.md', review_snapshot: 'snap:甲/a.md' }]);
    expect(useTopicPinsStore.getState().pins[ROOT]).toEqual(['乙/主题.md']);
    expect(fs.commits).toHaveLength(1);
    expect(useWikiStore.getState().lastRelMoves?.moves).toEqual(expect.arrayContaining([{ from: '甲/a.md', to: '乙/a.md' }]));
  });

  it('refresh: false 不重列树、不重建索引；改写过路径的页和新正文报给 onRewritten', async () => {
    fs.files.set('甲/主题.md', '---\nstatus: 未解答\n---\n\n');
    fs.files.set('甲/a.md', '---\n---\n\n正文');
    fs.files.set('输出/稿.md', '---\n---\n\n[x](甲/a.md)');
    const index = await buildWikiIndex({
      listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
      readFile: async rel => fs.files.get(rel)!,
    });
    const refresh = vi.spyOn(useWikiIndexStore.getState(), 'refresh');
    const onRewritten = vi.fn();
    await relocate(ROOT, [{ from: '甲/a.md', to: '甲/b.md' }], { index, refresh: false, commit: false, onRewritten });
    expect(onRewritten).toHaveBeenCalledWith([{ rel: '输出/稿.md', text: '---\n---\n\n[x](甲/b.md)' }]);
    expect(refresh).not.toHaveBeenCalled();
    expect(fs.commits).toHaveLength(0);
  });

  it('中途某一条挪不动：已挪成的照样改状态、提交，然后抛错', async () => {
    fs.files.set('a.md', 'A');
    fs.files.set('b.md', 'B');
    fs.failMoveTo = 'd.md';
    await seedState(db.exec, 'a.md');
    await expect(relocate(ROOT, [{ from: 'a.md', to: 'c.md' }, { from: 'b.md', to: 'd.md' }], { statePorts: db.ports }))
      .rejects.toThrow('目标已存在');
    expect(await stateRels(db.exec)).toEqual([{ rel: 'c.md', last_seen_hash: 'hash:a.md', review_snapshot: 'snap:a.md' }]);
    expect(fs.commits).toHaveLength(1);
  });
});

describe('relocateRemoved', () => {
  it('固定、以它为宿主的标签、最近里摘掉；wiki_page_state 留着', async () => {
    seedLocalState();
    await seedState(db.exec, '甲/主题.md');
    await relocateRemoved(ROOT, ['甲']);
    expect(useTopicPinsStore.getState().pins[ROOT]).toEqual(['questions/别的.md']);
    expect(localStorage.getItem('pageTabs:甲/主题.md')).toBeNull();
    expect(localStorage.getItem('pageTabs:questions/别的.md')).not.toBeNull();
    expect(readRecent(ROOT)).toEqual([{ kind: 'reader', key: '甲/笔记.md' }, { kind: 'wiki', key: '甲乙/x.md' }]);
    expect(await stateRels(db.exec)).toHaveLength(1);
  });
});
