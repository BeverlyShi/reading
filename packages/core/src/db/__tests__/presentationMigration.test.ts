import { describe, expect, it } from 'vitest';
import { latestSchemaVersion } from '../node.js';
import { makeMigratedDb } from '../../testing/db.js';

describe('presentation migration v91', () => {
  it('迁移头推进到 v91 并创建三张元数据表', async () => {
    const db = await makeMigratedDb();
    expect(latestSchemaVersion()).toBe(91);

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
