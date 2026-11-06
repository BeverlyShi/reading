import { describe, expect, it } from 'vitest';
import { latestSchemaVersion } from '../node.js';
import { migrate } from '../migrate.js';
import { count, makeMigratedDb, type TestDb } from '../../testing/db.js';

describe('presentation migration v91', () => {
  it('迁移头推进到 v91 并创建三张元数据表', async () => {
    const db = await makeMigratedDb();
    expect(latestSchemaVersion()).toBe(113);

    const tables = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name LIKE 'canvas_presentation%'
       ORDER BY name`,
    );
    expect(tables.map(row => row.name)).toEqual([
      'canvas_presentation_aspects',
      'canvas_presentation_bindings',
      'canvas_presentations',
    ]);
    db.close();
  });

  it('保存版本、绑定和包含 last_ai_value_json 的属性基线', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      `INSERT INTO canvas_presentations
       (topic_id, version, last_plan_id, last_plan_hash, outline_version, last_note,
        catalog_version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['topic-1', 1, 'plan-1', 'hash-1', 2, '第一次呈现', 1, 100],
    );
    await db.execute(
      `INSERT INTO canvas_presentation_bindings
       (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
        plan_block_key, content_mode, last_outline_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['topic-1', 'block', 'block-1', 'card-1', '["material-1"]', 'definition', 'auto', 2, 100, 100],
    );
    await db.execute(
      `INSERT INTO canvas_presentation_aspects
       (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['block', 'block-1', 'content', 1, 'hash-1', '{"text":"AI 基线"}', 100],
    );
    await db.execute(
      `INSERT INTO canvas_presentation_aspects
       (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['card', 'card-1', 'lifecycle', 1, 'deleted', '"deleted"', 100],
    );

    const rows = await db.select<Array<{ last_ai_value_json: string }>>(
      `SELECT last_ai_value_json FROM canvas_presentation_aspects
       WHERE entity_type = 'block' AND entity_id = 'block-1' AND aspect = 'content'`,
    );
    expect(JSON.parse(rows[0].last_ai_value_json)).toEqual({ text: 'AI 基线' });
    expect(await db.select(
      `SELECT last_plan_hash, outline_version, last_note
       FROM canvas_presentations WHERE topic_id = 'topic-1'`,
    )).toEqual([{ last_plan_hash: 'hash-1', outline_version: 2, last_note: '第一次呈现' }]);
    db.close();
  });

  it('拒绝非法实体状态、锁值和 JSON 基线', async () => {
    const db = await makeMigratedDb();
    await expect(
      db.execute(
        `INSERT INTO canvas_presentation_bindings
         (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
          plan_block_key, content_mode, last_outline_version, created_at, updated_at)
         VALUES ('topic-1', 'region', 'region-1', NULL, '[]', NULL, NULL, 1, 0, 0)`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        `INSERT INTO canvas_presentation_aspects
         (entity_type, entity_id, aspect, locked, last_ai_value_json, updated_at)
         VALUES ('card', 'card-1', 'title', 2, NULL, 0)`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        `INSERT INTO canvas_presentation_aspects
         (entity_type, entity_id, aspect, locked, last_ai_value_json, updated_at)
         VALUES ('card', 'card-1', 'title', 0, 'not-json', 0)`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        `INSERT INTO canvas_presentation_bindings
         (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
          plan_block_key, content_mode, last_outline_version, created_at, updated_at)
         VALUES ('topic-1', 'block', 'block-1', 'card-1', '[]', 'key-1', 'invalid', 1, 0, 0)`,
      ),
    ).rejects.toThrow();
    db.close();
  });
});

/** 造一份 v91 时代的库存：健康的一套 + 各类孤儿，然后把版本拨回 91 让 v92 重跑一遍。 */
async function seedOrphans(): Promise<TestDb> {
  const db = await makeMigratedDb();
  const binding = async (
    entityType: 'region' | 'card' | 'block',
    entityId: string,
    parentId: string | null,
    nodeIds: string,
  ) => db.execute(
    `INSERT INTO canvas_presentation_bindings
      (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
       plan_block_key, content_mode, last_outline_version, created_at, updated_at)
     VALUES ('t1', ?, ?, ?, ?, ?, ?, 1, 0, 0)`,
    [
      entityType, entityId, parentId, nodeIds,
      entityType === 'block' ? `key-${entityId}` : null,
      entityType === 'block' ? 'auto' : null,
    ],
  );
  const aspect = async (entityType: string, entityId: string) => db.execute(
    `INSERT INTO canvas_presentation_aspects
      (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
     VALUES (?, ?, 'title', 0, 'h', '"v"', 0)`,
    [entityType, entityId],
  );

  for (const id of ['node-issue', 'node-claim', 'node-material']) {
    await db.execute(
      `INSERT INTO outline_nodes (id, topic_id, kind, position, text, created_at, updated_at)
       VALUES (?, 't1', 'issue', 0, '', 0, 0)`,
      [id],
    );
  }
  await db.execute(
    `INSERT INTO canvas_regions (id, scope_kind, scope_id, created_at, updated_at)
     VALUES ('region-live', 'project', 'p1', 0, 0)`,
  );
  for (const id of ['card-live', 'card-dead-node']) {
    await db.execute(
      `INSERT INTO canvas_cards (id, scope_kind, scope_id, created_at, updated_at)
       VALUES (?, 'project', 'p1', 0, 0)`,
      [id],
    );
  }
  await db.execute(
    `INSERT INTO canvas_presentations
      (topic_id, version, outline_version, last_note, catalog_version, updated_at)
     VALUES ('t1', 3, 1, '上一次呈现', 1, 0)`,
  );

  // 健康的一套：节点、区域、卡片都还在
  await binding('region', 'region-live', null, '["node-issue"]');
  await binding('card', 'card-live', 'region-live', '["node-claim"]');
  await binding('block', 'block-live', 'card-live', '["node-material"]');
  await aspect('region', 'region-live');
  await aspect('card', 'card-live');
  await aspect('block', 'block-live');
  // 节点孤儿：大纲被整份重写，卡片还在画布上，但引用的节点一个都不在了
  await binding('card', 'card-dead-node', 'region-live', '["node-gone"]');
  await aspect('card', 'card-dead-node');
  // 实体孤儿：画布区域已被用户删掉，绑定还指着活节点
  await binding('region', 'region-missing', null, '["node-issue"]');
  await aspect('region', 'region-missing');
  // 级联孤儿：块自己引用着活节点、父卡片也还在画布上，但父卡的 card 绑定已被上面清掉
  await binding('block', 'block-orphan-parent', 'card-dead-node', '["node-material"]');
  await aspect('block', 'block-orphan-parent');
  // 悬空基线：压根没有对应绑定
  await aspect('card', 'card-never-bound');

  await db.execute('UPDATE schema_version SET version = 91');
  return db;
}

describe('presentation migration v93–v95', () => {
  it('新库建出样式预设表、草稿表与两处样式引用列', async () => {
    const db = await makeMigratedDb();

    const tables = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name IN ('canvas_style_presets', 'canvas_asset_drafts')
       ORDER BY name`,
    );
    expect(tables.map(row => row.name)).toEqual(['canvas_asset_drafts', 'canvas_style_presets']);

    const presentationColumns = await db.select<Array<{ name: string }>>(
      'PRAGMA table_info(canvas_presentations)',
    );
    expect(presentationColumns.map(row => row.name)).toContain('canvas_style_json');
    const bindingColumns = await db.select<Array<{ name: string }>>(
      'PRAGMA table_info(canvas_presentation_bindings)',
    );
    expect(bindingColumns.map(row => row.name)).toContain('style_ref_json');
    db.close();
  });

  it('同一预设的多个版本各占一行，重复版本与非法 status 被拒', async () => {
    const db = await makeMigratedDb();
    const insert = (version: number, status = 'published') => db.execute(
      `INSERT INTO canvas_style_presets
        (id, version, name, description, tokens_json, origin, status, created_at)
       VALUES ('warm', ?, '暖调', '偏暖的纸感', '{"--canvas-bg":"#fff8f0"}', 'user', ?, 0)`,
      [version, status],
    );

    await insert(1);
    await insert(2);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_style_presets')).toBe(2);
    await expect(insert(2)).rejects.toThrow();
    await expect(insert(3, 'draft')).rejects.toThrow();
    await expect(db.execute(
      `INSERT INTO canvas_style_presets
        (id, version, name, description, tokens_json, origin, status, created_at)
       VALUES ('bad', 1, '坏的', '', 'not-json', 'user', 'published', 0)`,
    )).rejects.toThrow();
    db.close();
  });

  it('受管理属性表接受画布级样式与区域级样式，未知面仍被拒', async () => {
    const db = await makeMigratedDb();
    const aspect = (entityType: string, entityId: string, name: string) => db.execute(
      `INSERT INTO canvas_presentation_aspects
        (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
       VALUES (?, ?, ?, 0, 'h', 'null', 0)`,
      [entityType, entityId, name],
    );

    await aspect('canvas', 'topic-1', 'style');
    await aspect('region', 'region-1', 'style');
    expect(await count(
      db, "SELECT COUNT(*) AS n FROM canvas_presentation_aspects WHERE aspect = 'style'",
    )).toBe(2);
    await expect(aspect('canvas', 'topic-1', 'unknown')).rejects.toThrow();
    await expect(aspect('slot', 'slot-1', 'style')).rejects.toThrow();
    db.close();
  });

  it('旧库重放这三批：存量基线原样保留，新表新列照样可用', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      `INSERT INTO canvas_presentation_aspects
        (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
       VALUES ('card', 'card-1', 'title', 1, 'hash-1', '"标题"', 7)`,
    );
    await db.execute('UPDATE schema_version SET version = 92');

    await migrate(db);

    expect(latestSchemaVersion()).toBe(113);
    expect(await db.select(
      `SELECT locked, last_ai_hash, last_ai_value_json, updated_at
       FROM canvas_presentation_aspects WHERE entity_id = 'card-1'`,
    )).toEqual([{ locked: 1, last_ai_hash: 'hash-1', last_ai_value_json: '"标题"', updated_at: 7 }]);
    await db.execute(
      `INSERT INTO canvas_presentations
        (topic_id, version, outline_version, last_note, catalog_version, canvas_style_json, updated_at)
       VALUES ('t1', 1, 1, '呈现', 1, '{"kind":"style_preset","id":"warm","version":1}', 0)`,
    );
    expect(await db.select(
      "SELECT canvas_style_json FROM canvas_presentations WHERE topic_id = 't1'",
    )).toEqual([{ canvas_style_json: '{"kind":"style_preset","id":"warm","version":1}' }]);
    db.close();
  });
});

describe('presentation migration v96', () => {
  it('组件表与模板表加出 version / origin，存量行吃 DEFAULT', async () => {
    const db = await makeMigratedDb();
    // 造两条 v96 之前就在库里的资产（不写新列）
    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at)
       VALUES ('comp-old', '老组件', 200, '[]', '<div></div>', '<!--@component-->', 0)`,
    );
    await db.execute(
      `INSERT INTO canvas_templates (id, name, slot_model, source, created_at)
       VALUES ('tpl-old', '老模板', 'list', '({})', 0)`,
    );

    expect(await db.select('SELECT version, origin FROM canvas_components'))
      .toEqual([{ version: 1, origin: 'user' }]);
    expect(await db.select('SELECT version, origin FROM canvas_templates'))
      .toEqual([{ version: 1, origin: 'user' }]);

    // 发布新版本 = 原地 +1，不新增行（主键仍是 id）
    await db.execute("UPDATE canvas_components SET version = version + 1 WHERE id = 'comp-old'");
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_components')).toBe(1);
    expect(await db.select("SELECT version FROM canvas_components WHERE id = 'comp-old'"))
      .toEqual([{ version: 2 }]);
    db.close();
  });

  it('版本被拨回后重放这批 ADD COLUMN：列已存在视为幂等，数据原样', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version)
       VALUES ('tpl-1', '模板', 'grid', '({})', 5, 3)`,
    );
    await db.execute('UPDATE schema_version SET version = 95');

    await migrate(db);

    expect(latestSchemaVersion()).toBe(113);
    expect(await db.select("SELECT version, origin FROM canvas_templates WHERE id = 'tpl-1'"))
      .toEqual([{ version: 3, origin: 'user' }]);
    db.close();
  });
});

describe('presentation migration v97', () => {
  it('组件表与模板表加出 status，存量行吃 DEFAULT published', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at)
       VALUES ('comp-old', '老组件', 200, '[]', '<div></div>', '<!--@component-->', 0)`,
    );
    await db.execute(
      `INSERT INTO canvas_templates (id, name, slot_model, source, created_at)
       VALUES ('tpl-old', '老模板', 'list', '({})', 0)`,
    );
    expect(await db.select('SELECT status FROM canvas_components'))
      .toEqual([{ status: 'published' }]);
    expect(await db.select('SELECT status FROM canvas_templates'))
      .toEqual([{ status: 'published' }]);

    // 软删 = 改一列，行还在（画布上已插入的快照本来就不看这张表）
    await db.execute("UPDATE canvas_templates SET status = 'retired' WHERE id = 'tpl-old'");
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_templates')).toBe(1);
    expect(await count(
      db, "SELECT COUNT(*) AS n FROM canvas_templates WHERE status = 'published'",
    )).toBe(0);
    db.close();
  });

  it('版本被拨回后重放这批 ADD COLUMN：列已存在视为幂等，软删状态原样', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at, status)
       VALUES ('comp-1', '组件', 200, '[]', '<div></div>', '<!--@component-->', 5, 'retired')`,
    );
    await db.execute('UPDATE schema_version SET version = 96');

    await migrate(db);

    expect(latestSchemaVersion()).toBe(113);
    expect(await db.select("SELECT status FROM canvas_components WHERE id = 'comp-1'"))
      .toEqual([{ status: 'retired' }]);
    db.close();
  });
});

describe('presentation migration v92', () => {
  it('洗掉节点孤儿、实体孤儿、级联块与悬空基线，健康的一套原样保留', async () => {
    const db = await seedOrphans();

    await migrate(db);

    const bindings = await db.select<Array<{ entity_id: string }>>(
      'SELECT entity_id FROM canvas_presentation_bindings ORDER BY entity_id',
    );
    expect(bindings.map(row => row.entity_id)).toEqual(['block-live', 'card-live', 'region-live']);
    const aspects = await db.select<Array<{ entity_id: string }>>(
      'SELECT entity_id FROM canvas_presentation_aspects ORDER BY entity_id',
    );
    expect(aspects.map(row => row.entity_id)).toEqual(['block-live', 'card-live', 'region-live']);
    db.close();
  });

  it('只动呈现元数据：卡片、区域和呈现总账一行不少', async () => {
    const db = await seedOrphans();

    await migrate(db);

    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_cards')).toBe(2);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_regions')).toBe(1);
    expect(await db.select("SELECT version FROM canvas_presentations WHERE topic_id = 't1'"))
      .toEqual([{ version: 3 }]);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM outline_nodes')).toBe(3);
    db.close();
  });
});
