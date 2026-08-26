/**
 * presentationUserTemplateApply.test.ts — present_outline 接通用户模板（画布资产 V2.2 · 批 7）
 *
 * 骨架同 presentationStyleApply.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-引用：plan 点名一个已发布的用户模板 → 落库，区域行存的是那段源码快照；
 *   AC-版本：version 与库里那行对不上 → 拒绝，且一行都没写；
 *   AC-求值：源码在库里被改成跑不起来的东西 → template_runtime_failed，整份 plan 拒。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { PresentOutlineRequest } from '@reading/core/presentation';

const harness = vi.hoisted(() => ({
  atomic: null as null | ((statements: Array<{
    sql: string;
    params?: unknown[];
    expected_rows?: number;
  }>) => void),
  atomicCalls: 0,
}));

vi.mock('@/services/env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: { statements?: Parameters<NonNullable<typeof harness.atomic>>[0] }) => {
    if (command !== 'db_execute_batch' || !args.statements || !harness.atomic) {
      throw new Error(`unexpected invoke: ${command}`);
    }
    harness.atomicCalls += 1;
    harness.atomic(args.statements);
  },
}));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  harness.atomic = statements => {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (const statement of statements) {
        const result = sqlite.prepare(statement.sql).run(...(statement.params ?? []) as never[]);
        if (statement.expected_rows !== undefined
          && Number(result.changes) !== statement.expected_rows) {
          throw new Error(`CAS mismatch: ${statement.sql}`);
        }
      }
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  };
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params?.length) {
        const result = sqlite.prepare(sql).run(...params as never[]);
        return { rowsAffected: Number(result.changes), lastInsertId: Number(result.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...params as never[]) as T;
    }
  }
  return { default: FakeDb };
});

import { writeOutlineRevision } from '@reading/core/commands/outline';
import { getDb } from '../db';
import { applyOutlinePresentation, inspectCanvasPresentation } from '../presentation';

const TEMPLATE_ID = 'user-two-col';

const TEMPLATE_SOURCE = `({
  name: '两列', slotModel: 'list',
  region: { w: 900, h: 500 },
  initialSlots: [{ label: '一' }, { label: '二' }],
  layout: function (slots, p, region) {
    var placements = [];
    for (var i = 0; i < slots.length; i++) {
      placements.push({ slotId: slots[i].id, x: 40 + i * 420, y: 60, w: region.cardW, h: region.cardH });
    }
    return { placements: placements, size: { w: 900, h: 600 }, extras: {} };
  },
  skin: function () { return '<div class="bg"></div>'; }
})`;

interface Topic {
  topicId: string;
  issueId: string;
  claimId: string;
  make: (planId: string, version: number | null, template?: { id: string; version: number }) => PresentOutlineRequest;
}

async function catalogVersion(topicId: string): Promise<number> {
  return (await inspectCanvasPresentation(topicId)).catalog.catalog_version;
}

async function createTopic(topicId: string): Promise<Topic> {
  const db = await getDb();
  await db.execute(
    'INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)',
    [topicId, topicId],
  );
  const written = await writeOutlineRevision(db, topicId, [
    { op: 'add', parent_id: null, text: '议题', temp_id: 'issue' },
    { op: 'add', parent_id: 'issue', text: '观点', temp_id: 'claim' },
  ], '测试', 'agent');
  const issueId = written.snapshot.nodes.find(node => node.text === '议题')!.id;
  const claimId = written.snapshot.nodes.find(node => node.text === '观点')!.id;
  const make = (
    planId: string, version: number | null, template = { id: TEMPLATE_ID, version: 1 },
  ): PresentOutlineRequest => ({
    schema_version: 1,
    topic_id: topicId,
    note: planId,
    plan: {
      schema_version: 1,
      plan_id: planId,
      topic_id: topicId,
      outline_version: 1,
      base_presentation_version: version,
      catalog_version: 0,
      issues: [{
        issue_id: issueId,
        template: {
          asset: { kind: 'template', id: template.id, version: template.version },
          params: {}, reason: '用户模板', confidence: 1,
        },
        claims: [{
          claim_id: claimId,
          slot_data: {},
          blocks: [{
            key: 'main', type: 'paragraph', text: '观点正文', outline_node_ids: [claimId],
          }],
        }],
      }],
    },
    policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
  });
  return { topicId, issueId, claimId, make };
}

async function regionRow(topicId: string) {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; source: string; slot_model: string; name: string }>>(
    `SELECT r.id, r.source, r.slot_model, r.name FROM canvas_regions r
     JOIN canvas_presentation_bindings b ON b.entity_id = r.id
     WHERE b.topic_id = ? AND b.entity_type = 'region'`,
    [topicId],
  );
  return rows[0];
}

beforeAll(async () => {
  const db = await getDb();
  await db.execute(
    `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version, origin)
     VALUES (?, ?, 'list', ?, 1, 1, 'user')`,
    [TEMPLATE_ID, '两列', TEMPLATE_SOURCE],
  );
});

describe('present_outline 引用用户模板', () => {
  it('已发布的用户模板可以被点名，区域落的是那段源码快照', async () => {
    const topic = await createTopic('user-template-apply');
    const request = topic.make('user-template-1', null);
    request.plan.catalog_version = await catalogVersion(topic.topicId);

    const applied = await applyOutlinePresentation(request);
    expect(applied.status).toBe('applied');
    expect(applied.errors).toEqual([]);
    const region = await regionRow(topic.topicId);
    expect(region.source).toBe(TEMPLATE_SOURCE);
    expect(region.slot_model).toBe('list');
    expect(region.name).toBe('议题');

    // 同一份方案再来一次：模板没换，区域不必再改
    const again = topic.make('user-template-2', 1);
    again.plan.catalog_version = request.plan.catalog_version;
    const second = await applyOutlinePresentation(again);
    expect(second.status).toBe('applied');
    expect(second.preserved).toContainEqual(expect.objectContaining({
      entity_type: 'region', entity_id: region.id,
    }));
  });

  it('version 与库里那行对不上 → 拒绝，且一行都没写', async () => {
    const topic = await createTopic('user-template-version');
    const request = topic.make('user-template-stale', null, { id: TEMPLATE_ID, version: 7 });
    request.plan.catalog_version = await catalogVersion(topic.topicId);

    const writes = harness.atomicCalls;
    const rejected = await applyOutlinePresentation(request);
    expect(rejected.status).toBe('rejected');
    expect(rejected.errors[0].code).toBe('unknown_template');
    expect(rejected.errors[0].message).toContain('重新 inspect_canvas_presentation');
    expect(harness.atomicCalls).toBe(writes);
    expect(await regionRow(topic.topicId)).toBeUndefined();
  });

  it('模板源码跑不起来 → template_runtime_failed，整份 plan 拒掉', async () => {
    const db = await getDb();
    await db.execute(
      `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version, origin)
       VALUES ('user-broken', '坏模板', 'list', '({ name: ', 1, 1, 'user')`,
    );
    const topic = await createTopic('user-template-broken');
    const request = topic.make('user-template-broken-1', null, { id: 'user-broken', version: 1 });
    request.plan.catalog_version = await catalogVersion(topic.topicId);

    const writes = harness.atomicCalls;
    const rejected = await applyOutlinePresentation(request);
    expect(rejected.status).toBe('rejected');
    expect(rejected.errors[0].code).toBe('template_runtime_failed');
    expect(harness.atomicCalls).toBe(writes);
    expect(await regionRow(topic.topicId)).toBeUndefined();

    await db.execute("DELETE FROM canvas_templates WHERE id = 'user-broken'");
  });
});
