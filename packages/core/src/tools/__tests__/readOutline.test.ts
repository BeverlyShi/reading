/**
 * read_outline：把库里的平表大纲摊成模型能读的嵌套结构。
 *
 * 覆盖：三层嵌套与 node_id 暴露、材料的两种出处、观点自带的出处、链接带两端文本、空大纲的引路话术、
 * topic_id 抄错时的报错，以及**无头路径的取数正确性**（真库 round-trip：写一版再读回来）。
 */

import { describe, it, expect } from 'vitest';

import { readOutline } from '../readOutline.js';
import { deps, topic } from './stubs.js';
import { readOutlineTree, writeOutlineRevision } from '../../commands/outline.js';
import {
  makeMigratedDb,
  seedBook,
  seedChapterChunk,
  seedParagraphChunk,
  seedTopic,
  type TestDb,
} from '../../testing/db.js';
import type { McpToolDeps } from '../types.js';
import type { OutlineOp } from '../../outline/types.js';

interface ReadResult {
  topic: string;
  version: { seq: number; note: string; author: string } | null;
  counts: { issues: number; claims: number; materials: number; links: number };
  outline: Array<{
    node_id: string;
    text: string;
    attrs?: Record<string, unknown>;
    claims: Array<{
      node_id: string;
      text: string;
      body?: string;
      source_label?: string;
      source_chunk_id?: string;
      materials: Array<{ node_id: string; text: string; source_label: string; source_chunk_id?: string }>;
    }>;
  }>;
  links: Array<{ kind: string; a_node_id: string; a_text: string; b_text: string; note: string }>;
  note?: string;
}

/** 真库：一个主题 + 一本带章节的书（材料要拿它拼出处） */
async function setup(): Promise<TestDb> {
  const db = await makeMigratedDb();
  await seedTopic(db, 't1', '衰退研究');
  await seedBook(db, 'b1', 't1');
  await seedChapterChunk(db, 'cc1', 'b1');
  await db.execute("UPDATE chapter_chunks SET chapter_title='第一章' WHERE id='cc1'");
  await seedParagraphChunk(db, 'p1', 'b1', 'cc1', '原文一段');
  return db;
}

/** 库接进工具的取数依赖：无头侧 createNodeToolDeps 接的就是这两条同样的线 */
function dbDeps(db: TestDb): McpToolDeps {
  return deps({
    listTopics: async () => [topic({ id: 't1', name: '衰退研究' })],
    readOutline: topicId => readOutlineTree(db, topicId),
  });
}

const seedOps: OutlineOp[] = [
  { op: 'add', parent_id: null, text: '衰退的成因', attrs: { template: 'grid' }, temp_id: 'i1' },
  { op: 'add', parent_id: 'i1', text: '主因在需求侧', body: '展开说明', temp_id: 'c1' },
  { op: 'add', parent_id: 'i1', text: '主因在供给侧', temp_id: 'c2' },
  { op: 'add', parent_id: 'c1', text: '引文一段', source: { chunk_id: 'p1' } },
  { op: 'add', parent_id: 'c1', text: '我整理的对比', source: { label: '2026-08-24 讨论中的整理' } },
  { op: 'add', parent_id: 'c1', text: '没有外部出处的机制说明' },
  { op: 'link', a: 'c1', b: 'c2', kind: 'conflict', note: '两说互斥' },
];

describe('read_outline', () => {
  it('三层嵌套：议题 → 观点 → 材料，每层都带 node_id，出处两形态各自照实给', async () => {
    const db = await setup();
    await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');

    const result = await readOutline({ topic_id: 't1' }, dbDeps(db)) as ReadResult;

    expect(result.topic).toBe('衰退研究');
    expect(result.version).toMatchObject({ seq: 1, note: '起个头', author: 'agent' });
    expect(result.counts).toEqual({ issues: 1, claims: 2, materials: 3, links: 1 });

    const issue = result.outline[0];
    expect(issue.node_id).toMatch(/^on_/);
    expect(issue.attrs).toEqual({ template: 'grid' });
    expect(issue.claims.map(c => c.text)).toEqual(['主因在需求侧', '主因在供给侧']);

    const claim = issue.claims[0];
    expect(claim.body).toBe('展开说明');
    // 库内锚给 chunk_id（能跳原文），自由出处只有 source_label
    expect(claim.materials[0]).toMatchObject({
      text: '引文一段', source_label: '《b1》 · 第一章', source_chunk_id: 'p1',
    });
    expect(claim.materials[1].source_chunk_id).toBeUndefined();
    expect(claim.materials[1].source_label).toBe('2026-08-24 讨论中的整理');
    expect(claim.materials[2]).toMatchObject({
      text: '没有外部出处的机制说明', source_label: '',
    });
    expect(claim.materials[2].source_chunk_id).toBeUndefined();

    // 没写 body / attrs 的观点不带那两个字段：空壳只会让模型多判断一次
    expect(issue.claims[1].body).toBeUndefined();
    expect(issue.claims[1]).not.toHaveProperty('attrs');
    db.close();
  });

  it('观点自己带出处时出参给 source_label / source_chunk_id，没有出处就整个不出这两个字段', async () => {
    const db = await setup();
    await writeOutlineRevision(
      db,
      't1',
      [
        { op: 'add', parent_id: null, text: '衰退的成因', temp_id: 'i1' },
        { op: 'add', parent_id: 'i1', text: '一句话说完的结论', source: { chunk_id: 'p1' } },
        { op: 'add', parent_id: 'i1', text: '库外依据的结论', source: { label: '2026 年的一场访谈' } },
        { op: 'add', parent_id: 'i1', text: '没有出处的结论' },
      ],
      '观点直接挂出处',
      'agent',
    );

    const result = await readOutline({ topic_id: 't1' }, dbDeps(db)) as ReadResult;
    const [anchored, free, plain] = result.outline[0].claims;

    // 锚在库内原文上的观点：出处文字由 app 生成，chunk_id 原样带出去供跳转
    expect(anchored).toMatchObject({ source_label: '《b1》 · 第一章', source_chunk_id: 'p1' });
    expect(anchored.materials).toEqual([]);
    expect(free.source_label).toBe('2026 年的一场访谈');
    expect(free.source_chunk_id).toBeUndefined();
    expect(plain).not.toHaveProperty('source_label');
    expect(plain).not.toHaveProperty('source_chunk_id');
    db.close();
  });

  it('链接带两端 id 与文本，模型不用回树里查 id 是哪句话', async () => {
    const db = await setup();
    await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');

    const result = await readOutline({ topic_id: 't1' }, dbDeps(db)) as ReadResult;
    expect(result.links).toHaveLength(1);
    expect(result.links[0]).toMatchObject({ kind: 'conflict', note: '两说互斥' });
    expect([result.links[0].a_text, result.links[0].b_text].sort()).toEqual(
      ['主因在供给侧', '主因在需求侧'],
    );
    expect(result.links[0].a_node_id).toMatch(/^on_/);
    db.close();
  });

  it('主题还没有大纲 → 不报错，给空结构并指路 revise_outline', async () => {
    const db = await setup();
    const result = await readOutline({ topic_id: 't1' }, dbDeps(db)) as ReadResult;

    expect(result.outline).toEqual([]);
    expect(result.version).toBeNull();
    expect(result.counts).toEqual({ issues: 0, claims: 0, materials: 0, links: 0 });
    expect(result.note).toContain('revise_outline');
    db.close();
  });

  it('topic_id 缺失 / 抄错 → 报错并指回 browse_library', async () => {
    const d = deps({ listTopics: async () => [topic({ id: 't1' })] });
    await expect(readOutline({}, d)).rejects.toThrow('缺少 topic_id 参数');
    await expect(readOutline({ topic_id: 'zzz' }, d)).rejects.toThrow(/browse_library/);
  });
});
