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
import { resolveCanvasStyleTokens } from '../presentation/styleResolver';

const WARM = { kind: 'style_preset', id: 'warm', version: 1 } as const;
const COOL = { kind: 'style_preset', id: 'cool', version: 1 } as const;

let catalogVersion = 1;

interface StyledTopic {
  topicId: string;
  issueId: string;
  claimId: string;
  make: (planId: string, version: number | null) => PresentOutlineRequest;
}

async function createTopic(topicId: string): Promise<StyledTopic> {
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
  const make = (planId: string, version: number | null): PresentOutlineRequest => ({
    schema_version: 1,
    topic_id: topicId,
    note: planId,
    plan: {
      schema_version: 1,
      plan_id: planId,
      topic_id: topicId,
      outline_version: 1,
      base_presentation_version: version,
      catalog_version: catalogVersion,
      issues: [{
        issue_id: issueId,
        template: {
          asset: { kind: 'template', id: 'general', version: 1 },
          params: {}, reason: '并列', confidence: 1,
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

async function canvasStyleJson(topicId: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select<Array<{ canvas_style_json: string | null }>>(
    'SELECT canvas_style_json FROM canvas_presentations WHERE topic_id = ?', [topicId],
  );
  return rows[0]?.canvas_style_json ?? null;
}

async function regionBinding(topicId: string) {
  const db = await getDb();
  const rows = await db.select<Array<{ entity_id: string; style_ref_json: string | null }>>(
    `SELECT entity_id, style_ref_json FROM canvas_presentation_bindings
     WHERE topic_id = ? AND entity_type = 'region'`, [topicId],
  );
  return rows[0];
}

async function aspectRow(entityType: string, entityId: string) {
  const db = await getDb();
  const rows = await db.select<Array<{ locked: number; last_ai_hash: string; last_ai_value_json: string }>>(
    `SELECT locked, last_ai_hash, last_ai_value_json FROM canvas_presentation_aspects
     WHERE entity_type = ? AND entity_id = ? AND aspect = 'style'`,
    [entityType, entityId],
  );
  return rows[0];
}

beforeAll(async () => {
  const db = await getDb();
  for (const [id, color] of [['warm', '#ff8800'], ['cool', '#0088ff']]) {
    await db.execute(
      `INSERT INTO canvas_style_presets
        (id, version, name, description, tokens_json, origin, status, created_at)
       VALUES (?, 1, ?, ?, ?, 'user', 'published', 1)`,
      [
        id, id, `${id} 风格`,
        JSON.stringify({ '--canvas-accent': color, '--canvas-fs-body': '15px' }),
      ],
    );
  }
  const probe = await createTopic('style-catalog-probe');
  catalogVersion = (await inspectCanvasPresentation(probe.topicId)).catalog.catalog_version;
});

describe('present_outline 的样式应用链路', () => {
  it('画布级样式：缺省不动、引用落库、null 清除，受管理状态跟着走', async () => {
    const topic = await createTopic('style-canvas-basic');

    // 缺省 = 不表态：既不写 canvas_style_json，也不建 style 切面
    expect((await applyOutlinePresentation(topic.make('canvas-none', null))).status).toBe('applied');
    expect(await canvasStyleJson(topic.topicId)).toBeNull();
    expect(await aspectRow('canvas', topic.topicId)).toBeUndefined();

    const applyStyle = topic.make('canvas-warm', 1);
    applyStyle.plan.canvas_style = { ...WARM };
    const applied = await applyOutlinePresentation(applyStyle);
    expect(applied.status).toBe('applied');
    expect(applied.created).toContainEqual(expect.objectContaining({
      entity_type: 'canvas', entity_id: topic.topicId,
    }));
    expect(JSON.parse(await canvasStyleJson(topic.topicId) ?? 'null')).toEqual({ ...WARM });
    expect((await aspectRow('canvas', topic.topicId)).last_ai_value_json)
      .toBe(JSON.stringify({ ...WARM }));
    expect((await inspectCanvasPresentation(topic.topicId)).state.style_state).toMatchObject({
      user_modified: false, locked: false,
    });

    // 再来一份缺省样式的方案：样式一个字都不动
    expect((await applyOutlinePresentation(topic.make('canvas-untouched', 2))).status).toBe('applied');
    expect(JSON.parse(await canvasStyleJson(topic.topicId) ?? 'null')).toEqual({ ...WARM });

    const clear = topic.make('canvas-clear', 3);
    clear.plan.canvas_style = null;
    const cleared = await applyOutlinePresentation(clear);
    expect(cleared.status).toBe('applied');
    expect(cleared.updated).toContainEqual(expect.objectContaining({ entity_type: 'canvas' }));
    expect(await canvasStyleJson(topic.topicId)).toBeNull();
    expect((await aspectRow('canvas', topic.topicId)).last_ai_value_json).toBe('null');
  });

  it('画布级样式：用户改过后 AI 再改是 style 冲突，锁定则只能逐条裁定', async () => {
    const topic = await createTopic('style-canvas-conflict');
    const first = topic.make('conflict-1', null);
    first.plan.canvas_style = { ...WARM };
    expect((await applyOutlinePresentation(first)).status).toBe('applied');

    // 用户绕过 AI 换了画布样式：切面上的 last_ai_hash 对不上当前值
    const db = await getDb();
    await db.execute(
      'UPDATE canvas_presentations SET canvas_style_json = ? WHERE topic_id = ?',
      [JSON.stringify({ ...COOL }), topic.topicId],
    );
    expect((await inspectCanvasPresentation(topic.topicId)).state.style_state.user_modified).toBe(true);

    const second = topic.make('conflict-2', 1);
    second.plan.canvas_style = { ...WARM };
    const writes = harness.atomicCalls;
    const conflicted = await applyOutlinePresentation(second);
    expect(conflicted.status).toBe('needs_decision');
    expect(conflicted.conflicts).toContainEqual(expect.objectContaining({
      conflict_kind: 'style', target_path: 'canvas.style',
    }));
    expect(harness.atomicCalls).toBe(writes);

    // keep_user：库里保持用户那一份，切面基线也跟着不动
    second.policy.conflict_resolutions = conflicted.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'keep_user' as const,
    }));
    expect((await applyOutlinePresentation(second)).status).toBe('applied');
    expect(JSON.parse(await canvasStyleJson(topic.topicId) ?? 'null')).toEqual({ ...COOL });

    // 显式锁：即便没有用户修改，也必须逐条裁定才能改
    await db.execute(
      `UPDATE canvas_presentation_aspects SET locked = 1
       WHERE entity_type = 'canvas' AND entity_id = ? AND aspect = 'style'`,
      [topic.topicId],
    );
    const third = topic.make('conflict-3', 2);
    third.plan.canvas_style = { ...WARM };
    const locked = await applyOutlinePresentation(third);
    expect(locked.status).toBe('needs_decision');
    expect(locked.conflicts).toContainEqual(expect.objectContaining({
      conflict_kind: 'locked', target_path: 'canvas.style',
    }));

    third.policy.conflict_resolutions = locked.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai' as const,
    }));
    expect((await applyOutlinePresentation(third)).status).toBe('applied');
    expect(JSON.parse(await canvasStyleJson(topic.topicId) ?? 'null')).toEqual({ ...WARM });
    // 裁定不解锁：下一次改还得再问一遍
    expect((await aspectRow('canvas', topic.topicId)).locked).toBe(1);
  });

  it('样式的 locked 冲突同样不吃 preauthorized_overwrites：只能逐条裁定', async () => {
    const topic = await createTopic('style-lock-preauth');
    const first = topic.make('style-preauth-1', null);
    first.plan.canvas_style = { ...WARM };
    expect((await applyOutlinePresentation(first)).status).toBe('applied');

    const db = await getDb();
    await db.execute(
      `UPDATE canvas_presentation_aspects SET locked = 1
       WHERE entity_type = 'canvas' AND entity_id = ? AND aspect = 'style'`,
      [topic.topicId],
    );

    const preauth = topic.make('style-preauth-2', 1);
    preauth.plan.canvas_style = { ...COOL };
    preauth.policy.preauthorized_overwrites = [
      { target_path: 'canvas.style', reason: '预授权尝试绕锁' },
    ];
    const writes = harness.atomicCalls;
    const bypass = await applyOutlinePresentation(preauth);
    expect(bypass.status).toBe('needs_decision');
    expect(bypass.conflicts.every(row => row.conflict_kind === 'locked')).toBe(true);
    expect(harness.atomicCalls).toBe(writes);
    expect(JSON.parse(await canvasStyleJson(topic.topicId) ?? 'null')).toEqual({ ...WARM });

    // 逐条裁定仍然走得通，且裁定不解锁
    preauth.policy.conflict_resolutions = bypass.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai' as const,
    }));
    expect((await applyOutlinePresentation(preauth)).status).toBe('applied');
    expect(JSON.parse(await canvasStyleJson(topic.topicId) ?? 'null')).toEqual({ ...COOL });
    expect((await aspectRow('canvas', topic.topicId)).locked).toBe(1);
  });

  it('区域级样式：写进绑定行、缺省不动、锁定要裁定，且不影响画布级', async () => {
    const topic = await createTopic('style-region');
    const first = topic.make('region-1', null);
    first.plan.issues[0].style = { ...COOL };
    const applied = await applyOutlinePresentation(first);
    expect(applied.status).toBe('applied');
    const binding = await regionBinding(topic.topicId);
    expect(JSON.parse(binding.style_ref_json ?? 'null')).toEqual({ ...COOL });
    expect(applied.updated).toContainEqual(expect.objectContaining({
      entity_type: 'region', entity_id: binding.entity_id,
    }));
    expect(await canvasStyleJson(topic.topicId)).toBeNull();
    const inspected = await inspectCanvasPresentation(topic.topicId);
    expect(inspected.state.regions[0].style_state).toMatchObject({ user_modified: false, locked: false });

    // 缺省 = 不表态：区域样式留着
    expect((await applyOutlinePresentation(topic.make('region-2', 1))).status).toBe('applied');
    expect(JSON.parse((await regionBinding(topic.topicId)).style_ref_json ?? 'null')).toEqual({ ...COOL });

    // 锁上再改 → locked 冲突，逐条裁定后才落库
    const db = await getDb();
    await db.execute(
      `UPDATE canvas_presentation_aspects SET locked = 1
       WHERE entity_type = 'region' AND entity_id = ? AND aspect = 'style'`,
      [binding.entity_id],
    );
    const third = topic.make('region-3', 2);
    third.plan.issues[0].style = { ...WARM };
    const conflicted = await applyOutlinePresentation(third);
    expect(conflicted.status).toBe('needs_decision');
    expect(conflicted.conflicts).toContainEqual(expect.objectContaining({
      conflict_kind: 'locked',
      target_path: `regions.${topic.issueId}.style`,
    }));
    third.policy.conflict_resolutions = conflicted.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai' as const,
    }));
    expect((await applyOutlinePresentation(third)).status).toBe('applied');
    expect(JSON.parse((await regionBinding(topic.topicId)).style_ref_json ?? 'null')).toEqual({ ...WARM });

    // 清除区域覆盖
    const fourth = topic.make('region-4', 3);
    fourth.plan.issues[0].style = null;
    const clearing = await applyOutlinePresentation(fourth);
    expect(clearing.status).toBe('needs_decision');
    fourth.policy.conflict_resolutions = clearing.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai' as const,
    }));
    expect((await applyOutlinePresentation(fourth)).status).toBe('applied');
    expect((await regionBinding(topic.topicId)).style_ref_json).toBeNull();
  });

  it('引用不存在的样式预设：整份方案 rejected 且零写入', async () => {
    const topic = await createTopic('style-unknown-ref');
    const cases: PresentOutlineRequest[] = [];
    const missingCanvas = topic.make('unknown-canvas', null);
    missingCanvas.plan.canvas_style = { kind: 'style_preset', id: 'nope', version: 1 };
    cases.push(missingCanvas);
    const staleVersion = topic.make('unknown-version', null);
    staleVersion.plan.issues[0].style = { kind: 'style_preset', id: 'warm', version: 9 };
    cases.push(staleVersion);

    for (const value of cases) {
      const writes = harness.atomicCalls;
      const result = await applyOutlinePresentation(value);
      expect(result.status).toBe('rejected');
      expect(result.errors.some(row => row.code === 'unknown_style_preset')).toBe(true);
      expect(harness.atomicCalls).toBe(writes);
    }
  });

  it('styleResolver：区域覆盖压过画布级，非法值与白名单外的键一律丢掉', async () => {
    const db = await getDb();
    await db.execute(
      `INSERT INTO canvas_style_presets
        (id, version, name, description, tokens_json, origin, status, created_at)
       VALUES ('dirty', 1, '脏预设', '带非法值', ?, 'user', 'published', 1)`,
      [JSON.stringify({
        '--canvas-accent': '#123456',
        '--canvas-bg': 'red;} body{display:none',
        '--canvas-title': 'url(https://evil.example/x.png)',
        '--not-a-canvas-token': '#000000',
        'canvas-bg': '#ffffff',
      })],
    );
    const topic = await createTopic('style-resolver');
    catalogVersion = (await inspectCanvasPresentation(topic.topicId)).catalog.catalog_version;
    const request = topic.make('resolver-1', null);
    request.plan.canvas_style = { ...WARM };
    request.plan.issues[0].style = { kind: 'style_preset', id: 'dirty', version: 1 };
    expect((await applyOutlinePresentation(request)).status).toBe('applied');

    const binding = await regionBinding(topic.topicId);
    const resolved = await resolveCanvasStyleTokens(topic.topicId);
    expect(resolved.canvas).toEqual({ '--canvas-accent': '#ff8800', '--canvas-fs-body': '15px' });
    // 只有安全值 + 白名单里的键留下来；合并时区域压过画布
    expect(resolved.regions.get(binding.entity_id)).toEqual({ '--canvas-accent': '#123456' });
    expect({ ...resolved.canvas, ...resolved.regions.get(binding.entity_id) }).toEqual({
      '--canvas-accent': '#123456', '--canvas-fs-body': '15px',
    });

    // 清掉引用后解析结果回到空
    const clear = topic.make('resolver-2', 1);
    clear.plan.canvas_style = null;
    clear.plan.issues[0].style = null;
    expect((await applyOutlinePresentation(clear)).status).toBe('applied');
    const empty = await resolveCanvasStyleTokens(topic.topicId);
    expect(empty.canvas).toEqual({});
    expect(empty.regions.size).toBe(0);
  });
});
