/**
 * migrateKnowledgeTopics.test.ts — 概念 / 实体改成属于主题：book_ids 改成正文书引用行（a）、parent 只留一个主题（b）、
 * 老页按旧口径推主题（c，平分 / 推不出、只推一次）、幂等、审查快照跟着改写不冒出新增、单页失败跳过。
 *
 * 盘面是内存 Map；wiki_page_state 接真 sqlite（node:sqlite 内存库 + 生产迁移）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import { parsePage } from '@/services/wiki/frontmatter';
import { hashContent, markUserEdit, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import {
  knowledgeTopicsInferred, migrateKnowledgeTopics, migratedKnowledgeContent, pendingKnowledgeRels,
} from '../migrateKnowledgeTopics';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrite: new Set<string>(),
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
  createFile: vi.fn(),
  deleteFile: vi.fn(),
  ensureDir: vi.fn(),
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

async function run(hooks: Parameters<typeof migrateKnowledgeTopics>[2] = {}, skip?: Set<string>) {
  return migrateKnowledgeTopics(ROOT, { index: await index(), skip }, { statePorts: ports, ...hooks });
}

const topic = (bookIds: string[] = [], body = '') =>
  `---\nstatus: 未解答\nbook_ids: [${bookIds.join(', ')}]\nrelations:\n  parent: []\n---\n\n${body}`;
const output = (topicTitle: string, body: string) =>
  `---\nrelations:\n  parent:\n    - ${topicTitle}\n---\n\n${body}`;
const RELS = '  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n';
const knowledge = ({ bookIds, parent = [] }: { bookIds?: string[]; parent?: string[] }, body = '正文\n') =>
  `---\ncreated_at: 2026-09-01\n${bookIds ? `book_ids:\n${bookIds.map(id => `  - ${id}\n`).join('')}` : ''}relations:\n${
    parent.length ? `  parent:\n${parent.map(name => `    - ${name}\n`).join('')}` : '  parent: []\n'}${RELS}---\n\n${body}`;

const parentOf = (rel: string) => {
  const { topic } = parsePage(fs.files.get(rel)!).meta;
  return topic ? [topic] : [];
};

beforeEach(async () => {
  fs.files.clear();
  fs.failWrite.clear();
  vi.clearAllMocks();
  localStorage.clear();
  ({ ports, exec } = makePorts());
  await migrate(exec as unknown as Parameters<typeof migrate>[0]);
});

describe('a · book_ids 改成正文书引用行', () => {
  it('正文还没引到的书写成开头一行（同一行、空格隔开），删掉 book_ids；页头其余字段与正文逐字节保留', async () => {
    fs.files.set('questions/甲.md', topic());
    fs.files.set('concepts/久期.md', knowledge({ bookIds: ['b1', 'b2', 'b3'], parent: ['甲'] }, '\n\n见 [[book:b2]]\n\n:::excerpt{src=book:b3 block=k1}\n一段\n:::\n'));

    const result = await run();

    expect(result).toMatchObject({ changed: ['concepts/久期.md'], topicsChanged: [], failures: [] });
    expect(fs.files.get('concepts/久期.md')).toBe(
      `---\ncreated_at: 2026-09-01\nrelations:\n  parent:\n    - 甲\n${RELS}---\n\n[[book:b1]]\n\n见 [[book:b2]]\n\n:::excerpt{src=book:b3 block=k1}\n一段\n:::\n`,
    );
    const page = (await index()).byRel.get('concepts/久期.md')!;
    expect(page.bookIds).toEqual([]);
    expect(page.linkNames).toEqual(expect.arrayContaining(['book:b1', 'book:b2', 'book:b3']));
  });

  it('书都已引到：只删 book_ids 行；不受「推过主题」标记限制，每次都扫', async () => {
    fs.files.set('questions/甲.md', topic());
    fs.files.set('entities/美联储.md', knowledge({ parent: ['甲'] }));
    await run();
    expect(knowledgeTopicsInferred(ROOT)).toBe(true);

    // 标记之后 MCP 又按旧口径写了 book_ids
    fs.files.set('entities/美联储.md', knowledge({ bookIds: ['b1'], parent: ['甲'] }, '[[book:b1]] 央行\n'));
    expect(pendingKnowledgeRels(ROOT, await index())).toEqual(['entities/美联储.md']);
    await run();
    expect(fs.files.get('entities/美联储.md')).toBe(knowledge({ parent: ['甲'] }, '[[book:b1]] 央行\n'));
  });
});

describe('b · parent 已有主题', () => {
  it('只留第一个主题写成 topic，指向非主题的值进正文「相关」一行', async () => {
    fs.files.set('questions/甲.md', topic());
    fs.files.set('questions/乙.md', topic());
    fs.files.set('concepts/利率.md', knowledge({}));
    fs.files.set('concepts/久期.md', knowledge({ parent: ['利率', '乙', '甲'] }));

    const result = await run();

    expect(parentOf('concepts/久期.md')).toEqual(['乙']);
    expect(fs.files.get('concepts/久期.md')!.trimEnd().endsWith('相关：[[利率]]')).toBe(true);
    expect(result.topicsChanged).toEqual(['concepts/久期.md']);
  });

  it('已经恰好一个主题在最前：不动盘', async () => {
    fs.files.set('questions/甲.md', topic());
    const text = knowledge({ parent: ['甲'] });
    fs.files.set('concepts/久期.md', text);
    expect((await run()).changed).toEqual([]);
    expect(fs.files.get('concepts/久期.md')).toBe(text);
  });
});

describe('c · 老页推主题', () => {
  it('打分：主题正文链它 +1、属于主题的每篇总结链它 +1、旧 book_ids 里属于主题的书各 +1，取最高分', async () => {
    fs.files.set('questions/甲.md', topic([], '[[久期]]'));
    fs.files.set('questions/乙.md', topic(['b2', 'b3']));
    fs.files.set('输出/乙总结.md', output('乙', '[[久期]]'));
    fs.files.set('concepts/久期.md', knowledge({ bookIds: ['b2', 'b9'] }));

    const result = await run();

    // 甲 1 分；乙 = 总结 1 + 书 b2 1 = 2 分
    expect(parentOf('concepts/久期.md')).toEqual(['乙']);
    expect(result.topicsChanged).toEqual(['concepts/久期.md']);
    const { body, meta } = parsePage(fs.files.get('concepts/久期.md')!);
    expect(meta.bookIds).toEqual([]);
    expect(body.trim()).toBe('[[book:b2]] [[book:b9]]\n\n正文');
  });

  it('平分按主题标题 zh 排序取第一；parent 里原有的非主题值进正文「相关」一行', async () => {
    fs.files.set('questions/B 主题.md', topic([], '[[实体甲]]'));
    fs.files.set('questions/A 主题.md', topic([], '[[实体甲]]'));
    fs.files.set('concepts/上位.md', knowledge({}));
    fs.files.set('entities/实体甲.md', knowledge({ parent: ['上位'] }));

    await run();

    expect(parentOf('entities/实体甲.md')).toEqual(['A 主题']);
    expect(fs.files.get('entities/实体甲.md')!.trimEnd().endsWith('相关：[[上位]]')).toBe(true);
  });

  it('都是 0 分：留 parent: []，不写盘；没被总结 / 主题引用、只被没主题的总结引用也算 0', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    fs.files.set('输出/散稿.md', '---\nrelations:\n  parent: []\n---\n\n[[孤儿]]');
    const text = knowledge({});
    fs.files.set('concepts/孤儿.md', text);

    expect((await run()).changed).toEqual([]);
    expect(fs.files.get('concepts/孤儿.md')).toBe(text);
    expect(knowledgeTopicsInferred(ROOT)).toBe(true);
  });

  it('只推一次：标记之后新冒出的没主题页不再推；再跑一遍什么都不变（幂等）', async () => {
    fs.files.set('questions/甲.md', topic([], '[[久期]] [[新概念]]'));
    fs.files.set('concepts/久期.md', knowledge({ bookIds: ['b1'] }));
    await run();
    const once = new Map(fs.files);
    expect(parentOf('concepts/久期.md')).toEqual(['甲']);

    expect(await run()).toMatchObject({ changed: [], failures: [] });
    expect(fs.files).toEqual(once);

    fs.files.set('concepts/新概念.md', knowledge({}));
    expect(pendingKnowledgeRels(ROOT, await index())).toEqual([]);
    await run();
    expect(parentOf('concepts/新概念.md')).toEqual([]);
  });

  it('标记按 wiki 根分开记', async () => {
    fs.files.set('questions/甲.md', topic([], '[[久期]]'));
    fs.files.set('concepts/久期.md', knowledge({}));
    await run();
    expect(knowledgeTopicsInferred(ROOT)).toBe(true);
    expect(knowledgeTopicsInferred('/别的根')).toBe(false);
  });
});

describe('失败与跳过', () => {
  it('单页失败只记下、其余照迁，这一轮不记「推过主题」；下次再迁', async () => {
    fs.files.set('questions/甲.md', topic([], '[[坏页]] [[好页]]'));
    fs.files.set('concepts/坏页.md', knowledge({}));
    fs.files.set('concepts/好页.md', knowledge({}));
    fs.failWrite.add('concepts/坏页.md');

    const result = await run();

    expect(result.failures.map(f => f.rel)).toEqual(['concepts/坏页.md']);
    expect(result.changed).toEqual(['concepts/好页.md']);
    expect(knowledgeTopicsInferred(ROOT)).toBe(false);

    fs.failWrite.clear();
    await run();
    expect(parentOf('concepts/坏页.md')).toEqual(['甲']);
    expect(knowledgeTopicsInferred(ROOT)).toBe(true);
  });

  it('调用方要跳过的页不动，也不记标记', async () => {
    fs.files.set('questions/甲.md', topic([], '[[久期]]'));
    fs.files.set('concepts/久期.md', knowledge({}));
    await run({}, new Set(['concepts/久期.md']));
    expect(parentOf('concepts/久期.md')).toEqual([]);
    expect(knowledgeTopicsInferred(ROOT)).toBe(false);
  });

  it('动一页前 hold、动完 release（rewritten 只在真改写时为真）', async () => {
    fs.files.set('questions/甲.md', topic([], '[[久期]]'));
    fs.files.set('concepts/久期.md', knowledge({}));
    fs.files.set('concepts/不动.md', knowledge({}));
    const calls: string[] = [];
    await run({
      holdWrites: async rel => { calls.push(`hold:${rel}`); },
      releaseWrites: (rel, rewritten) => { calls.push(`release:${rel}:${rewritten}`); },
    });
    expect(calls).toEqual([
      'hold:concepts/不动.md', 'release:concepts/不动.md:false',
      'hold:concepts/久期.md', 'release:concepts/久期.md:true',
    ]);
  });
});

describe('改写不算用户编辑、不出待审查', () => {
  const rows = () => exec.select<Array<{ rel: string; last_seen_hash: string; edited_by_user: number; edited_by_ai: number; review_snapshot: string | null }>>(
    'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot FROM wiki_page_state ORDER BY rel',
  );

  it('标位不动，指纹推到改写后，审查快照用同一改写过一遍（加的书引用行不成新增）', async () => {
    fs.files.set('questions/甲.md', topic(['b1']));
    const before = knowledge({ bookIds: ['b1'] }, '用户写的\n');
    fs.files.set('concepts/久期.md', before);
    await markUserEdit(ROOT, 'concepts/久期.md', before, ports);

    await run();

    const after = fs.files.get('concepts/久期.md')!;
    expect(parsePage(after).body.trim()).toBe('[[book:b1]]\n\n用户写的');
    expect(parentOf('concepts/久期.md')).toEqual(['甲']);
    expect(await rows()).toEqual([
      { rel: 'concepts/久期.md', last_seen_hash: await hashContent(after), edited_by_user: 1, edited_by_ai: 0, review_snapshot: after },
    ]);
  });

  it('上次对账之后外部又改过的：指纹不推，快照照样按同一改写过一遍', async () => {
    fs.files.set('questions/甲.md', topic());
    const snapshot = knowledge({ bookIds: ['b1'] }, '用户那一版\n');
    await markUserEdit(ROOT, 'concepts/久期.md', snapshot, ports);
    fs.files.set('concepts/久期.md', knowledge({ bookIds: ['b1'] }, 'AI 新写的\n'));

    await run();

    expect(await rows()).toEqual([{
      rel: 'concepts/久期.md', last_seen_hash: await hashContent(snapshot), edited_by_user: 1, edited_by_ai: 0,
      review_snapshot: migratedKnowledgeContent(snapshot, { bookIds: ['b1'], parents: null }),
    }]);
  });
});
