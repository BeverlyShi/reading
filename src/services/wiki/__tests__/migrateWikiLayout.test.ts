/**
 * migrateWikiLayout.test.ts — 老布局整理成主题即文件夹：多主题、资料子文件夹、无主题的概念、未归类原文、原件缺失、
 * 重名、二次运行幂等、中途失败后再跑。盘面是内存 Map（逻辑 rel → 文本，主题按逻辑 .md 存），ports 全是内存实现。
 */
import { describe, expect, it } from 'vitest';
import { SEED_CLAUDE, SEED_CLAUDE_LEGACY } from '@reading/core/wiki/seed';
import { parsePage } from '../frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic';
import { buildWikiIndex } from '../wikiIndex';
import {
  hasLegacyLayout, materialFolderPaths, migratedClaudeMd, migrateWikiLayout,
  type MigratableBook, type RelMove, type WikiLayoutMigrationPorts,
} from '../migrateWikiLayout';
import type { WikiEntry } from '../wikiService';

function topicDoc(head: string, materials?: unknown): string {
  return serializeNativeTopic({
    format: 'reading-topic', version: 1, head, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, noResearchNote: true,
    ...(materials ? { materials: materials as never } : {}),
  });
}

function makeDisk(initial: Record<string, string>, extraDirs: string[] = []) {
  const files = new Map(Object.entries(initial));
  const dirs = new Set(extraDirs);
  const keeps = new Set<string>();
  const parentsOf = (rel: string) => rel.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'));
  const allDirs = () => {
    const out = new Set(dirs);
    for (const rel of [...files.keys(), ...dirs]) for (const d of parentsOf(rel)) out.add(d);
    return out;
  };
  const tree = (): WikiEntry[] => [
    ...[...allDirs()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: true, mtimeMs: null })),
    ...[...files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  ];
  return { files, dirs, keeps, tree, allDirs };
}

type Disk = ReturnType<typeof makeDisk>;

function makePorts(disk: Disk, books: MigratableBook[], opts: { failMove?: Set<string> } = {}) {
  const log: string[] = [];
  const rekeyed: RelMove[][] = [];
  const pathRewrites: RelMove[][] = [];
  let journal: RelMove[] = [];
  let done = false;
  const ports: WikiLayoutMigrationPorts = {
    backupDatabase: async () => { log.push('backup'); return '/data/backups/x.db'; },
    commit: async message => { log.push(`commit:${message}`); },
    ensureGitignore: async () => { disk.files.set('.gitignore', '*.pdf'); },
    listTree: async () => disk.tree(),
    readFile: async rel => {
      const text = disk.files.get(rel);
      if (text === undefined) throw new Error(`not found: ${rel}`);
      return text;
    },
    writeFile: async (rel, content) => { disk.files.set(rel, content); },
    move: async (from, to) => {
      if (opts.failMove?.has(from)) { opts.failMove.delete(from); throw new Error(`move failed: ${from}`); }
      if (disk.files.has(to) || disk.allDirs().has(to)) throw new Error(`${to} already exists`);
      if (disk.files.has(from)) {
        disk.files.set(to, disk.files.get(from)!);
        disk.files.delete(from);
        return;
      }
      if (!disk.allDirs().has(from)) throw new Error(`${from} doesn't exist`);
      for (const rel of [...disk.files.keys()]) {
        if (rel.startsWith(`${from}/`)) { disk.files.set(`${to}${rel.slice(from.length)}`, disk.files.get(rel)!); disk.files.delete(rel); }
      }
    },
    ensureDir: async (dir, keep) => { disk.dirs.add(dir); if (keep) disk.keeps.add(dir); },
    removeEmptyDir: async dir => {
      if ([...disk.files.keys()].some(rel => rel.startsWith(`${dir}/`))) return false;
      for (const d of [...disk.dirs]) if (d === dir || d.startsWith(`${dir}/`)) disk.dirs.delete(d);
      return true;
    },
    listBooks: async () => books.map(book => ({ ...book })),
    placeBook: async (book, destDir, taken) => {
      if (book.filePath.startsWith('/missing')) return { status: 'missing' };
      for (let n = 1; ; n++) {
        const rel = `${destDir}/${n === 1 ? book.title : `${book.title} ${n}`}.pdf`;
        if (taken.has(rel) || disk.files.has(rel)) continue;
        disk.files.set(rel, 'BIN');
        const target = books.find(item => item.id === book.id)!;
        target.relPath = rel;
        return { status: 'placed', rel, sha1: 'sha' };
      }
    },
    rekey: async moves => { rekeyed.push(moves); },
    rewritePathRefs: async (_index, moves) => { pathRewrites.push(moves); },
    loadJournal: () => journal,
    saveJournal: moves => { journal = moves; },
    markDone: async () => { done = true; },
  };
  return { ports, log, rekeyed, pathRewrites, isDone: () => done, journal: () => journal };
}

async function indexOf(disk: Disk) {
  return buildWikiIndex({ listTree: async () => disk.tree(), readFile: async rel => disk.files.get(rel)! });
}

const book = (id: string, title: string, filePath = `/src/${id}.pdf`): MigratableBook => ({
  id, title, format: 'pdf', filePath, createdAt: 0, relPath: null,
});

function legacyWiki() {
  return makeDisk({
    'CLAUDE.md': SEED_CLAUDE_LEGACY,
    'questions/AI 记忆.md': topicDoc('---\nstatus: 未解答\nbook_ids: [b1, b2, b3]\n---\n\n', {
      folders: [{ id: 'f1', name: '论文', parentId: null }, { id: 'f2', name: '经典', parentId: 'f1' }],
      placements: { 'book:b1': 'f2' },
    }),
    'questions/写作.md': topicDoc('---\nstatus: 已回答\nbook_ids: [b4]\n---\n\n'),
    '输出/记忆综述.md': '---\ntopic: AI 记忆\n---\n\n见 [[情景记忆]]，摘自 :::excerpt{src=excerpts/MemGPT.md}\n',
    '输出/主题.md': '---\ntopic: 写作\n---\n\n叫「主题」的总结\n',
    '输出/无主题.md': '---\ncreated_at: 2026-01-01\n---\n\n正文\n',
    'concepts/情景记忆.md': '---\ntopic: AI 记忆\n---\n\n概念\n',
    'concepts/孤儿概念.md': '---\ncreated_at: 2026-01-01\n---\n\n没有主题\n',
    'entities/OpenAI.md': '---\ntopic: 写作\n---\n\n实体\n',
    'excerpts/MemGPT.md': '---\nbook_id: b1\n---\n\n一句 ^abc\n',
    'excerpts/丢了的书.md': '---\nbook_id: b3\n---\n\n一句\n',
  }, ['sources', 'questions', 'concepts', 'entities', 'excerpts']);
}

function legacyBooks(): MigratableBook[] {
  return [
    book('b1', 'MemGPT'),
    book('b2', 'MemGPT'),
    book('b3', '丢了的书', '/missing/b3.pdf'),
    book('b4', '写作课'),
    book('b5', '没归类'),
  ];
}

describe('纯函数', () => {
  it('materials 文件夹 → 两层路径，同层重名加序号，不占「概念与实体」', () => {
    const paths = materialFolderPaths({
      folders: [
        { id: 'a', name: '论文', parentId: null }, { id: 'b', name: '论文', parentId: null },
        { id: 'c', name: '经典/旧', parentId: 'a' }, { id: 'd', name: '概念与实体', parentId: null },
      ],
      placements: {},
    });
    expect(Object.fromEntries(paths)).toEqual({ a: '论文', b: '论文 2', c: '论文/经典 旧', d: '概念与实体 2' });
  });

  it('CLAUDE.md：老版原样换新版；改过的开头插说明且只插一次', () => {
    expect(migratedClaudeMd(SEED_CLAUDE_LEGACY, 'zh')).toBe(SEED_CLAUDE);
    expect(migratedClaudeMd(SEED_CLAUDE, 'zh')).toBeNull();
    const edited = `${SEED_CLAUDE_LEGACY}\n我的补充\n`;
    const next = migratedClaudeMd(edited, 'zh')!;
    expect(next.startsWith('## 目录约定已更新')).toBe(true);
    expect(next.endsWith(edited)).toBe(true);
    expect(migratedClaudeMd(next, 'en')).toBeNull();
  });

  it('有老目录才算老布局', () => {
    expect(hasLegacyLayout([{ relPath: 'questions', isDir: true }])).toBe(true);
    expect(hasLegacyLayout([{ relPath: 'A/主题.md', isDir: false }, { relPath: '待整理', isDir: true }])).toBe(false);
  });
});

describe('migrateWikiLayout', () => {
  it('整份迁移：主题成文件夹、页面按主题落位、原文按资料文件夹落位、摘录挨着原文、收尾清理', async () => {
    const disk = legacyWiki();
    const books = legacyBooks();
    const mem = makePorts(disk, books);
    const result = await migrateWikiLayout(mem.ports, { index: await indexOf(disk), uiLanguage: 'zh' });

    // 备份在前、快照提交在前，完成提交在后
    expect(mem.log[0]).toBe('backup');
    expect(mem.log[1]).toContain('迁移前快照');
    expect(mem.log[mem.log.length - 1]).toContain('整理成主题文件夹');
    expect(mem.isDone()).toBe(true);

    // 主题
    expect(disk.files.has('AI 记忆/主题.md')).toBe(true);
    expect(disk.files.has('写作/主题.md')).toBe(true);
    expect(disk.keeps.has('AI 记忆/概念与实体')).toBe(true);
    expect(disk.dirs.has('AI 记忆/论文/经典')).toBe(true);
    // 信封里的 materials 清掉了
    expect(parseNativeTopic(disk.files.get('AI 记忆/主题.md')!)!.materials).toBeUndefined();

    // 总结 / 概念 / 实体
    const summary = disk.files.get('AI 记忆/记忆综述.md')!;
    expect(parsePage(summary).meta.topic).toBeNull();
    expect(summary).not.toContain('topic:');
    expect(disk.files.has('写作/主题 2.md')).toBe(true);
    expect(disk.files.has('待整理/无主题.md')).toBe(true);
    expect(parsePage(disk.files.get('AI 记忆/概念与实体/情景记忆.md')!).meta.type).toBe('concept');
    expect(parsePage(disk.files.get('写作/概念与实体/OpenAI.md')!).meta.type).toBe('entity');
    expect(parsePage(disk.files.get('待整理/概念与实体/孤儿概念.md')!).meta.type).toBe('concept');

    // 原文：资料文件夹、主题根、同名加序号、未归类、缺失
    expect(books.find(b => b.id === 'b1')!.relPath).toBe('AI 记忆/论文/经典/MemGPT.pdf');
    expect(books.find(b => b.id === 'b2')!.relPath).toBe('AI 记忆/MemGPT.pdf');
    expect(books.find(b => b.id === 'b4')!.relPath).toBe('写作/写作课.pdf');
    expect(books.find(b => b.id === 'b5')!.relPath).toBe('待整理/没归类.pdf');
    expect(books.find(b => b.id === 'b3')!.relPath).toBeNull();
    expect(result.missingBooks).toEqual(['b3']);

    // 摘录：挨着原文改名；原文缺失的退回主题根
    const excerpt = disk.files.get('AI 记忆/论文/经典/MemGPT 摘录.md')!;
    expect(parsePage(excerpt).meta.type).toBe('excerpt');
    expect(parsePage(excerpt).meta.bookId).toBe('b1');
    expect(disk.files.has('AI 记忆/丢了的书 摘录.md')).toBe(true);

    // 老目录清空删掉，CLAUDE.md 换新版
    for (const dir of ['questions', 'concepts', 'entities', 'excerpts', 'sources', '输出']) {
      expect([...disk.allDirs()].some(d => d === dir)).toBe(false);
    }
    expect(disk.files.get('CLAUDE.md')).toBe(SEED_CLAUDE);

    // 状态改键与路径引用改写拿到的是全部挪动
    const all = mem.rekeyed.flat();
    expect(all).toContainEqual({ from: 'questions/AI 记忆.md', to: 'AI 记忆/主题.md' });
    expect(all).toContainEqual({ from: 'excerpts/MemGPT.md', to: 'AI 记忆/论文/经典/MemGPT 摘录.md' });
    expect(mem.pathRewrites.flat()).toEqual(result.moves);
    expect(mem.journal()).toEqual([]);

    // 新布局索引：页面类型与归属都对
    const after = await indexOf(disk);
    expect(after.byRel.get('AI 记忆/主题.md')?.type).toBe('question');
    expect(after.byRel.get('AI 记忆/记忆综述.md')).toMatchObject({ type: 'output', topic: 'AI 记忆' });
    expect(after.byRel.get('AI 记忆/概念与实体/情景记忆.md')).toMatchObject({ type: 'concept', topic: 'AI 记忆' });
    expect(after.byRel.get('AI 记忆/论文/经典/MemGPT 摘录.md')?.type).toBe('excerpt');
    expect(after.byRel.get('待整理/概念与实体/孤儿概念.md')).toMatchObject({ type: 'concept', topic: null });
  });

  it('二次运行幂等：什么都不再挪', async () => {
    const disk = legacyWiki();
    const books = legacyBooks();
    await migrateWikiLayout(makePorts(disk, books).ports, { index: await indexOf(disk), uiLanguage: 'zh' });
    const snapshot = new Map(disk.files);
    const again = makePorts(disk, books);
    const result = await migrateWikiLayout(again.ports, { index: await indexOf(disk), uiLanguage: 'zh' });
    expect(result.moves).toEqual([]);
    expect(disk.files).toEqual(snapshot);
  });

  it('照片集：落成相册文件夹后把照片搬进去；已落盘的重跑时也补搬（幂等交给主进程）', async () => {
    const disk = makeDisk({});
    const books: MigratableBook[] = [
      { id: 'p1', title: '旅行', format: 'photos', filePath: 'photos://p1', createdAt: 0 },
      { id: 'p2', title: '旧', format: 'photos', filePath: 'photos://p2', createdAt: 0, relPath: '待整理/旧' },
      { id: 'b1', title: '书', format: 'pdf', filePath: '/a.pdf', createdAt: 0 },
    ];
    const mem = makePorts(disk, books);
    const moved: string[] = [];
    mem.ports.movePhotos = async albumId => { moved.push(albumId); };
    await migrateWikiLayout(mem.ports, { index: await indexOf(disk), uiLanguage: 'zh' });
    expect(moved.sort()).toEqual(['p1', 'p2']);
  });

  it('主题文件夹名撞上保留名或已有的普通文件夹：换「 2」', async () => {
    const disk = makeDisk({
      'questions/assets.md': topicDoc('---\nstatus: 未解答\n---\n\n'),
      'questions/资料.md': topicDoc('---\nstatus: 未解答\n---\n\n'),
      '资料/图.md': '用户自己的文件夹',
    });
    const mem = makePorts(disk, []);
    const result = await migrateWikiLayout(mem.ports, { index: await indexOf(disk), uiLanguage: 'zh' });
    expect(disk.files.has('assets 2/主题.md')).toBe(true);
    expect(disk.files.has('资料 2/主题.md')).toBe(true);
    expect(result.warnings.some(w => w.includes('assets 2'))).toBe(true);
  });

  it('中途失败：停下、不写完成标记；再跑一遍补完，上一轮的挪动也一并改状态', async () => {
    const disk = legacyWiki();
    const books = legacyBooks();
    const first = makePorts(disk, books, { failMove: new Set(['concepts/情景记忆.md']) });
    await expect(migrateWikiLayout(first.ports, { index: await indexOf(disk), uiLanguage: 'zh' })).rejects.toThrow('move failed');
    expect(first.isDone()).toBe(false);
    expect(first.journal()).toContainEqual({ from: 'questions/AI 记忆.md', to: 'AI 记忆/主题.md' });

    const second = makePorts(disk, books);
    second.ports.saveJournal(first.journal());
    await migrateWikiLayout(second.ports, { index: await indexOf(disk), uiLanguage: 'zh' });
    expect(second.isDone()).toBe(true);
    expect(disk.files.has('AI 记忆/概念与实体/情景记忆.md')).toBe(true);
    expect(disk.files.has('concepts/情景记忆.md')).toBe(false);
    expect(second.rekeyed.flat()).toContainEqual({ from: 'questions/AI 记忆.md', to: 'AI 记忆/主题.md' });
    expect(books.find(b => b.id === 'b1')!.relPath).toBe('AI 记忆/论文/经典/MemGPT.pdf');
    // 上一轮挪过去的总结页头也改好了
    expect(disk.files.get('AI 记忆/记忆综述.md')).not.toContain('topic:');
  });
});
