/**
 * outlineProjector.test.ts — 大纲 → 画布的投影器（提炼到画布 · 批 3）
 *
 * 骨架同 canvasTemplateLibrary.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链，大纲那侧
 * 也用真的写入命令（writeOutlineRevision）造数据——投影器读的就是它写的那份。画布 store
 * 没加载任何范围，所以本用例只验库里的结果（store 那半由「正开着同一个范围才重载」守着）。
 *
 * 覆盖：
 *   AC-建物：议题 → 分区（模板按 attrs.template 选）、观点 → 槽位里的卡、材料 → 卡片正文。
 *   AC-映射：两列映射写回 outline_nodes。
 *   AC-横向排布：第二块分区排在第一块右边。
 *   AC-幂等：同一份大纲投两次，分区 / 卡片一个不多、id 不变。
 *   AC-尊重用户：分区被拖走过，再投影位置不动。
 *   AC-换模板：attrs.template 改了 → 分区代码跟着换。
 *   AC-删除：观点没了删卡、议题没了删分区。
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('@/services/env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import { writeOutlineRevision } from '@reading/core/commands/outline';
import type { OutlineOp, OutlineSnapshot } from '@reading/core/outline';
import { getDb } from '../db';
import { listRegions } from '../canvas/regions';
import { listCardDocs } from '../canvas/cardDocs';
import { moveRegion } from '../canvas/regions';
import { projectOutline } from '../outline/projector';
import { OUTLINE_TEMPLATES } from '../outline/outlineTemplates';
import type { CanvasScope } from '../canvas/types';

const TOPIC = 't-outline';

const revise = async (ops: OutlineOp[]): Promise<OutlineSnapshot> => {
  const db = await getDb();
  const { snapshot } = await writeOutlineRevision(db, TOPIC, ops, '测试', 'agent');
  return snapshot;
};

const nodeByText = (snapshot: OutlineSnapshot, text: string) =>
  snapshot.nodes.find(n => n.text === text)!;

/** 主题画布的范围（promoteTopicToProject 建出来的那个项目）。 */
const scopeOfTopic = async (): Promise<CanvasScope> => {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string }>>(
    'SELECT id FROM projects WHERE source_topic_id = ? AND is_deleted = 0',
    [TOPIC],
  );
  expect(rows).toHaveLength(1);
  return { kind: 'project', id: rows[0].id };
};

const mappingOf = async (nodeId: string) => {
  const db = await getDb();
  const rows = await db.select<Array<{ canvas_region_id: string | null; canvas_card_id: string | null }>>(
    'SELECT canvas_region_id, canvas_card_id FROM outline_nodes WHERE id = ?',
    [nodeId],
  );
  return rows[0];
};

let issueA = '';
let issueB = '';
let claimA = '';

beforeAll(async () => {
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    'INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    [TOPIC, '习惯的形成', now, now],
  );

  const snapshot = await revise([
    { op: 'add', parent_id: null, text: '习惯什么时候成形', attrs: { template: 'timeline' }, temp_id: 'i1' },
    {
      op: 'add', parent_id: 'i1', text: '21 天是被误传的', body: '第一段\n\n第二段',
      attrs: { time: '1960' }, temp_id: 'c1',
    },
    { op: 'add', parent_id: 'c1', text: '整形外科医生的观察', source: { label: '《心理控制术》' } },
    { op: 'add', parent_id: null, text: '习惯靠什么维持', temp_id: 'i2' },
    { op: 'add', parent_id: 'i2', text: '靠环境而不是意志力', temp_id: 'c2' },
  ]);
  issueA = nodeByText(snapshot, '习惯什么时候成形').id;
  issueB = nodeByText(snapshot, '习惯靠什么维持').id;
  claimA = nodeByText(snapshot, '21 天是被误传的').id;
});

describe('投影建物', () => {
  it('AC-建物 / 映射 / 横向排布', async () => {
    await projectOutline(TOPIC);
    const scope = await scopeOfTopic();
    const regions = await listRegions(scope);
    const cards = await listCardDocs(scope);

    // 两个议题两块分区，名字就是议题短语；模板按 attrs.template 选，没写的回落网格
    expect(regions.map(r => r.name)).toEqual(['习惯什么时候成形', '习惯靠什么维持']);
    expect(regions[0].source).toBe(OUTLINE_TEMPLATES.timeline.source);
    expect(regions[1].source).toBe(OUTLINE_TEMPLATES.grid.source);
    // 第二块排在第一块右边，不叠在一起
    expect(regions[1].x).toBeGreaterThan(regions[0].x);

    // 观点 → 槽位里的卡：槽位 id 就是观点的节点 id，标签是模板要吃的属性（时间）
    expect(regions[0].slots).toHaveLength(1);
    expect(regions[0].slots[0].id).toBe(claimA);
    expect(regions[0].slots[0].label).toBe('1960');

    expect(cards).toHaveLength(2);
    const card = cards.find(c => c.id === regions[0].slots[0].cardId)!;
    expect(card.title).toBe('21 天是被误传的');
    // 正文 = body 分段 + 材料展开（有出处时另附出处行）
    expect(card.docJson).toContain('第一段');
    expect(card.docJson).toContain('整形外科医生的观察');
    expect(card.docJson).toContain('《心理控制术》');

    // 映射写回大纲
    expect((await mappingOf(issueA)).canvas_region_id).toBe(regions[0].id);
    expect((await mappingOf(claimA)).canvas_card_id).toBe(card.id);
  });

  it('AC-幂等：再投一次，分区与卡片一个不多、id 不变', async () => {
    const scope = await scopeOfTopic();
    const before = { regions: await listRegions(scope), cards: await listCardDocs(scope) };

    await projectOutline(TOPIC);

    const after = { regions: await listRegions(scope), cards: await listCardDocs(scope) };
    expect(after.regions.map(r => r.id)).toEqual(before.regions.map(r => r.id));
    expect(after.cards.map(c => c.id)).toEqual(before.cards.map(c => c.id));
    expect(after.cards.map(c => c.docJson)).toEqual(before.cards.map(c => c.docJson));
  });

  it('AC-尊重用户：分区被拖走过，再投影位置一个字不动', async () => {
    const scope = await scopeOfTopic();
    const [first] = await listRegions(scope);
    await moveRegion(first.id, 1234, 567);

    await projectOutline(TOPIC);

    const moved = (await listRegions(scope)).find(r => r.id === first.id)!;
    expect([moved.x, moved.y]).toEqual([1234, 567]);
  });
});

describe('大纲改了，画布跟着改', () => {
  it('AC-换模板：attrs.template 改了 → 分区代码跟着换，位置还是原来那个', async () => {
    const scope = await scopeOfTopic();
    const before = (await listRegions(scope))[0];

    await revise([{ op: 'update', node_id: issueA, attrs: { template: 'quadrant', axis_x: '成本' } }]);
    await projectOutline(TOPIC);

    const after = (await listRegions(scope)).find(r => r.id === before.id)!;
    expect(after.source).toBe(OUTLINE_TEMPLATES.quadrant.source);
    expect(after.params.axisX).toBe('成本');
    expect(after.x).toBe(before.x);
  });

  it('AC-改内容：观点正文变了 → 卡片正文跟着重写', async () => {
    const scope = await scopeOfTopic();
    await revise([{ op: 'update', node_id: claimA, body: '换了一段说法' }]);
    await projectOutline(TOPIC);

    const cards = await listCardDocs(scope);
    const mapped = await mappingOf(claimA);
    const card = cards.find(c => c.id === mapped.canvas_card_id)!;
    expect(card.docJson).toContain('换了一段说法');
    expect(card.docJson).not.toContain('第一段');
  });

  it('AC-删除：观点没了删卡，议题没了删分区（连槽里的卡一起）', async () => {
    const scope = await scopeOfTopic();
    const cardOfClaimA = (await mappingOf(claimA)).canvas_card_id;

    await revise([{ op: 'remove', node_id: claimA }, { op: 'remove', node_id: issueB }]);
    await projectOutline(TOPIC);

    const regions = await listRegions(scope);
    const cards = await listCardDocs(scope);
    // 只剩议题 A 那一块，且它的槽位空了
    expect(regions.map(r => r.name)).toEqual(['习惯什么时候成形']);
    expect(regions[0].slots).toHaveLength(0);
    // 两张卡都是投影产物，源头没了就删——画布上一张不剩
    expect(cards).toHaveLength(0);
    expect(cards.some(c => c.id === cardOfClaimA)).toBe(false);
  });
});
