/**
 * 画布呈现元数据（v91）的孤儿清理：判定规则 + 库级 round-trip。
 */
import { describe, it, expect } from 'vitest';
import {
  planPresentationCleanup,
  preparePresentationCleanupStatements,
} from '../presentationCleanup.js';
import { count, makeMigratedDb, seedTopic, type TestDb } from '../../testing/db.js';
import type { SqlExecutor } from '../../db/types.js';

async function setup(): Promise<TestDb> {
  const db = await makeMigratedDb();
  await seedTopic(db, 't1');
  return db;
}

async function seedBinding(
  db: SqlExecutor,
  entityType: 'region' | 'card' | 'block',
  entityId: string,
  parentId: string | null,
  nodeIds: string[],
): Promise<void> {
  await db.execute(
    `INSERT INTO canvas_presentation_bindings
      (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
       plan_block_key, content_mode, last_outline_version, created_at, updated_at)
     VALUES ('t1', ?, ?, ?, ?, ?, ?, 1, 0, 0)`,
    [
      entityType,
      entityId,
      parentId,
      JSON.stringify(nodeIds),
      entityType === 'block' ? `key-${entityId}` : null,
      entityType === 'block' ? 'auto' : null,
    ],
  );
}

async function seedAspect(
  db: SqlExecutor,
  entityType: 'region' | 'card' | 'block',
  entityId: string,
): Promise<void> {
  await db.execute(
    `INSERT INTO canvas_presentation_aspects
      (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
     VALUES (?, ?, 'title', 0, 'h', '"v"', 0)`,
    [entityType, entityId],
  );
}

/** 一个议题区域 + 一张观点卡 + 卡下一个块，节点 id 分别是 issue/claim/material。 */
async function seedPresentation(db: SqlExecutor, suffix: string, nodePrefix: string) {
  await seedBinding(db, 'region', `region-${suffix}`, null, [`${nodePrefix}-issue`]);
  await seedBinding(db, 'card', `card-${suffix}`, `region-${suffix}`, [`${nodePrefix}-claim`]);
  await seedBinding(db, 'block', `block-${suffix}`, `card-${suffix}`, [`${nodePrefix}-material`]);
  await seedAspect(db, 'region', `region-${suffix}`);
  await seedAspect(db, 'card', `card-${suffix}`);
  await seedAspect(db, 'block', `block-${suffix}`);
}

async function run(db: SqlExecutor, liveNodeIds: string[]): Promise<void> {
  const statements = await preparePresentationCleanupStatements(db, 't1', new Set(liveNodeIds));
  for (const s of statements) await db.execute(s.sql, s.params);
}

describe('planPresentationCleanup', () => {
  it('引用的节点一个都不在才算孤儿，部分还在的留着', () => {
    const plan = planPresentationCleanup(
      [
        { entity_type: 'region', entity_id: 'r1', parent_entity_id: null, outline_node_ids_json: '["gone"]' },
        { entity_type: 'card', entity_id: 'c1', parent_entity_id: 'r1', outline_node_ids_json: '["live","gone"]' },
        { entity_type: 'block', entity_id: 'b1', parent_entity_id: 'c1', outline_node_ids_json: '[]' },
      ],
      new Set(['live']),
    );
    expect(plan.removed).toEqual([{ entityType: 'region', entityId: 'r1' }]);
  });

  it('卡片被删时挂在它下面的块一并删，区域被删不牵连卡片', () => {
    const plan = planPresentationCleanup(
      [
        { entity_type: 'region', entity_id: 'r1', parent_entity_id: null, outline_node_ids_json: '["gone"]' },
        { entity_type: 'card', entity_id: 'c1', parent_entity_id: 'r1', outline_node_ids_json: '["live"]' },
        { entity_type: 'card', entity_id: 'c2', parent_entity_id: 'r1', outline_node_ids_json: '["gone"]' },
        { entity_type: 'block', entity_id: 'b1', parent_entity_id: 'c1', outline_node_ids_json: '["live"]' },
        { entity_type: 'block', entity_id: 'b2', parent_entity_id: 'c2', outline_node_ids_json: '["live"]' },
      ],
      new Set(['live']),
    );
    expect(plan.removed.map(row => row.entityId).sort()).toEqual(['b2', 'c2', 'r1']);
  });

  it('没孤儿就一条语句都不给', () => {
    const plan = planPresentationCleanup(
      [{ entity_type: 'region', entity_id: 'r1', parent_entity_id: null, outline_node_ids_json: '["live"]' }],
      new Set(['live']),
    );
    expect(plan.statements).toEqual([]);
  });
});

describe('preparePresentationCleanupStatements', () => {
  it('删孤儿绑定与它的属性基线，活着的那套原样保留', async () => {
    const db = await setup();
    await seedPresentation(db, 'old', 'dead');
    await seedPresentation(db, 'new', 'alive');

    await run(db, ['alive-issue', 'alive-claim', 'alive-material']);

    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_bindings')).toBe(3);
    expect(await count(
      db, "SELECT COUNT(*) AS n FROM canvas_presentation_bindings WHERE entity_id LIKE '%-new'",
    )).toBe(3);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_aspects')).toBe(3);
    expect(await count(
      db, "SELECT COUNT(*) AS n FROM canvas_presentation_aspects WHERE entity_id LIKE '%-old'",
    )).toBe(0);
    db.close();
  });

  it('卡片成孤儿时块级绑定跟着走，哪怕块自己还引用着活节点', async () => {
    const db = await setup();
    await seedBinding(db, 'card', 'card-1', 'region-1', ['dead-claim']);
    await seedBinding(db, 'block', 'block-1', 'card-1', ['alive-material']);
    await seedAspect(db, 'block', 'block-1');

    await run(db, ['alive-material']);

    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_bindings')).toBe(0);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_aspects')).toBe(0);
    db.close();
  });

  it('活节点集合为空（大纲被整份删掉）时该主题的绑定全清', async () => {
    const db = await setup();
    await seedPresentation(db, 'old', 'dead');

    await run(db, []);

    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_bindings')).toBe(0);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_aspects')).toBe(0);
    db.close();
  });

  it('别的主题的绑定不受牵连', async () => {
    const db = await setup();
    await seedTopic(db, 't2');
    await seedPresentation(db, 'old', 'dead');
    await db.execute(
      `INSERT INTO canvas_presentation_bindings
        (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
         plan_block_key, content_mode, last_outline_version, created_at, updated_at)
       VALUES ('t2', 'region', 'region-t2', NULL, '["dead-issue"]', NULL, NULL, 1, 0, 0)`,
    );

    await run(db, []);

    expect(await count(
      db, "SELECT COUNT(*) AS n FROM canvas_presentation_bindings WHERE topic_id = 't2'",
    )).toBe(1);
    db.close();
  });
});
