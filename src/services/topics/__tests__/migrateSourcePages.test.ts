/**
 * migrateSourcePages.test.ts — 内容总结迁成总结：挂哪个主题、落盘内容、引用改写、按 rel 存的状态改键、幂等与中途失败重跑。
 *
 * 盘面是内存 Map；wiki_page_state 接真 sqlite（node:sqlite 内存库 + 生产迁移），搬行的 SQL 一并验到。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import { legacyRelations, parsePage } from '@/services/wiki/frontmatter';
import { hashContent, markUserEdit, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { readRecent, recordRecent } from '@/services/recent/recentStore';
import { topicTabsStorageKey } from '@/components/wiki/pageTabsStorage';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { migrateSourcePages, migratedContent } from '../migrateSourcePages';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrite: new Set<string>(),
  failDelete: new Set<string>(),
}));

vi.mock('@/services/wiki/wikiService', () => ({
  readFile: vi.fn(async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  }),
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if (fs.failWrite.has(rel)) throw new Error(`写盘失败：${rel}`);
    fs.files.set(rel, content);
  }),
  createFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if ([...fs.files.keys()].some(key => key.toLowerCase() === rel.toLowerCase())) throw new Error('文件已存在');
    fs.files.set(rel, content);
  }),
  deleteFile: vi.fn(async (_root: string, rel: string) => {
    if (fs.failDelete.has(rel)) throw new Error(`删除失败：${rel}`);
    fs.files.delete(rel);
  }),
  ensureDir: vi.fn(async () => {}),
}));

vi.mock('@/stores/todoStore', () => ({
  useTodoStore: {
    getState: () => ({
      rewriteText: async (_root: string, rewrite: (text: string) => string) => {
        const text = fs.files.get('待办.md');
        if (text !== undefined) fs.files.set('待办.md', rewrite(text));
      },
    }),
  },
}));

const ROOT = '/wiki';

function makePorts() {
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
  return { ports, exec };
}

let ports: PageAttributionPorts;
let exec: ReturnType<typeof makePorts>['exec'];

const tree = () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 }));
const index = () => buildWikiIndex({ listTree: async () => tree(), readFile: async rel => fs.files.get(rel)! });
const sourcesOnDisk = () => [...fs.files.keys()].filter(rel => rel.startsWith('sources/')).sort();

/** 照 app 的口径跑一轮：索引现建，待迁的取文件树里的 sources/*.md */
async function run(hooks: Parameters<typeof migrateSourcePages>[2] = {}) {
  return migrateSourcePages(ROOT, { index: await index(), tree: tree(), sourceRels: sourcesOnDisk() }, { statePorts: ports, ...hooks });
}

const topic = (bookIds: string[]) => `---\nstatus: 未解答\nbook_ids:\n${bookIds.map(id => `  - ${id}\n`).join('')}relations:\n  parent: []\n---\n\n`;

const summary = (bookId: string, body: string, relations = '  parent: []\n  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n') =>
  `---\ncreated_at: 2026-09-01\nbook_id: ${bookId}\nrelations:\n${relations}---\n\n${body}`;

beforeEach(async () => {
  fs.files.clear();
  fs.failWrite.clear();
  fs.failDelete.clear();
  vi.clearAllMocks();
  localStorage.clear();
  useTopicPinsStore.setState({ pins: {} });
  ({ ports, exec } = makePorts());
  await migrate(exec as unknown as Parameters<typeof migrate>[0]);
});

describe('主题即文件夹布局', () => {
  const folderIndex = (locations: Array<[string, string]>) => buildWikiIndex(
    { listTree: async () => tree(), readFile: async rel => fs.files.get(rel)! },
    { bookLocations: new Map(locations) },
  );

  it('落进书所在的主题文件夹根上，页头不写 topic；书在待整理 / 没落盘就进待整理；同名只和同主题比', async () => {
    fs.files.set('甲/主题.md', '---\nstatus: 未解答\n---\n\n');
    fs.files.set('乙/主题.md', '---\nstatus: 未解答\n---\n\n');
    // 别的主题里同名不算占用；同主题里同名要换「 2」
    fs.files.set('乙/深度工作.md', '---\ncreated_at: 2026-09-01\n---\n\n别处\n');
    fs.files.set('甲/另一篇.md', '---\ncreated_at: 2026-09-01\n---\n\n占着\n');
    fs.files.set('sources/深度工作.md', summary('b1', '要点\n'));
    fs.files.set('sources/另一篇.md', summary('b1', '第二篇\n'));
    fs.files.set('sources/孤儿.md', summary('b9', '没主题\n'));

    const result = await migrateSourcePages(ROOT, {
      index: await folderIndex([['b1', '甲/论文/书.pdf'], ['b9', '待整理/孤儿.pdf']]),
      tree: tree(), sourceRels: sourcesOnDisk(), folderLayout: true,
    }, { statePorts: ports });

    expect(result.failures).toEqual([]);
    expect(result.moves).toEqual([
      { from: 'sources/另一篇.md', to: '甲/另一篇 2.md' },
      { from: 'sources/孤儿.md', to: '待整理/孤儿.md' },
      { from: 'sources/深度工作.md', to: '甲/深度工作.md' },
    ]);
    const text = fs.files.get('甲/深度工作.md')!;
    // 页头不写 topic、book_id 去掉（老 relations 留给 migratePageRelations），正文开头加书链接
    expect(parsePage(text).meta).toMatchObject({ bookId: null });
    expect(parsePage(text).meta.topic).toBeFalsy();
    expect(parsePage(text).body.trim()).toBe('[[book:b1]]\n\n要点');
    expect(parsePage(fs.files.get('待整理/孤儿.md')!).meta.topic).toBeFalsy();
  });
});

describe('挂哪个主题与落盘内容', () => {
  it('书在多个主题里：只挂标题排第一的那个；标题不变、created_at 保留、book_id 去掉、正文开头加书链接', async () => {
    fs.files.set('questions/乙 主题.md', topic(['b1']));
    fs.files.set('questions/甲 主题.md', topic(['b1', 'b2']));
    fs.files.set('sources/深度工作.md', summary('b1', '## 要点\n\n专注是稀缺能力。\n'));

    const result = await run();

    expect(result).toEqual({ moves: [{ from: 'sources/深度工作.md', to: '输出/深度工作.md' }], failures: [] });
    expect(fs.files.has('sources/深度工作.md')).toBe(false);
    const text = fs.files.get('输出/深度工作.md')!;
    expect(text).toBe('---\ncreated_at: 2026-09-01\ntopic: 甲 主题\n---\n\n[[book:b1]]\n\n## 要点\n\n专注是稀缺能力。\n');
    const { meta } = parsePage(text);
    expect(meta.topic).toBe('甲 主题');
    expect(meta.bookId).toBeNull();
    // 迁完在索引里是一篇总结，挂在甲主题下，正文链着原书
    const page = (await index()).byRel.get('输出/深度工作.md')!;
    expect(page.type).toBe('output');
    expect(page.linkNames).toContain('book:b1');
  });

  it('书不在任何主题里：不挂主题，只靠书链接连着书', async () => {
    fs.files.set('questions/别的主题.md', topic(['b9']));
    fs.files.set('sources/散篇.md', summary('b1', '正文'));

    await run();

    const { meta, body } = parsePage(fs.files.get('输出/散篇.md')!);
    expect(meta.topic).toBeNull();
    expect(body.trim()).toBe('[[book:b1]]\n\n正文');
  });

  it('正文（含引用块）里已经引到这本书就不再加书链接', async () => {
    fs.files.set('sources/甲.md', summary('b1', '开头一段 [[book:b1?pos=para%3A3]]\n'));
    fs.files.set('sources/乙.md', summary('b2', ':::excerpt{src=book:b2 pos=para%3A1}\n原文一段\n:::\n'));

    await run();

    expect(parsePage(fs.files.get('输出/甲.md')!).body).toBe('\n开头一段 [[book:b1?pos=para%3A3]]\n');
    expect(parsePage(fs.files.get('输出/乙.md')!).body).toBe('\n:::excerpt{src=book:b2 pos=para%3A1}\n原文一段\n:::\n');
  });

  it('原 relations 的非空项保留；原 parent 里指向主题的去掉，选中的写成 topic，其余进正文「相关」一行', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    fs.files.set('questions/乙.md', topic([]));
    fs.files.set('concepts/心流.md', '---\nrelations:\n  parent: []\n---\n\n');
    const text = summary('b1', '正文', '  parent:\n    - 乙\n    - 心流\n  children: []\n  related:\n    - 心流\n  depends_on: []\n  conflicts_with: []\n');
    fs.files.set('sources/甲书.md', text);

    await run();

    const migrated = fs.files.get('输出/甲书.md')!;
    expect(parsePage(migrated).meta.topic).toBe('甲');
    expect(legacyRelations(migrated)?.related).toEqual(['心流']);
    expect(migrated.trimEnd().endsWith('相关：[[心流]]')).toBe(true);
  });

  it('migratedContent 是纯函数：没页头、没主题时原样（只在挂了主题时补出 topic）', () => {
    expect(migratedContent('只有正文', { bookId: null, parents: [] })).toBe('只有正文');
    expect(migratedContent('只有正文', { bookId: null, parents: ['甲'] })).toBe('---\ntopic: 甲\n---\n\n只有正文');
  });
});

describe('引用不断', () => {
  it('引用块出处、带目录的 [[…]]、markdown 链接、页头 relations 都改到新路径；只写标题的不动；待办也改', async () => {
    fs.files.set('sources/X.md', summary('b1', '要点 ^abc123\n'));
    fs.files.set('concepts/概念.md', [
      '---',
      'relations:',
      '  related:',
      '    - sources/X',
      '---',
      '',
      ':::excerpt{src=sources/X.md block=abc123}',
      '要点',
      ':::',
      '',
      '见 [[sources/X]]、[[sources/X.md#^abc123|这段]]、[[X]]、[摘要](../sources/X.md)',
      '',
      '```',
      ':::excerpt{src=sources/X.md block=abc123}',
      '```',
      '',
    ].join('\n'));
    fs.files.set('待办.md', '- [ ] 读完 [[sources/X]]\n');

    await run();

    expect(fs.files.get('concepts/概念.md')).toBe([
      '---',
      'relations:',
      '  related:',
      '    - 输出/X',
      '---',
      '',
      ':::excerpt{src=输出/X.md block=abc123}',
      '要点',
      ':::',
      '',
      '见 [[输出/X]]、[[输出/X.md#^abc123|这段]]、[[X]]、[摘要](../输出/X.md)',
      '',
      '```',
      ':::excerpt{src=sources/X.md block=abc123}',
      '```',
      '',
    ].join('\n'));
    expect(fs.files.get('待办.md')).toBe('- [ ] 读完 [[输出/X]]\n');
    // 迁完全库没有悬空链接
    const idx = await index();
    expect(idx.byRel.get('concepts/概念.md')!.danglingLinks).toEqual([]);
    expect(idx.backlinks.get('输出/X.md')).toEqual(['concepts/概念.md']);
  });

  it('打开中的页面：改写前作废保存、改写后恢复并告知改过；没改的页也恢复', async () => {
    fs.files.set('sources/X.md', summary('b1', '正文'));
    fs.files.set('concepts/甲.md', '[[sources/X]]');
    fs.files.set('concepts/乙.md', '[[X]]');
    const calls: string[] = [];

    await run({
      holdWrites: async rel => { calls.push(`hold ${rel}`); },
      releaseWrites: (rel, rewritten) => { calls.push(`release ${rel} ${rewritten}`); },
    });

    expect(calls).toEqual([
      'hold concepts/乙.md', 'release concepts/乙.md false',
      'hold concepts/甲.md', 'release concepts/甲.md true',
      'hold sources/X.md',
    ]);
  });

  it('路径被占：落到「X 2」，全库按旧标题指向它的链接一并改名', async () => {
    fs.files.set('输出/X.md', '---\nrelations:\n  parent: []\n---\n\n别人的总结');
    fs.files.set('sources/X.md', summary('b1', '自己链自己 [[X]]'));
    // 老的概念页现在也是总结，同名时会就近解析到「输出/X」；换一页摘录来引，它解析到的是内容总结
    fs.files.set('excerpts/摘录.md', '见 [[X]] 与 [[X|别名]]');

    const result = await run();

    expect(result.moves).toEqual([{ from: 'sources/X.md', to: '输出/X 2.md' }]);
    expect(fs.files.get('输出/X.md')).toBe('---\nrelations:\n  parent: []\n---\n\n别人的总结');
    expect(parsePage(fs.files.get('输出/X 2.md')!).body).toBe('\n[[book:b1]]\n\n自己链自己 [[X 2]]');
    expect(fs.files.get('excerpts/摘录.md')).toBe('见 [[X 2]] 与 [[X 2|别名]]');
  });

  it('标题被别的页面用了（不分大小写）也加序号', async () => {
    fs.files.set('concepts/x.md', '');
    fs.files.set('sources/X.md', summary('b1', '正文'));

    const result = await run();

    expect(result.moves[0].to).toBe('输出/X 2.md');
  });

  it('同一轮里互相链接的两篇：后迁那篇的反链落到先迁那篇的新路径上', async () => {
    fs.files.set('sources/A.md', summary('b1', '见 [[sources/B]]'));
    fs.files.set('sources/B.md', summary('b2', '见 [[sources/A]]'));

    const result = await run();

    expect(result.failures).toEqual([]);
    expect(parsePage(fs.files.get('输出/A.md')!).body).toBe('\n[[book:b1]]\n\n见 [[输出/B]]');
    expect(parsePage(fs.files.get('输出/B.md')!).body).toBe('\n[[book:b2]]\n\n见 [[输出/A]]');
  });
});

describe('按 rel 存的状态改键', () => {
  const rows = () => exec.select<Array<{ rel: string; last_seen_hash: string; edited_by_user: number; edited_by_ai: number; review_snapshot: string | null }>>(
    'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot FROM wiki_page_state ORDER BY rel',
  );

  it('wiki_page_state 整行搬到新 rel、指纹推到新内容；被改写的页标位不动、指纹与审查快照跟上', async () => {
    const source = summary('b1', '正文');
    const concept = '[[sources/X]] 一句';
    fs.files.set('sources/X.md', source);
    fs.files.set('concepts/甲.md', concept);
    await markUserEdit(ROOT, 'sources/X.md', source, ports);
    await exec.execute(
      `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
       VALUES (?, ?, ?, 0, 1, ?, 1, 1)`,
      [ROOT, 'concepts/甲.md', await hashContent(concept), concept],
    );

    await run();

    const migrated = fs.files.get('输出/X.md')!;
    expect(await rows()).toEqual([
      { rel: 'concepts/甲.md', last_seen_hash: await hashContent('[[输出/X]] 一句'), edited_by_user: 0, edited_by_ai: 1, review_snapshot: '[[输出/X]] 一句' },
      // 用户保存时快照随之落下（markUserEdit），搬家跟着推到迁移后的全文，加的出处行不成待审查
      { rel: '输出/X.md', last_seen_hash: await hashContent(migrated), edited_by_user: 1, edited_by_ai: 0, review_snapshot: migrated },
    ]);
  });

  it('上次对账之后外部又改过的：指纹与审查快照原样带走，下一轮对账照旧认出那次外部改动', async () => {
    fs.files.set('sources/X.md', summary('b1', 'AI 新写的'));
    await markUserEdit(ROOT, 'sources/X.md', summary('b1', '用户那一版'), ports);

    await run();

    expect(await rows()).toEqual([
      { rel: '输出/X.md', last_seen_hash: await hashContent(summary('b1', '用户那一版')), edited_by_user: 1, edited_by_ai: 0, review_snapshot: summary('b1', '用户那一版') },
    ]);
  });

  it('标签布局（含以旧页为宿主的那一套）、「最近」、固定列表都换到新 rel', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    fs.files.set('sources/X.md', summary('b1', '正文'));
    const tab = (rel: string, extra: object = {}) => ({ rel, history: [rel], cursor: 0, readOnly: false, pinned: false, ...extra });
    localStorage.setItem(topicTabsStorageKey('questions/甲.md'), JSON.stringify({
      panes: [{ tabs: [tab('questions/甲.md', { main: true }), tab('sources/X.md'), { ...tab('concepts/乙.md'), history: ['sources/X.md', 'concepts/乙.md'], cursor: 1 }], active: 1 }],
      focusedPane: 0,
    }));
    localStorage.setItem(topicTabsStorageKey('sources/X.md'), JSON.stringify({ panes: [{ tabs: [tab('sources/X.md', { main: true })], active: 0 }], focusedPane: 0 }));
    recordRecent(ROOT, { kind: 'wiki', key: 'questions/甲.md' });
    recordRecent(ROOT, { kind: 'wiki', key: 'sources/X.md' });
    useTopicPinsStore.setState({ pins: { [ROOT]: ['sources/X.md'] } });

    await run();

    const saved = JSON.parse(localStorage.getItem(topicTabsStorageKey('questions/甲.md'))!);
    expect(saved.panes[0].tabs.map((t: { rel: string }) => t.rel)).toEqual(['questions/甲.md', '输出/X.md', 'concepts/乙.md']);
    expect(saved.panes[0].tabs[2].history).toEqual(['输出/X.md', 'concepts/乙.md']);
    expect(localStorage.getItem(topicTabsStorageKey('sources/X.md'))).toBeNull();
    expect(JSON.parse(localStorage.getItem(topicTabsStorageKey('输出/X.md'))!).panes[0].tabs[0].rel).toBe('输出/X.md');
    expect(readRecent(ROOT)).toEqual([{ kind: 'outputDoc', key: '输出/X.md' }, { kind: 'wiki', key: 'questions/甲.md' }]);
    expect(useTopicPinsStore.getState().pins[ROOT]).toEqual(['输出/X.md']);
  });

  it('没固定过的根不落空列表（免得挡掉首次种子）', async () => {
    fs.files.set('sources/X.md', summary('b1', '正文'));
    await run();
    expect(ROOT in useTopicPinsStore.getState().pins).toBe(false);
  });
});

describe('幂等与中途失败', () => {
  it('跑两遍结果一样：第二遍没有可迁的，什么都不动', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    fs.files.set('sources/X.md', summary('b1', '正文'));
    fs.files.set('concepts/甲.md', '[[sources/X]]');
    await run();
    const after = new Map(fs.files);
    const rowsAfter = await rows();

    const second = await run();

    expect(second).toEqual({ moves: [], failures: [] });
    expect(fs.files).toEqual(after);
    expect(await rows()).toEqual(rowsAfter);
  });

  it('新文件写好、旧文件没删掉就失败了：旧文件留着；重跑认出新文件，不出「X 2」，接着删旧', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    fs.files.set('sources/X.md', summary('b1', '正文'));
    fs.files.set('concepts/甲.md', '[[sources/X]]');
    fs.failDelete.add('sources/X.md');

    const first = await run();

    expect(first.moves).toEqual([]);
    expect(first.failures.map(f => f.rel)).toEqual(['sources/X.md']);
    expect(fs.files.has('sources/X.md')).toBe(true);
    const built = fs.files.get('输出/X.md')!;

    fs.failDelete.clear();
    const second = await run();

    expect(second).toEqual({ moves: [{ from: 'sources/X.md', to: '输出/X.md' }], failures: [] });
    expect([...fs.files.keys()].filter(rel => rel.startsWith('输出/'))).toEqual(['输出/X.md']);
    expect(fs.files.get('输出/X.md')).toBe(built);
    expect(fs.files.has('sources/X.md')).toBe(false);
    expect(fs.files.get('concepts/甲.md')).toBe('[[输出/X]]');
  });

  it('新文件建好、改链接时失败：旧文件留着；重跑（期间用户改了新文件的页头）照样认出来，把链接改完', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    fs.files.set('sources/X.md', summary('b1', '正文'));
    fs.files.set('concepts/甲.md', '[[sources/X]]');
    fs.failWrite.add('concepts/甲.md');

    const first = await run();

    expect(first.failures.map(f => f.rel)).toEqual(['sources/X.md']);
    expect(fs.files.has('sources/X.md')).toBe(true);
    expect(fs.files.has('输出/X.md')).toBe(true);
    fs.files.set('输出/X.md', fs.files.get('输出/X.md')!.replace('topic: 甲\n', 'topic: 乙\n'));

    fs.failWrite.clear();
    const second = await run();

    expect(second.moves).toEqual([{ from: 'sources/X.md', to: '输出/X.md' }]);
    expect([...fs.files.keys()].filter(rel => rel.startsWith('输出/'))).toEqual(['输出/X.md']);
    expect(parsePage(fs.files.get('输出/X.md')!).meta.topic).toBe('乙');
    expect(fs.files.get('concepts/甲.md')).toBe('[[输出/X]]');
  });

  it('一篇失败不影响其余几篇', async () => {
    fs.files.set('sources/A.md', summary('b1', '甲'));
    fs.files.set('sources/B.md', summary('b2', '乙'));
    fs.failDelete.add('sources/A.md');

    const result = await run();

    expect(result.moves).toEqual([{ from: 'sources/B.md', to: '输出/B.md' }]);
    expect(result.failures.map(f => f.rel)).toEqual(['sources/A.md']);
  });

  it('迁完之后又冒出来的内容总结（外部 AI 新写的）下一轮照样迁', async () => {
    fs.files.set('questions/甲.md', topic(['b1', 'b2']));
    fs.files.set('sources/X.md', summary('b1', '第一篇'));
    await run();

    fs.files.set('sources/Y.md', summary('b2', '后来的'));
    const result = await run();

    expect(result.moves).toEqual([{ from: 'sources/Y.md', to: '输出/Y.md' }]);
    expect(parsePage(fs.files.get('输出/Y.md')!).meta.topic).toBe('甲');
    expect(sourcesOnDisk()).toEqual([]);
  });

  function rows() {
    return exec.select<Array<Record<string, unknown>>>('SELECT rel, last_seen_hash, edited_by_user, edited_by_ai FROM wiki_page_state ORDER BY rel');
  }
});
