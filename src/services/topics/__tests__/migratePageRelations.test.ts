// @vitest-environment node
/**
 * migratePageRelations.test.ts — 页头去掉「页面关系」（需求四）的存量迁移：
 * parent 换成 topic、空 relations 整块删掉、非空关系搬进正文末尾「相关」一行、原生主题页、
 * 只动页头与末尾一行、重复跑不改动、写盘不逐页提交、审查快照跟着改写、单页失败跳过。
 *
 * 盘面是内存 Map；wiki_page_state 接真 sqlite（node:sqlite 内存库 + 生产迁移）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import { parsePage } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { hashContent, markUserEdit, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { writeFile } from '@/services/wiki/wikiService';
import { migratePageRelations, migratedRelationsContent, pendingRelationRels } from '../migratePageRelations';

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

async function run(skip?: Set<string>) {
  return migratePageRelations(ROOT, { index: await index(), skip }, { statePorts: ports });
}

const EMPTY = 'relations:\n  parent: []\n  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n';
const isTopic = (name: string) => ['甲', '乙'].includes(name);

beforeEach(async () => {
  fs.files.clear();
  fs.failWrite.clear();
  vi.clearAllMocks();
  ({ ports, exec } = makePorts());
  await migrate(exec as unknown as Parameters<typeof migrate>[0]);
});

describe('migratedRelationsContent（纯函数）', () => {
  it('总结：parent 换成 topic，空 relations 整块删掉，正文逐字节不动', () => {
    const text = '---\ncreated_at: 2026-09-01\nrelations:\n  parent:\n    - 甲\n  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n---\n\n正文\n';
    expect(migratedRelationsContent(text, 'output', isTopic)).toBe('---\ncreated_at: 2026-09-01\ntopic: 甲\n---\n\n正文\n');
  });

  it('非空关系搬进正文末尾「相关」一行；parent 里不是主题的也一起搬，主题选第一个是主题的', () => {
    const text = '---\nrelations:\n  parent:\n    - 心流\n    - 乙\n  related: [久期, "[[折现率]]"]\n  conflicts_with:\n    - 久期\n---\n\n正文\n';
    expect(migratedRelationsContent(text, 'concept', isTopic))
      .toBe('---\ntopic: 乙\n---\n\n正文\n\n相关：[[心流]]、[[久期]]、[[折现率]]\n');
  });

  it('页头已经写了 topic 的以它为准', () => {
    const text = `---\ntopic: 乙\n${EMPTY.replace('parent: []', 'parent: [甲]')}---\n\n正文\n`;
    expect(migratedRelationsContent(text, 'output', isTopic)).toBe('---\ntopic: 乙\n---\n\n正文\n\n相关：[[甲]]\n');
  });

  it('摘录 / 主题这类不属于主题的页：只删 relations，有值的全进「相关」', () => {
    expect(migratedRelationsContent(`---\nbook_id: b1\n${EMPTY}---\n\n`, 'excerpt', isTopic)).toBe('---\nbook_id: b1\n---\n\n');
    expect(migratedRelationsContent('---\nrelations:\n  parent: [甲]\n---\n\n摘的一段\n', 'excerpt', isTopic))
      .toBe('---\n---\n\n摘的一段\n\n相关：[[甲]]\n');
  });

  it('原生主题文件：改 envelope 的 head；有关系时「相关」追加成 doc 末尾一段，空文档里替掉那个空段落', () => {
    const native = (head: string, content: unknown[]) => serializeNativeTopic({
      format: 'reading-topic', version: 1, head, doc: { type: 'doc', content: content as never[] }, noResearchNote: true,
    });
    const empty = native(`---\nstatus: 未解答\nbook_ids: []\n${EMPTY}---\n`, [{ type: 'paragraph' }]);
    const plain = parseNativeTopic(migratedRelationsContent(empty, 'question', isTopic))!;
    expect(plain.head).toBe('---\nstatus: 未解答\nbook_ids: []\n---\n');
    expect(plain.doc.content).toEqual([{ type: 'paragraph' }]);

    const related = native('---\nrelations:\n  related: [久期]\n---\n', [{ type: 'paragraph' }]);
    const next = parseNativeTopic(migratedRelationsContent(related, 'question', isTopic))!;
    expect(next.head).toBe('---\n---\n');
    expect(next.doc.content).toHaveLength(1);
    expect(JSON.stringify(next.doc.content)).toContain('久期');
  });

  it('没有 relations 的页原样返回（可以重复跑）', () => {
    const text = '---\ntopic: 甲\n---\n\n正文\n';
    expect(migratedRelationsContent(text, 'output', isTopic)).toBe(text);
  });
});

describe('migratePageRelations', () => {
  it('只迁页头还带 relations 的页；写盘不逐页提交；迁完再跑没有待迁的', async () => {
    fs.files.set('questions/甲.md', `---\nstatus: 未解答\nbook_ids: []\n${EMPTY}---\n\n`);
    fs.files.set('输出/总结.md', '---\nrelations:\n  parent:\n    - 甲\n---\n\n正文\n');
    fs.files.set('concepts/新页.md', '---\ntopic: 甲\n---\n\n正文\n');

    expect(pendingRelationRels(await index())).toEqual(['questions/甲.md', '输出/总结.md']);
    const result = await run();

    expect(result).toEqual({ changed: ['questions/甲.md', '输出/总结.md'], failures: [] });
    expect(fs.files.get('输出/总结.md')).toBe('---\ntopic: 甲\n---\n\n正文\n');
    expect(fs.files.get('questions/甲.md')).toBe('---\nstatus: 未解答\nbook_ids: []\n---\n\n');
    expect(vi.mocked(writeFile).mock.calls.every(call => call[3]?.commit === false)).toBe(true);
    expect(pendingRelationRels(await index())).toEqual([]);
    expect((await run()).changed).toEqual([]);
  });

  it('审查快照用同一改写过一遍，不冒出批注', async () => {
    fs.files.set('questions/甲.md', '---\n---\n\n');
    const before = '---\nrelations:\n  parent: [甲]\n  related: [久期]\n---\n\n用户写的\n';
    fs.files.set('输出/总结.md', before);
    await markUserEdit(ROOT, '输出/总结.md', before, ports);

    await run();

    const after = fs.files.get('输出/总结.md')!;
    expect(parsePage(after).meta.topic).toBe('甲');
    const rows = await exec.select<Array<{ last_seen_hash: string; review_snapshot: string }>>(
      'SELECT last_seen_hash, review_snapshot FROM wiki_page_state WHERE rel = ?', ['输出/总结.md'],
    );
    expect(rows).toEqual([{ last_seen_hash: await hashContent(after), review_snapshot: after }]);
  });

  it('一页写失败只跳过它，其余照迁；skip 里的不碰', async () => {
    fs.files.set('questions/甲.md', '---\n---\n\n');
    fs.files.set('输出/A.md', '---\nrelations:\n  parent: [甲]\n---\n\n');
    fs.files.set('输出/B.md', '---\nrelations:\n  parent: [甲]\n---\n\n');
    fs.files.set('输出/C.md', '---\nrelations:\n  parent: [甲]\n---\n\n');
    fs.failWrite.add('输出/A.md');

    const result = await run(new Set(['输出/C.md']));

    expect(result.changed).toEqual(['输出/B.md']);
    expect(result.failures.map(f => f.rel)).toEqual(['输出/A.md']);
    expect(fs.files.get('输出/C.md')).toContain('relations:');
  });
});
