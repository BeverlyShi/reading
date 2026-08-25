import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { JsonObject, PresentOutlineRequest } from '@reading/core/presentation';
import type { OutlineOp } from '@reading/core/outline';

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
import { loadPresentationLocks, setPresentationLock } from '../presentation/locks';
import { getBuiltinTemplateRuntime } from '../presentation/catalog';
import { scopeKey } from '../canvasService';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';

const TOPIC_ID = 'presentation-topic';
const COMPONENT_ID = 'metric-component';
const CONSTRAINED_COMPONENT_ID = 'constrained-component';
let issueId = '';
let claimId = '';
let materialId = '';
let catalogVersion = 1;

async function createSimpleTopic(topicId: string) {
  const db = await getDb();
  await db.execute(
    'INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    [topicId, topicId, 1, 1],
  );
  const written = await writeOutlineRevision(db, topicId, [
    { op: 'add', parent_id: null, text: '议题', temp_id: 'issue' },
    { op: 'add', parent_id: 'issue', text: '观点', temp_id: 'claim' },
  ], '测试', 'agent');
  const issue = written.snapshot.nodes.find(node => node.text === '议题')!.id;
  const claim = written.snapshot.nodes.find(node => node.text === '观点')!.id;
  const makeRequest = (planId: string, version: number | null): PresentOutlineRequest => ({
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
        issue_id: issue,
        template: {
          asset: { kind: 'template', id: 'general', version: 1 },
          params: {}, reason: '并列', confidence: 1,
        },
        claims: [{
          claim_id: claim,
          slot_data: {},
          blocks: [{
            key: 'main', type: 'paragraph', text: '观点正文', outline_node_ids: [claim],
          }],
        }],
      }],
    },
    policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
  });
  return { db, issue, claim, makeRequest };
}

function request(planId: string, version: number | null, text: string): PresentOutlineRequest {
  return {
    schema_version: 1,
    topic_id: TOPIC_ID,
    note: '测试呈现',
    plan: {
      schema_version: 1,
      plan_id: planId,
      topic_id: TOPIC_ID,
      outline_version: 1,
      base_presentation_version: version,
      catalog_version: catalogVersion,
      issues: [{
        issue_id: issueId,
        template: {
          asset: { kind: 'template', id: 'general', version: 1 },
          params: {},
          reason: '并列观点',
          confidence: 0.9,
        },
        claims: [{
          claim_id: claimId,
          slot_data: {},
          blocks: [{
            key: 'material-main',
            type: 'paragraph',
            text,
            outline_node_ids: [materialId],
          }],
        }],
      }],
    },
    policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
  };
}

beforeAll(async () => {
  const db = await getDb();
  await db.execute(
    'INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    [TOPIC_ID, '呈现测试', 1, 1],
  );
  const componentSource = `<!--@component
  {"name":"指标卡","description":"展示一个数值指标","accepted_material_kinds":["metric"],
   "use_when":["材料含明确数值"],"avoid_when":["没有数值"],
   "input_schema":{"type":"object","properties":{"value":{"type":"number"}},"required":["value"],"additionalProperties":false},
   "examples":[{"description":"人数","data":{"value":12}}],"fallback_renderer":"paragraph"}
  --><div>metric</div>`;
  await db.execute(
    `INSERT INTO canvas_components
      (id, name, height, fields_json, body, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [COMPONENT_ID, '指标卡', 160, '[]', '<div>metric</div>', componentSource, 1],
  );
  const constrainedSource = `<!--@component
  {"name":"约束组件","description":"展示同单位数值集合",
   "accepted_material_kinds":["metric"],"use_when":["多个同单位数值"],
   "avoid_when":["没有可比数值"],"input_schema":{"type":"object"},
   "constraints":{"min_items":2,"max_items":3,"requires_numeric_values":true,"requires_comparable_units":true},
   "examples":[{"description":"重量","data":{"items":[{"value":1,"unit":"kg"},{"value":2,"unit":"kg"}]}}],
   "fallback_renderer":"table"}
  --><div>values</div>`;
  await db.execute(
    `INSERT INTO canvas_components
      (id, name, height, fields_json, body, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [CONSTRAINED_COMPONENT_ID, '约束组件', 160, '[]', '<div>values</div>', constrainedSource, 1],
  );
  const ops: OutlineOp[] = [
    { op: 'add', parent_id: null, text: '核心议题', temp_id: 'issue' },
    { op: 'add', parent_id: 'issue', text: '核心观点', temp_id: 'claim' },
    { op: 'add', parent_id: 'claim', text: '材料原文', temp_id: 'material' },
  ];
  const written = await writeOutlineRevision(db, TOPIC_ID, ops, '测试', 'agent');
  issueId = written.snapshot.nodes.find(node => node.text === '核心议题')!.id;
  claimId = written.snapshot.nodes.find(node => node.text === '核心观点')!.id;
  materialId = written.snapshot.nodes.find(node => node.text === '材料原文')!.id;
  catalogVersion = (await inspectCanvasPresentation(TOPIC_ID)).catalog.catalog_version;
});

describe('outline presentation atomic apply', () => {
  it('引用、资产、Schema 或材料覆盖不合法时 rejected 且零写入', async () => {
    const cases: Array<{ value: PresentOutlineRequest; code: string }> = [];

    const invalidIssue = request('invalid-issue', null, '正文');
    invalidIssue.plan.issues[0].issue_id = 'missing-issue';
    cases.push({ value: invalidIssue, code: 'invalid_issue_ref' });

    const missingIssue = request('missing-issue', null, '正文');
    missingIssue.plan.issues = [];
    cases.push({ value: missingIssue, code: 'missing_issue' });

    const missingClaim = request('missing-claim', null, '正文');
    missingClaim.plan.issues[0].claims = [];
    cases.push({ value: missingClaim, code: 'missing_claim' });

    const invalidParams = request('invalid-params', null, '正文');
    invalidParams.plan.issues[0].template.params = { direction: 'diagonal' };
    cases.push({ value: invalidParams, code: 'invalid_template_params' });

    const invalidTemplate = request('invalid-template', null, '正文');
    invalidTemplate.plan.issues[0].template.asset.version = 99;
    cases.push({ value: invalidTemplate, code: 'unknown_template' });

    const invalidSource = request('invalid-source', null, '正文');
    invalidSource.plan.issues[0].claims[0].blocks[0].outline_node_ids = ['missing-material'];
    cases.push({ value: invalidSource, code: 'invalid_block_source' });

    const invalidComponent = request('invalid-component', null, '正文');
    invalidComponent.plan.issues[0].claims[0].blocks = [{
      key: 'metric', type: 'component', outline_node_ids: [materialId],
      component: { kind: 'component', id: COMPONENT_ID, version: 1 },
      data: { value: 'not-a-number' }, reason: '指标材料',
    }];
    cases.push({ value: invalidComponent, code: 'invalid_component_data' });

    const invalidComponentVersion = request('invalid-component-version', null, '正文');
    invalidComponentVersion.plan.issues[0].claims[0].blocks = [{
      key: 'metric', type: 'component', outline_node_ids: [materialId],
      component: { kind: 'component', id: COMPONENT_ID, version: 99 },
      data: { value: 12 }, reason: '指标材料',
    }];
    cases.push({ value: invalidComponentVersion, code: 'unknown_component' });

    const uncovered = request('uncovered', null, '正文');
    uncovered.plan.issues[0].claims[0].blocks = [];
    cases.push({ value: uncovered, code: 'uncovered_material' });

    const constrained = (
      planId: string,
      data: JsonObject,
      code: string,
    ) => {
      const value = request(planId, null, '正文');
      value.plan.issues[0].claims[0].blocks = [{
        key: 'constrained', type: 'component', outline_node_ids: [materialId],
        component: { kind: 'component', id: CONSTRAINED_COMPONENT_ID, version: 1 },
        data, reason: '约束校验',
      }];
      cases.push({ value, code });
    };
    constrained('component-min-items', {
      items: [{ value: 1, unit: 'kg' }],
    }, 'component_min_items');
    constrained('component-max-items', {
      items: [
        { value: 1, unit: 'kg' }, { value: 2, unit: 'kg' },
        { value: 3, unit: 'kg' }, { value: 4, unit: 'kg' },
      ],
    }, 'component_max_items');
    constrained('component-numeric', {
      items: [{ unit: 'kg' }, { unit: 'kg' }],
    }, 'component_numeric_values');
    constrained('component-units', {
      items: [{ value: 1, unit: 'kg' }, { value: 2, unit: 'lb' }],
    }, 'component_units_mismatch');
    constrained('component-items-undetermined', {
      left: [{ value: 1, unit: 'kg' }], right: [{ value: 2, unit: 'kg' }],
    }, 'component_items_undetermined');

    for (const testCase of cases) {
      const writes = harness.atomicCalls;
      const result = await applyOutlinePresentation(testCase.value);
      expect(result.status).toBe('rejected');
      expect(result.errors.some(item => item.code === testCase.code && item.path.startsWith('$'))).toBe(true);
      expect(harness.atomicCalls).toBe(writes);
    }

    const staleCatalogRequest = request('stale-catalog', null, '正文');
    const db = await getDb();
    const original = await db.select<Array<{ source: string }>>(
      'SELECT source FROM canvas_components WHERE id = ?', [COMPONENT_ID],
    );
    await db.execute(
      `INSERT INTO canvas_components
        (id, name, height, fields_json, body, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['metric-component-2', '指标卡 2', 160, '[]', '<div>metric</div>', original[0].source, 2],
    );
    const staleResult = await applyOutlinePresentation(staleCatalogRequest);
    expect(staleResult.status).toBe('rejected');
    expect(staleResult.errors.some(item => item.code === 'catalog_version_conflict')).toBe(true);
    catalogVersion = (await inspectCanvasPresentation(TOPIC_ID)).catalog.catalog_version;
  });

  it('首次/增量应用保留用户块；冲突零写入，keep_user 将删除标记为 suppressed，且同 plan 幂等', async () => {
    const empty = await inspectCanvasPresentation(TOPIC_ID);
    expect(empty.state.is_empty).toBe(true);

    const first = await applyOutlinePresentation(request('plan-1', null, 'AI 初稿'));
    expect(first.status).toBe('applied');
    expect(first.presentation_version).toBe(1);

    const db = await getDb();
    expect(await db.select(
      'SELECT last_note FROM canvas_presentations WHERE topic_id = ?', [TOPIC_ID],
    )).toEqual([{ last_note: '测试呈现' }]);
    const reusedPlan = request('plan-1', null, '被篡改的同 ID 内容');
    const writesBeforeReuse = harness.atomicCalls;
    const reused = await applyOutlinePresentation(reusedPlan);
    expect(reused.status).toBe('rejected');
    expect(reused.errors.some(item => item.code === 'plan_id_reused')).toBe(true);
    expect(harness.atomicCalls).toBe(writesBeforeReuse);
    const cards = await db.select<Array<{ id: string; doc_json: string }>>(
      "SELECT id, doc_json FROM canvas_cards WHERE scope_kind = 'project'",
    );
    const document = JSON.parse(cards[0].doc_json) as {
      content: Array<{ attrs?: { presentationBlockId?: string }; content?: Array<{ text?: string }> }>;
    };
    document.content.push({ content: [{ text: '用户自由内容' }] });
    await db.execute('UPDATE canvas_cards SET doc_json = ? WHERE id = ?', [JSON.stringify(document), cards[0].id]);

    const second = await applyOutlinePresentation(request('plan-2', 1, 'AI 增量稿'));
    expect(second.status).toBe('applied');
    const afterSecond = await db.select<Array<{ doc_json: string }>>(
      'SELECT doc_json FROM canvas_cards WHERE id = ?', [cards[0].id],
    );
    expect(afterSecond[0].doc_json).toContain('用户自由内容');
    expect(afterSecond[0].doc_json).toContain('AI 增量稿');

    const edited = JSON.parse(afterSecond[0].doc_json) as typeof document;
    const generated = edited.content.find(node => node.attrs?.presentationBlockId);
    generated!.content = [{ text: '用户改写生成块' }];
    await db.execute('UPDATE canvas_cards SET doc_json = ? WHERE id = ?', [JSON.stringify(edited), cards[0].id]);
    const writesBeforeConflict = harness.atomicCalls;
    const conflicted = await applyOutlinePresentation(request('plan-3', 2, 'AI 再次更新'));
    expect(conflicted.status).toBe('needs_decision');
    expect(conflicted.conflicts.some(conflict => conflict.conflict_kind === 'content')).toBe(true);
    expect(harness.atomicCalls).toBe(writesBeforeConflict);

    edited.content = edited.content.filter(node => !node.attrs?.presentationBlockId);
    await db.execute('UPDATE canvas_cards SET doc_json = ? WHERE id = ?', [JSON.stringify(edited), cards[0].id]);
    const suppressedConflict = await applyOutlinePresentation(request('plan-3', 2, 'AI 再次更新'));
    const keepSuppressed = request('plan-3', 2, 'AI 再次更新');
    keepSuppressed.policy.conflict_resolutions = suppressedConflict.conflicts.map(conflict => ({
      conflict_id: conflict.conflict_id,
      resolution: 'keep_user',
    }));
    const kept = await applyOutlinePresentation(keepSuppressed);
    expect(kept.status).toBe('applied');
    const inspected = await inspectCanvasPresentation(TOPIC_ID);
    expect(inspected.state.blocks[0].content_mode).toBe('suppressed');
    const modes = await db.select<Array<{ content_mode: string }>>(
      "SELECT content_mode FROM canvas_presentation_bindings WHERE entity_type = 'block'",
    );
    expect(modes[0].content_mode).toBe('suppressed');
    expect((await applyOutlinePresentation(keepSuppressed)).presentation_version).toBe(3);

    const removeBlock = request('plan-4', 3, '不再呈现');
    removeBlock.plan.issues[0].claims[0].blocks = [];
    const removeBlockConflict = await applyOutlinePresentation(removeBlock);
    expect(removeBlockConflict.status).toBe('needs_decision');
    removeBlock.policy.conflict_resolutions = removeBlockConflict.conflicts.map(conflict => ({
      conflict_id: conflict.conflict_id,
      resolution: 'keep_user',
    }));
    expect((await applyOutlinePresentation(removeBlock)).presentation_version).toBe(4);

    await writeOutlineRevision(db, TOPIC_ID, [
      { op: 'remove', node_id: issueId },
    ], '删除大纲议题', 'agent');
    // 整主题重写当场就把指向已删节点的绑定清干净了（commands/presentationCleanup.ts），
    // 所以这次空方案没有可退休的托管对象：卡片和区域原样留在画布上，降级成普通卡片/区域。
    expect(await db.select<unknown[]>('SELECT entity_id FROM canvas_presentation_bindings')).toHaveLength(0);
    const retireAll = request('plan-5', 4, '不再呈现');
    retireAll.plan.outline_version = 2;
    retireAll.plan.issues = [];
    const retired = await applyOutlinePresentation(retireAll);
    expect(retired.status).toBe('applied');
    expect(retired.removed).toEqual([]);
    const remainingCards = await db.select<Array<{ doc_json: string }>>('SELECT doc_json FROM canvas_cards');
    expect(remainingCards).toHaveLength(1);
    expect(remainingCards[0].doc_json).toContain('用户自由内容');
    expect(await db.select<unknown[]>('SELECT id FROM canvas_regions')).toHaveLength(1);

    await writeOutlineRevision(db, TOPIC_ID, [
      { op: 'add', parent_id: null, text: '新议题' },
    ], '大纲更新', 'agent');
    const writesBeforeStaleReplay = harness.atomicCalls;
    const staleReplay = await applyOutlinePresentation(retireAll);
    expect(staleReplay.status).toBe('rejected');
    expect(staleReplay.errors.some(item => item.code === 'outline_version_conflict')).toBe(true);
    expect(harness.atomicCalls).toBe(writesBeforeStaleReplay);
  });

  it('大纲节点被整份删掉时绑定当场清空，画布上的卡片与区域原样保留', async () => {
    const topicId = 'presentation-pure-ai';
    const db = await getDb();
    await db.execute(
      'INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [topicId, '纯 AI 生命周期', 1, 1],
    );
    const written = await writeOutlineRevision(db, topicId, [
      { op: 'add', parent_id: null, text: '议题', temp_id: 'issue' },
      { op: 'add', parent_id: 'issue', text: '观点', temp_id: 'claim' },
    ], '测试', 'agent');
    const issue = written.snapshot.nodes.find(node => node.text === '议题')!.id;
    const claim = written.snapshot.nodes.find(node => node.text === '观点')!.id;
    const initial: PresentOutlineRequest = {
      schema_version: 1, topic_id: topicId, note: '创建',
      plan: {
        schema_version: 1, plan_id: 'pure-plan-1', topic_id: topicId,
        outline_version: 1, base_presentation_version: null, catalog_version: catalogVersion,
        issues: [{
          issue_id: issue,
          template: {
            asset: { kind: 'template', id: 'general', version: 1 },
            params: {}, reason: '普通并列', confidence: 1,
          },
          claims: [{ claim_id: claim, slot_data: {}, blocks: [] }],
        }],
      },
      policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
    };
    expect((await applyOutlinePresentation(initial)).status).toBe('applied');
    await writeOutlineRevision(db, topicId, [
      { op: 'remove', node_id: issue },
    ], '删除议题', 'agent');
    const retire: PresentOutlineRequest = {
      ...initial,
      note: '移除',
      plan: {
        ...initial.plan,
        plan_id: 'pure-plan-2',
        outline_version: 2,
        base_presentation_version: 1,
        issues: [],
      },
    };
    // 大纲一删，绑定就跟着重写那一批走了；卡片是用户内容，画布上原样留着
    expect(await db.select<unknown[]>(
      'SELECT entity_id FROM canvas_presentation_bindings WHERE topic_id = ?',
      [topicId],
    )).toHaveLength(0);
    const result = await applyOutlinePresentation(retire);
    expect(result.conflicts).toEqual([]);
    expect(result.status).toBe('applied');
    expect(result.removed).toEqual([]);
    expect(await db.select<unknown[]>(
      "SELECT id FROM canvas_cards WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = ?)",
      [topicId],
    )).toHaveLength(1);
  });

  it('区域呈现、区域布局、卡片标题和卡片布局可独立裁定', async () => {
    const { db, claim, makeRequest } = await createSimpleTopic('presentation-aspects');
    expect((await applyOutlinePresentation(makeRequest('aspects-1', null))).status).toBe('applied');
    const [region] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM canvas_regions WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = 'presentation-aspects')",
    );
    const [card] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM canvas_cards WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = 'presentation-aspects')",
    );
    await db.execute(
      'UPDATE canvas_regions SET name = ?, slots_json = ? WHERE id = ?',
      ['用户区域名', '[]', region.id],
    );
    await db.execute('UPDATE canvas_cards SET title = ?, x = ? WHERE id = ?', ['用户标题', 321, card.id]);

    const next = makeRequest('aspects-2', 1);
    const conflict = await applyOutlinePresentation(next);
    expect(conflict.status).toBe('needs_decision');
    next.policy.conflict_resolutions = conflict.conflicts.map(row => {
      if (row.target_path === `cards.${claim}.title`) return {
        conflict_id: row.conflict_id, resolution: 'manual_merge' as const, merged_value: '合并标题',
      };
      return {
        conflict_id: row.conflict_id,
        resolution: row.target_path.endsWith('.presentation')
          || row.target_path === `cards.${claim}.layout`
          ? 'keep_user' as const : 'accept_ai' as const,
      };
    });
    expect((await applyOutlinePresentation(next)).status).toBe('applied');
    expect(await db.select(
      'SELECT name, slots_json FROM canvas_regions WHERE id = ?', [region.id],
    )).toEqual([{ name: '用户区域名', slots_json: '[]' }]);
    expect(await db.select(
      'SELECT title, x FROM canvas_cards WHERE id = ?', [card.id],
    )).toEqual([{ title: '合并标题', x: 321 }]);
  });

  it('内容 keep_user 与块呈现 accept_ai 独立生效', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-block-aspects');
    expect((await applyOutlinePresentation(makeRequest('block-aspects-1', null))).status).toBe('applied');
    const [card] = await db.select<Array<{ id: string; doc_json: string }>>(
      "SELECT id, doc_json FROM canvas_cards WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = 'presentation-block-aspects')",
    );
    const document = JSON.parse(card.doc_json) as {
      content: Array<{ type: string; content?: Array<{ text?: string }> }>;
    };
    document.content[0].content = [{ text: '用户保留正文' }];
    await db.execute('UPDATE canvas_cards SET doc_json = ? WHERE id = ?', [JSON.stringify(document), card.id]);
    const next = makeRequest('block-aspects-2', 1);
    next.plan.issues[0].claims[0].blocks[0] = {
      key: 'main', type: 'heading2', text: 'AI 新正文',
      outline_node_ids: [next.plan.issues[0].claims[0].claim_id],
    };
    const conflict = await applyOutlinePresentation(next);
    expect(conflict.status).toBe('needs_decision');
    next.policy.conflict_resolutions = conflict.conflicts.map(row => ({
      conflict_id: row.conflict_id,
      resolution: row.target_path.endsWith('.content') ? 'keep_user' : 'accept_ai',
    }));
    expect((await applyOutlinePresentation(next)).status).toBe('applied');
    const [saved] = await db.select<Array<{ doc_json: string }>>(
      'SELECT doc_json FROM canvas_cards WHERE id = ?', [card.id],
    );
    const savedDocument = JSON.parse(saved.doc_json) as typeof document;
    expect(savedDocument.content[0].type).toBe('heading');
    expect(savedDocument.content[0].content?.[0].text).toBe('用户保留正文');
  });

  it('component_data 的 manual_merge 写入实际值和新基线', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-component-aspect');
    const first = makeRequest('component-aspect-1', null);
    first.plan.issues[0].claims[0].blocks = [{
      key: 'main', type: 'component',
      component: { kind: 'component', id: COMPONENT_ID, version: 1 },
      data: { value: 12 }, reason: '指标',
      outline_node_ids: [first.plan.issues[0].claims[0].claim_id],
    }];
    expect((await applyOutlinePresentation(first)).status).toBe('applied');
    const [card] = await db.select<Array<{ id: string; doc_json: string }>>(
      "SELECT id, doc_json FROM canvas_cards WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = 'presentation-component-aspect')",
    );
    const document = JSON.parse(card.doc_json) as {
      content: Array<{ attrs?: { data?: { value: number } } }>;
    };
    document.content[0].attrs!.data = { value: 13 };
    await db.execute('UPDATE canvas_cards SET doc_json = ? WHERE id = ?', [JSON.stringify(document), card.id]);
    const next = makeRequest('component-aspect-2', 1);
    next.plan.issues[0].claims[0].blocks = [{
      key: 'main', type: 'component',
      component: { kind: 'component', id: COMPONENT_ID, version: 1 },
      data: { value: 14 }, reason: '指标',
      outline_node_ids: [next.plan.issues[0].claims[0].claim_id],
    }];
    const conflict = await applyOutlinePresentation(next);
    const dataConflict = conflict.conflicts.find(row => row.target_path.endsWith('.component_data'))!;
    next.policy.conflict_resolutions = conflict.conflicts.map(row => row === dataConflict ? {
      conflict_id: row.conflict_id, resolution: 'manual_merge', merged_value: { value: 15 },
    } : { conflict_id: row.conflict_id, resolution: 'accept_ai' });
    expect((await applyOutlinePresentation(next)).status).toBe('applied');
    const [saved] = await db.select<Array<{ doc_json: string }>>(
      'SELECT doc_json FROM canvas_cards WHERE id = ?', [card.id],
    );
    expect(JSON.parse(saved.doc_json).content[0].attrs.data).toEqual({ value: 15 });
    expect(await db.select(
      `SELECT last_ai_value_json FROM canvas_presentation_aspects
       WHERE entity_id = (SELECT entity_id FROM canvas_presentation_bindings
         WHERE entity_type = 'block' AND parent_entity_id = ?)
         AND aspect = 'component_data'`, [card.id],
    )).toEqual([{ last_ai_value_json: '{"value":15}' }]);
  });

  it('卡片呈现锁拦截结构变化，accept_ai 后仍锁定且文字更新不误命中', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-parent-lock');
    expect((await applyOutlinePresentation(makeRequest('parent-lock-1', null))).status).toBe('applied');
    const [project] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM projects WHERE source_topic_id = 'presentation-parent-lock'",
    );
    const scope = { kind: 'project', id: project.id } as const;
    const card = (await loadPresentationLocks(scope)).find(row => row.entityType === 'card')!;
    await setPresentationLock({
      scope, entityType: 'card', entityId: card.entityId,
      aspect: 'presentation', expectedLocked: false, locked: true,
    });

    const structural = makeRequest('parent-lock-2', 1);
    structural.plan.issues[0].claims[0].blocks[0] = {
      key: 'main', type: 'heading2', text: '结构变化',
      outline_node_ids: [structural.plan.issues[0].claims[0].claim_id],
    };
    const conflict = await applyOutlinePresentation(structural);
    expect(conflict.status).toBe('needs_decision');
    expect(conflict.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ conflict_kind: 'locked', target_path: expect.stringMatching(/\.presentation$/) }),
    ]));
    structural.policy.conflict_resolutions = conflict.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai',
    }));
    expect((await applyOutlinePresentation(structural)).status).toBe('applied');
    expect((await loadPresentationLocks(scope)).find(row => row.entityId === card.entityId)?.presentation).toBe(true);

    const keepStructure = makeRequest('parent-lock-3', 2);
    keepStructure.plan.issues[0].claims[0].blocks[0] = {
      key: 'main', type: 'blockquote', text: '不要切换成引用', source_label: '',
      source_chunk_id: null,
      outline_node_ids: [keepStructure.plan.issues[0].claims[0].claim_id],
    };
    const keepConflict = await applyOutlinePresentation(keepStructure);
    keepStructure.policy.conflict_resolutions = keepConflict.conflicts.map(row => ({
      conflict_id: row.conflict_id,
      resolution: row.target_path.startsWith('cards.') && row.target_path.endsWith('.presentation')
        ? 'keep_user' : 'accept_ai',
    }));
    expect((await applyOutlinePresentation(keepStructure)).status).toBe('applied');
    const [keptCard] = await db.select<Array<{ doc_json: string }>>(
      'SELECT doc_json FROM canvas_cards WHERE id = ?', [card.entityId],
    );
    expect(JSON.parse(keptCard.doc_json).content[0].type).toBe('heading');

    const textOnly = makeRequest('parent-lock-4', 3);
    textOnly.plan.issues[0].claims[0].blocks[0] = {
      key: 'main', type: 'heading2', text: '只更新正文文字',
      outline_node_ids: [textOnly.plan.issues[0].claims[0].claim_id],
    };
    const result = await applyOutlinePresentation(textOnly);
    expect(result.status).toBe('applied');
    expect(result.conflicts).toEqual([]);
  });

  it('locked 冲突不接受 preauthorized_overwrites 放行，逐条裁定仍可用', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-lock-preauth');
    expect((await applyOutlinePresentation(makeRequest('lock-preauth-1', null))).status).toBe('applied');
    const [project] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM projects WHERE source_topic_id = 'presentation-lock-preauth'",
    );
    const scope = { kind: 'project', id: project.id } as const;
    const card = (await loadPresentationLocks(scope)).find(row => row.entityType === 'card')!;
    await setPresentationLock({
      scope, entityType: 'card', entityId: card.entityId,
      aspect: 'presentation', expectedLocked: false, locked: true,
    });

    const structural = makeRequest('lock-preauth-2', 1);
    structural.plan.issues[0].claims[0].blocks[0] = {
      key: 'main', type: 'heading2', text: '结构变化',
      outline_node_ids: [structural.plan.issues[0].claims[0].claim_id],
    };
    const blocked = await applyOutlinePresentation(structural);
    expect(blocked.status).toBe('needs_decision');
    expect(blocked.conflicts.some(row => row.conflict_kind === 'locked')).toBe(true);

    const preauth = makeRequest('lock-preauth-3', 1);
    preauth.plan.issues[0].claims[0].blocks[0] = {
      key: 'main', type: 'heading2', text: '结构变化',
      outline_node_ids: [preauth.plan.issues[0].claims[0].claim_id],
    };
    preauth.policy.preauthorized_overwrites = blocked.conflicts.map(row => ({
      target_path: row.target_path, reason: '预授权尝试绕锁',
    }));
    const bypass = await applyOutlinePresentation(preauth);
    expect(bypass.status).toBe('needs_decision');
    expect(bypass.conflicts.length).toBeGreaterThan(0);
    expect(bypass.conflicts.every(row => row.conflict_kind === 'locked')).toBe(true);
    expect((await loadPresentationLocks(scope)).find(row => row.entityId === card.entityId)?.presentation).toBe(true);
    const [untouched] = await db.select<Array<{ doc_json: string }>>(
      'SELECT doc_json FROM canvas_cards WHERE id = ?', [card.entityId],
    );
    expect(JSON.parse(untouched.doc_json).content[0].type).toBe('paragraph');

    preauth.policy.conflict_resolutions = bypass.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai',
    }));
    expect((await applyOutlinePresentation(preauth)).status).toBe('applied');
    expect((await loadPresentationLocks(scope)).find(row => row.entityId === card.entityId)?.presentation).toBe(true);
  });

  it('区域布局/呈现锁与卡片布局锁分别生成 locked 冲突且批准后不解锁', async () => {
    const topicId = 'presentation-layout-locks';
    const db = await getDb();
    await db.execute(
      'INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)',
      [topicId, '布局锁'],
    );
    const written = await writeOutlineRevision(db, topicId, [
      { op: 'add', parent_id: null, text: '议题', temp_id: 'issue' },
      { op: 'add', parent_id: 'issue', text: '观点 A', temp_id: 'a' },
      { op: 'add', parent_id: 'issue', text: '观点 B', temp_id: 'b' },
    ], '测试', 'agent');
    const issue = written.snapshot.nodes.find(node => node.text === '议题')!.id;
    const claims = written.snapshot.nodes.filter(node => node.kind === 'claim');
    const make = (planId: string, version: number | null, comparison: boolean): PresentOutlineRequest => ({
      schema_version: 1, topic_id: topicId, note: planId,
      plan: {
        schema_version: 1, plan_id: planId, topic_id: topicId,
        outline_version: 1, base_presentation_version: version, catalog_version: catalogVersion,
        issues: [{
          issue_id: issue,
          template: comparison ? {
            asset: { kind: 'template', id: 'comparison', version: 1 },
            params: { axis_label: '组别' }, reason: '比较', confidence: 1,
          } : {
            asset: { kind: 'template', id: 'general', version: 1 },
            params: {}, reason: '并列', confidence: 1,
          },
          claims: claims.map((claim, index) => {
            const slotData: Record<string, string> = {};
            if (comparison) slotData.comparison_group = index === 0 ? 'A' : 'B';
            return { claim_id: claim.id, slot_data: slotData, blocks: [] };
          }),
        }],
      },
      policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
    });
    expect((await applyOutlinePresentation(make('layout-lock-1', null, false))).status).toBe('applied');
    const [project] = await db.select<Array<{ id: string }>>(
      'SELECT id FROM projects WHERE source_topic_id = ?', [topicId],
    );
    const scope = { kind: 'project', id: project.id } as const;
    const locks = await loadPresentationLocks(scope);
    const region = locks.find(row => row.entityType === 'region')!;
    const card = locks.find(row => row.entityType === 'card')!;
    for (const input of [
      { entityType: 'region' as const, entityId: region.entityId, aspect: 'layout' as const },
      { entityType: 'region' as const, entityId: region.entityId, aspect: 'presentation' as const },
      { entityType: 'card' as const, entityId: card.entityId, aspect: 'layout' as const },
    ]) await setPresentationLock({ scope, ...input, expectedLocked: false, locked: true });

    const next = make('layout-lock-2', 1, true);
    const conflict = await applyOutlinePresentation(next);
    const lockedPaths = conflict.conflicts
      .filter(row => row.conflict_kind === 'locked').map(row => row.target_path);
    expect(lockedPaths).toEqual(expect.arrayContaining([
      expect.stringMatching(/^regions\..*\.layout$/),
      expect.stringMatching(/^regions\..*\.presentation$/),
      expect.stringMatching(/^cards\..*\.layout$/),
    ]));
    next.policy.conflict_resolutions = conflict.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai',
    }));
    expect((await applyOutlinePresentation(next)).status).toBe('applied');
    const after = await loadPresentationLocks(scope);
    expect(after.find(row => row.entityId === region.entityId)).toMatchObject({
      layout: true, presentation: true,
    });
    expect(after.find(row => row.entityId === card.entityId)?.layout).toBe(true);
  });

  it('物理删除托管卡片后 keep_user 持久 tombstone，accept_ai 才重建', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-tombstone');
    expect((await applyOutlinePresentation(makeRequest('tombstone-1', null))).status).toBe('applied');
    const [card] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM canvas_cards WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = 'presentation-tombstone')",
    );
    await db.execute('DELETE FROM canvas_cards WHERE id = ?', [card.id]);

    const keep = makeRequest('tombstone-2', 1);
    const firstConflict = await applyOutlinePresentation(keep);
    expect(firstConflict.status).toBe('needs_decision');
    expect(firstConflict.conflicts.some(row => row.target_path.endsWith('.lifecycle'))).toBe(true);
    keep.policy.conflict_resolutions = firstConflict.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'keep_user',
    }));
    expect((await applyOutlinePresentation(keep)).status).toBe('applied');
    expect(await db.select('SELECT id FROM canvas_cards WHERE id = ?', [card.id])).toEqual([]);
    expect(await db.select(
      "SELECT locked, last_ai_value_json FROM canvas_presentation_aspects WHERE entity_id = ? AND aspect = 'lifecycle'",
      [card.id],
    )).toEqual([{ locked: 1, last_ai_value_json: '"deleted"' }]);

    const revive = makeRequest('tombstone-3', 2);
    const secondConflict = await applyOutlinePresentation(revive);
    expect(secondConflict.status).toBe('needs_decision');
    revive.policy.conflict_resolutions = secondConflict.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai',
    }));
    expect((await applyOutlinePresentation(revive)).status).toBe('applied');
    expect(await db.select('SELECT id FROM canvas_cards WHERE id = ?', [card.id])).toEqual([{ id: card.id }]);

    const [region] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM canvas_regions WHERE scope_id IN (SELECT id FROM projects WHERE source_topic_id = 'presentation-tombstone')",
    );
    await db.execute('DELETE FROM canvas_regions WHERE id = ?', [region.id]);
    const keepRegion = makeRequest('tombstone-4', 3);
    const regionConflict = await applyOutlinePresentation(keepRegion);
    expect(regionConflict.status).toBe('needs_decision');
    expect(regionConflict.conflicts.some(row =>
      row.target_path.startsWith('regions.') && row.target_path.endsWith('.lifecycle'))).toBe(true);
    keepRegion.policy.conflict_resolutions = regionConflict.conflicts.map(row => ({
      conflict_id: row.conflict_id,
      resolution: row.target_path.endsWith('.lifecycle') ? 'keep_user' : 'accept_ai',
    }));
    expect((await applyOutlinePresentation(keepRegion)).status).toBe('applied');
    expect(await db.select('SELECT id FROM canvas_regions WHERE id = ?', [region.id])).toEqual([]);

    const reviveRegion = makeRequest('tombstone-5', 4);
    const reviveRegionConflict = await applyOutlinePresentation(reviveRegion);
    reviveRegion.policy.conflict_resolutions = reviveRegionConflict.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'accept_ai',
    }));
    expect((await applyOutlinePresentation(reviveRegion)).status).toBe('applied');
    expect(await db.select('SELECT id FROM canvas_regions WHERE id = ?', [region.id])).toEqual([{ id: region.id }]);
  });

  it('应用成功后刷新当前已加载的卡片和区域 scope', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-refresh');
    expect((await applyOutlinePresentation(makeRequest('refresh-1', null))).status).toBe('applied');
    const [project] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM projects WHERE source_topic_id = 'presentation-refresh'",
    );
    const scope = { kind: 'project', id: project.id } as const;
    const key = scopeKey(scope);
    const originalCardState = useCanvasCardStore.getState();
    const originalRegionState = useCanvasRegionStore.getState();
    const loadCards = vi.fn().mockResolvedValue(undefined);
    const loadRegions = vi.fn().mockResolvedValue(undefined);
    useCanvasCardStore.setState({ loadedScopeKey: key, loadCards });
    useCanvasRegionStore.setState({ loadedScopeKey: key, loadRegions });
    try {
      expect((await applyOutlinePresentation(makeRequest('refresh-2', 1))).status).toBe('applied');
      expect(loadCards).toHaveBeenCalledWith(scope);
      expect(loadRegions).toHaveBeenCalledWith(scope);
    } finally {
      useCanvasCardStore.setState({
        loadedScopeKey: originalCardState.loadedScopeKey,
        loadCards: originalCardState.loadCards,
      });
      useCanvasRegionStore.setState({
        loadedScopeKey: originalRegionState.loadedScopeKey,
        loadRegions: originalRegionState.loadRegions,
      });
    }
  });

  it('锁服务只修改托管实体既有基线，并用 expectedLocked 做 CAS', async () => {
    const { db, makeRequest } = await createSimpleTopic('presentation-lock-service');
    expect((await applyOutlinePresentation(makeRequest('lock-service-1', null))).status).toBe('applied');
    const [project] = await db.select<Array<{ id: string }>>(
      "SELECT id FROM projects WHERE source_topic_id = 'presentation-lock-service'",
    );
    const scope = { kind: 'project', id: project.id } as const;
    const locks = await loadPresentationLocks(scope);
    const card = locks.find(row => row.entityType === 'card')!;
    expect(card).toMatchObject({ layout: false, presentation: false });
    const [before] = await db.select<Array<{
      last_ai_hash: string; last_ai_value_json: string;
    }>>(
      `SELECT last_ai_hash, last_ai_value_json FROM canvas_presentation_aspects
       WHERE entity_type = 'card' AND entity_id = ? AND aspect = 'layout'`, [card.entityId],
    );
    await setPresentationLock({
      scope, entityType: 'card', entityId: card.entityId,
      aspect: 'layout', expectedLocked: false, locked: true,
    });
    expect((await loadPresentationLocks(scope)).find(row => row.entityId === card.entityId)?.layout).toBe(true);
    expect((await inspectCanvasPresentation('presentation-lock-service')).state.cards
      .find(row => row.card_id === card.entityId)?.layout_state.locked).toBe(true);
    expect(await db.select(
      `SELECT last_ai_hash, last_ai_value_json FROM canvas_presentation_aspects
       WHERE entity_type = 'card' AND entity_id = ? AND aspect = 'layout'`, [card.entityId],
    )).toEqual([before]);
    await expect(setPresentationLock({
      scope, entityType: 'card', entityId: card.entityId,
      aspect: 'layout', expectedLocked: false, locked: false,
    })).rejects.toThrow();

    await db.execute(
      `INSERT INTO canvas_cards
       (id, scope_kind, scope_id, x, y, title, doc_json, collapsed, created_at, updated_at)
       VALUES ('free-card', 'project', ?, 0, 0, '', '', 0, 1, 1)`, [project.id],
    );
    await expect(setPresentationLock({
      scope, entityType: 'card', entityId: 'free-card',
      aspect: 'layout', expectedLocked: false, locked: true,
    })).rejects.toThrow();
    expect(await loadPresentationLocks({ kind: 'book', id: 'book' })).toEqual([]);
  });

  it('v90 旧映射只接管当前项目；精确旧投影可迁移，用户改写需裁定且不覆盖', async () => {
    const exact = await createSimpleTopic('presentation-legacy-exact');
    const modified = await createSimpleTopic('presentation-legacy-modified');
    const runtime = getBuiltinTemplateRuntime('general')!;
    for (const [index, scenario] of [exact, modified].entries()) {
      const projectId = `legacy-project-${index}`;
      const regionId = `legacy-region-${index}`;
      const cardId = `legacy-card-${index}`;
      const doc = index === 0
        ? '{"type":"doc","content":[{"type":"paragraph"}]}'
        : '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"用户旧正文"}]}]}';
      await scenario.db.execute(
        `INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at)
         VALUES (?, ?, ?, 0, 1, 1)`, [projectId, '旧项目', scenario.makeRequest('', null).topic_id],
      );
      await scenario.db.execute(
        `INSERT INTO canvas_regions
         (id, scope_kind, scope_id, name, slot_model, source, x, y, params_json, slots_json,
          rows, cols, created_at, updated_at)
         VALUES (?, 'project', ?, '议题', 'list', ?, 0, 0, '{}', ?, 1, 1, 1, 1)`,
        [regionId, projectId, runtime.source, JSON.stringify([{
          id: scenario.claim, label: '', data: {}, cardId,
        }])],
      );
      await scenario.db.execute(
        `INSERT INTO canvas_cards
         (id, scope_kind, scope_id, x, y, title, doc_json, collapsed, created_at, updated_at)
         VALUES (?, 'project', ?, 0, 0, '观点', ?, 0, 1, 1)`, [cardId, projectId, doc],
      );
      await scenario.db.execute(
        'UPDATE outline_nodes SET canvas_region_id = ? WHERE id = ?', [regionId, scenario.issue],
      );
      await scenario.db.execute(
        'UPDATE outline_nodes SET canvas_card_id = ? WHERE id = ?', [cardId, scenario.claim],
      );
    }

    const adopted = await applyOutlinePresentation(exact.makeRequest('legacy-exact-1', null));
    expect(adopted.conflicts).toEqual([]);
    expect(adopted.status).toBe('applied');
    expect(await exact.db.select(
      "SELECT id FROM canvas_cards WHERE scope_id = 'legacy-project-0'",
    )).toEqual([{ id: 'legacy-card-0' }]);
    const adoptedDoc = await exact.db.select<Array<{ doc_json: string }>>(
      "SELECT doc_json FROM canvas_cards WHERE id = 'legacy-card-0'",
    );
    expect(adoptedDoc[0].doc_json).toContain('presentationBlockId');

    const pending = modified.makeRequest('legacy-modified-1', null);
    const writes = harness.atomicCalls;
    const conflict = await applyOutlinePresentation(pending);
    expect(conflict.status).toBe('needs_decision');
    expect(conflict.conflicts.some(row => row.target_path.endsWith('.migration'))).toBe(true);
    expect(harness.atomicCalls).toBe(writes);
    pending.policy.conflict_resolutions = conflict.conflicts.map(row => ({
      conflict_id: row.conflict_id, resolution: 'keep_user',
    }));
    expect((await applyOutlinePresentation(pending)).status).toBe('applied');
    const kept = await modified.db.select<Array<{ doc_json: string }>>(
      "SELECT doc_json FROM canvas_cards WHERE id = 'legacy-card-1'",
    );
    expect(kept[0].doc_json).toContain('用户旧正文');
    expect(kept[0].doc_json).not.toContain('presentationBlockId');
    expect(await modified.db.select(
      "SELECT entity_id FROM canvas_presentation_bindings WHERE entity_type = 'card' AND entity_id = 'legacy-card-1'",
    )).toEqual([]);
  });

  it('应用前清掉上一份大纲留下的孤儿绑定，卡片本身不动', async () => {
    const topicId = 'presentation-orphan';
    const { db, makeRequest } = await createSimpleTopic(topicId);
    // 上一版大纲被整份重写后留下的残迹：绑定指着早已不存在的节点，卡片却还在画布上
    await db.execute(
      `INSERT INTO canvas_cards (id, scope_kind, scope_id, title, doc_json, created_at, updated_at)
       VALUES ('orphan-card', 'project', 'orphan-project', '旧卡', '{}', 1, 1)`,
    );
    await db.execute(
      `INSERT INTO canvas_presentation_bindings
        (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
         plan_block_key, content_mode, last_outline_version, created_at, updated_at)
       VALUES (?, 'card', 'orphan-card', 'orphan-region', '["gone-claim"]', NULL, NULL, 1, 1, 1)`,
      [topicId],
    );
    await db.execute(
      `INSERT INTO canvas_presentation_bindings
        (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
         plan_block_key, content_mode, last_outline_version, created_at, updated_at)
       VALUES (?, 'block', 'orphan-block', 'orphan-card', '[]', 'main', 'auto', 1, 1, 1)`,
      [topicId],
    );
    await db.execute(
      `INSERT INTO canvas_presentation_aspects
        (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
       VALUES ('card', 'orphan-card', 'title', 1, 'h', '"旧卡"', 1)`,
    );

    expect((await applyOutlinePresentation(makeRequest('orphan-1', null))).status).toBe('applied');

    expect(await db.select(
      "SELECT entity_id FROM canvas_presentation_bindings WHERE entity_id LIKE 'orphan-%'",
    )).toEqual([]);
    expect(await db.select(
      "SELECT entity_id FROM canvas_presentation_aspects WHERE entity_id = 'orphan-card'",
    )).toEqual([]);
    expect(await db.select("SELECT title FROM canvas_cards WHERE id = 'orphan-card'"))
      .toEqual([{ title: '旧卡' }]);
  });
});
