/**
 * canvasAssetDrafts.test.ts — 三件资产创作工具的验收（画布资产 V2.1 批 4 + V2.2 批 5）
 *
 * 骨架同 presentationStyleApply.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链，
 * executeBatchAtomic 走同一条 db_execute_batch 的假事务。覆盖：
 *   AC-草稿：合法 payload → validated；白名单外的键 / 不安全的值 → draft + 逐条错误清单。
 *   AC-预览：token 过滤后进内存预览层不落库，同时置 needs_user_review 送审。
 *   AC-发布：首版 version=1，同 asset_id 再发一次是 2；没校验过的草稿发不出去。
 *   AC-代码资产：动态 import / 远程引用 → security；模板求值与试渲染失败 → runtime；
 *     预览置 needs_user_review。
 *   AC-审核闸门（三类资产同一道）：publish 缺 token / 假 token / 批准后被改过一律拒。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  atomic: null as null | ((statements: Array<{
    sql: string;
    params?: unknown[];
    expected_rows?: number;
  }>) => void),
}));

vi.mock('@/services/env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: { statements?: Parameters<NonNullable<typeof harness.atomic>>[0] }) => {
    if (command !== 'db_execute_batch' || !args.statements || !harness.atomic) {
      throw new Error(`unexpected invoke: ${command}`);
    }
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

import { getDb } from '../db';
import {
  inspectCanvasAssetReview,
  listDraftsForReview,
  previewCanvasAssetDraft,
  publishCanvasAsset,
  resolveDraftReview,
  upsertCanvasAssetDraft,
} from '../presentation/assetDrafts';
import { useCanvasStyleStore } from '@/stores/canvasStyleStore';

const WARM_TOKENS = { '--canvas-accent': '#ff8800', '--canvas-fs-body': '15px' };

interface DraftReply {
  draft_id: string;
  asset_id: string;
  status: string;
  content_hash: string;
  validation: {
    valid: boolean;
    issues: Array<{ path: string; code: string; kind: string; message: string }>;
    warnings?: Array<{ code: string; message: string }>;
  };
}

interface PublishReply { id: string; version: number; name: string; status: string }

const COMPONENT_CODE = `<!--@component
{"name":"进度条","height":120,"fields":[{"key":"pct","label":"百分比","default":"60"}]}
--><style>.bar{background:var(--canvas-node)}</style><div class="bar"></div>
<script>var d = window.DATA || {}; document.querySelector('.bar').textContent = d.pct;</script>`;

const TEMPLATE_CODE = `({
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

async function draftStatus(draftId: string): Promise<string | undefined> {
  const db = await getDb();
  const rows = await db.select<Array<{ status: string }>>(
    'SELECT status FROM canvas_asset_drafts WHERE draft_id = ?', [draftId],
  );
  return rows[0]?.status;
}

async function upsert(payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return await upsertCanvasAssetDraft({
    asset_kind: 'style_preset', payload, ...extra,
  }) as DraftReply;
}

async function upsertCode(
  kind: 'template' | 'component', code: string, extra: Record<string, unknown> = {},
) {
  return await upsertCanvasAssetDraft({ asset_kind: kind, payload: { code }, ...extra }) as DraftReply;
}

/** 走面板那条真路子批准一份草稿，拿回它签发的一次性凭证。 */
async function approve(draftId: string): Promise<string> {
  const { approvalToken } = await resolveDraftReview(draftId, 'approve');
  return approvalToken!;
}

/** 送审 + 批准：三类资产发布前的固定前置 */
async function submitAndApprove(draftId: string): Promise<string> {
  await previewCanvasAssetDraft({ draft_id: draftId });
  return await approve(draftId);
}

async function count(sql: string): Promise<number> {
  const db = await getDb();
  const rows = await db.select<Array<{ n: number }>>(sql);
  return Number(rows[0]?.n ?? 0);
}

async function draftToken(draftId: string): Promise<string | null | undefined> {
  const db = await getDb();
  const rows = await db.select<Array<{ approval_token: string | null }>>(
    'SELECT approval_token FROM canvas_asset_drafts WHERE draft_id = ?', [draftId],
  );
  return rows[0]?.approval_token;
}

beforeAll(async () => {
  await getDb();
});

describe('upsert_canvas_asset_draft', () => {
  it('合法 payload → validated 落库，同一个 draft_id 改到通过为止', async () => {
    const created = await upsert({ name: '暖色', description: '偏暖的阅读风格', tokens: WARM_TOKENS });
    expect(created.status).toBe('validated');
    expect(created.validation.valid).toBe(true);
    expect(created.content_hash).toMatch(/^fnv1a32:/);
    expect(await draftStatus(created.draft_id)).toBe('validated');

    const db = await getDb();
    const [row] = await db.select<Array<{ asset_kind: string; asset_id: string; payload_json: string }>>(
      'SELECT asset_kind, asset_id, payload_json FROM canvas_asset_drafts WHERE draft_id = ?',
      [created.draft_id],
    );
    expect(row.asset_kind).toBe('style_preset');
    expect(JSON.parse(row.payload_json).tokens).toEqual(WARM_TOKENS);

    // 传 draft_id = 在原地改，不新建一份
    const revised = await upsert(
      { name: '暖色 II', description: '再暖一点', tokens: { '--canvas-accent': '#ff6600' } },
      { draft_id: created.draft_id },
    );
    expect(revised.draft_id).toBe(created.draft_id);
    expect(revised.asset_id).toBe(created.asset_id);
    expect(revised.content_hash).not.toBe(created.content_hash);
    const all = await db.select<Array<{ draft_id: string }>>(
      'SELECT draft_id FROM canvas_asset_drafts WHERE draft_id = ?', [created.draft_id],
    );
    expect(all).toHaveLength(1);
  });

  it('白名单外的键、不安全的值、空名字都逐条列明，草稿留在 draft', async () => {
    const bad = await upsert({
      name: '  ',
      description: '',
      tokens: {
        '--canvas-accent': '#123456',
        '--not-a-canvas-token': '#000000',
        '--canvas-bg': 'red;} body{display:none',
        '--canvas-title': 'url(https://evil.example/x.png)',
      },
    });
    expect(bad.status).toBe('draft');
    expect(bad.validation.valid).toBe(false);
    expect(bad.validation.issues.map(issue => `${issue.path}|${issue.code}`)).toEqual([
      'payload.name|empty_name',
      'payload.tokens.--not-a-canvas-token|unknown_token',
      'payload.tokens.--canvas-bg|unsafe_value',
      'payload.tokens.--canvas-title|unsafe_value',
    ]);
    expect(await draftStatus(bad.draft_id)).toBe('draft');
  });

  it('一个变量都不覆盖也算不合格', async () => {
    const empty = await upsert({ name: '空预设', description: '什么都不改', tokens: {} });
    expect(empty.status).toBe('draft');
    expect(empty.validation.issues[0].code).toBe('empty_tokens');
  });
});

describe('preview_canvas_asset_draft', () => {
  it('校验通过 → 过滤后的 token 进内存预览层不落库，同时送审', async () => {
    useCanvasStyleStore.getState().reset();
    const draft = await upsert({
      name: '预览风格',
      description: '看一眼',
      tokens: { ...WARM_TOKENS, '--not-a-canvas-token': '#000000' },
    });
    // 夹带了一个白名单外的键 → 没过校验，先改干净再预览
    expect(draft.status).toBe('draft');

    const clean = await upsert(
      { name: '预览风格', description: '看一眼', tokens: WARM_TOKENS },
      { draft_id: draft.draft_id },
    );
    const previewed = await previewCanvasAssetDraft({ draft_id: clean.draft_id }) as {
      status: string; preview_applied: boolean; note: string;
    };
    expect(previewed.status).toBe('needs_user_review');
    expect(await draftStatus(clean.draft_id)).toBe('needs_user_review');
    expect(useCanvasStyleStore.getState().preview).toEqual({
      name: '预览风格', tokens: WARM_TOKENS,
    });
    // 没开画布也不算失败，只是如实说明
    expect(previewed.preview_applied).toBe(false);
    expect(previewed.note).toContain('打开画布');
    // 画布上看一眼 ≠ 批准：这份草稿同时进了审核队列
    expect(previewed.note).toContain('审核面板');
    const queue = await listDraftsForReview();
    expect(queue.find(item => item.draftId === clean.draft_id)).toMatchObject({
      assetKind: 'style_preset', name: '预览风格', tokens: WARM_TOKENS, code: '',
    });

    // 预览只活在内存里：库里的画布样式一行都没动
    const db = await getDb();
    const applied = await db.select<Array<{ canvas_style_json: string | null }>>(
      'SELECT canvas_style_json FROM canvas_presentations',
    );
    expect(applied).toHaveLength(0);
  });

  it('没通过校验的草稿不进预览，状态打回 draft', async () => {
    useCanvasStyleStore.getState().reset();
    const good = await upsert({ name: '先合格', description: '', tokens: WARM_TOKENS });
    await upsert(
      { name: '再变坏', description: '', tokens: { '--canvas-bg': 'red;} body{}' } },
      { draft_id: good.draft_id },
    );
    const result = await previewCanvasAssetDraft({ draft_id: good.draft_id }) as {
      status: string; preview_applied: boolean;
    };
    expect(result.status).toBe('draft');
    expect(result.preview_applied).toBe(false);
    expect(useCanvasStyleStore.getState().preview).toBeNull();
  });
});

describe('publish_canvas_asset', () => {
  it('首版 version=1，同一个 asset_id 再发一次是 2，旧版本原样留着', async () => {
    const first = await upsert({ name: '正式风格', description: '第一版', tokens: WARM_TOKENS });
    const published = await publishCanvasAsset({
      draft_id: first.draft_id, approval_token: await submitAndApprove(first.draft_id),
    }) as PublishReply;
    expect(published).toMatchObject({ id: first.asset_id, version: 1, status: 'published' });
    expect(await draftStatus(first.draft_id)).toBe('published');

    const db = await getDb();
    const [row] = await db.select<Array<{ name: string; tokens_json: string; origin: string; status: string }>>(
      'SELECT name, tokens_json, origin, status FROM canvas_style_presets WHERE id = ? AND version = 1',
      [first.asset_id],
    );
    expect(row).toMatchObject({ name: '正式风格', origin: 'user', status: 'published' });
    expect(JSON.parse(row.tokens_json)).toEqual(WARM_TOKENS);

    // 改同一个资产 = 新版本，不是改旧行
    const second = await upsert(
      { name: '正式风格', description: '第二版', tokens: { '--canvas-accent': '#00aa66' } },
      { asset_id: first.asset_id },
    );
    const again = await publishCanvasAsset({
      draft_id: second.draft_id, approval_token: await submitAndApprove(second.draft_id),
    }) as PublishReply;
    expect(again).toMatchObject({ id: first.asset_id, version: 2 });
    const versions = await db.select<Array<{ version: number; description: string }>>(
      'SELECT version, description FROM canvas_style_presets WHERE id = ? ORDER BY version',
      [first.asset_id],
    );
    expect(versions).toEqual([
      { version: 1, description: '第一版' },
      { version: 2, description: '第二版' },
    ]);
  });

  it('发布收掉预览浮条：库里有正式版本了，画布不该继续挂着临时覆盖', async () => {
    useCanvasStyleStore.getState().reset();
    const draft = await upsert({ name: '预览后发布', description: '', tokens: WARM_TOKENS });
    const token = await submitAndApprove(draft.draft_id);
    expect(useCanvasStyleStore.getState().preview).not.toBeNull();
    await publishCanvasAsset({ draft_id: draft.draft_id, approval_token: token });
    expect(useCanvasStyleStore.getState().preview).toBeNull();
  });

  it('样式预设也要用户在面板上点头：没 token 发不出去，批过才发得成', async () => {
    const draft = await upsert({ name: '要过审的风格', description: '', tokens: WARM_TOKENS });
    // 没送审就发 → 拒
    await expect(publishCanvasAsset({ draft_id: draft.draft_id }))
      .rejects.toThrow('必须带 approval_token');

    await previewCanvasAssetDraft({ draft_id: draft.draft_id });
    // 送审了但用户还没裁定 → 还是拒；自己编的 token 也不认
    await expect(publishCanvasAsset({ draft_id: draft.draft_id }))
      .rejects.toThrow('必须带 approval_token');
    await expect(publishCanvasAsset({ draft_id: draft.draft_id, approval_token: '我自己编的' }))
      .rejects.toThrow('对不上');
    const db = await getDb();
    expect(await db.select<Array<{ id: string }>>(
      'SELECT id FROM canvas_style_presets WHERE id = ?', [draft.asset_id],
    )).toHaveLength(0);

    const token = await approve(draft.draft_id);
    const published = await publishCanvasAsset({
      draft_id: draft.draft_id, approval_token: token,
    }) as PublishReply;
    expect(published).toMatchObject({ id: draft.asset_id, version: 1, status: 'published' });
    // 一份批准只兑一次
    expect(await draftToken(draft.draft_id)).toBeNull();
  });

  it('没校验过的草稿发不出去，且一行都没写进资产库', async () => {
    const bad = await upsert({ name: '', description: '', tokens: WARM_TOKENS });
    expect(bad.status).toBe('draft');
    await expect(publishCanvasAsset({ draft_id: bad.draft_id })).rejects.toThrow('还不能发布');

    const db = await getDb();
    const rows = await db.select<Array<{ id: string }>>(
      'SELECT id FROM canvas_style_presets WHERE id = ?', [bad.asset_id],
    );
    expect(rows).toHaveLength(0);
  });

  it('草稿 id 不存在 → 报错指回 upsert', async () => {
    await expect(publishCanvasAsset({ draft_id: 'nope' })).rejects.toThrow('找不到草稿');
    await expect(previewCanvasAssetDraft({ draft_id: 'nope' })).rejects.toThrow('找不到草稿');
  });
});

describe('代码资产 · 校验管线', () => {
  it('合法组件 / 模板草稿 → validated', async () => {
    const comp = await upsertCode('component', COMPONENT_CODE);
    expect(comp.status).toBe('validated');
    expect(comp.validation.issues).toEqual([]);

    const tpl = await upsertCode('template', TEMPLATE_CODE);
    expect(tpl.status).toBe('validated');

    const db = await getDb();
    const [row] = await db.select<Array<{ asset_kind: string; payload_json: string }>>(
      'SELECT asset_kind, payload_json FROM canvas_asset_drafts WHERE draft_id = ?', [comp.draft_id],
    );
    expect(row.asset_kind).toBe('component');
    expect(JSON.parse(row.payload_json).code).toBe(COMPONENT_CODE);
  });

  it('动态 import 与远程引用都判 security，一条都不放过', async () => {
    const dynamic = await upsertCode(
      'component',
      `<!--@component {"name":"外链"} --><script>import("//cdn.example.com/x.js");</script>`,
    );
    expect(dynamic.status).toBe('draft');
    expect(dynamic.validation.issues.map(item => `${item.kind}|${item.code}`))
      .toContain('security|dynamic_import');

    const remote = await upsertCode(
      'component',
      `<!--@component {"name":"抓数据"} --><script>fetch('https://api.example.com/v1/data');</script>`,
    );
    expect(remote.status).toBe('draft');
    const issue = remote.validation.issues.find(item => item.code === 'remote_ref')!;
    expect(issue.kind).toBe('security');
    expect(issue.message).toContain('https://api.example.com/v1/data');
  });

  it('说明书头缺失 → schema；模板求值失败 → runtime', async () => {
    const noManifest = await upsertCode('component', '<div>没有说明书头</div>');
    expect(noManifest.validation.issues[0]).toMatchObject({ kind: 'schema', code: 'invalid_manifest' });

    const broken = await upsertCode('template', "({ slotModel: 'list', skin: function(){ return ''; } })");
    expect(broken.status).toBe('draft');
    expect(broken.validation.issues[0]).toMatchObject({ kind: 'runtime', code: 'evaluate_failed' });
    expect(broken.validation.issues[0].message).toContain('layout');
  });

  it('求值得通但跑不起来的模板，卡在预览的试渲染上', async () => {
    const draft = await upsertCode('template', `({
      slotModel: 'list', initialSlots: [{ label: '一' }],
      layout: function () { throw new Error('布局炸了'); },
      skin: function () { return ''; }
    })`);
    expect(draft.status).toBe('validated');

    const previewed = await previewCanvasAssetDraft({ draft_id: draft.draft_id }) as {
      status: string; validation: DraftReply['validation'];
    };
    expect(previewed.status).toBe('draft');
    expect(previewed.validation.issues[0]).toMatchObject({ kind: 'runtime', code: 'render_failed' });
    expect(await draftStatus(draft.draft_id)).toBe('draft');
  });
});

describe('代码资产 · 送审与发布', () => {
  it('预览 = 试渲染冒烟 + 送审，草稿置 needs_user_review', async () => {
    const draft = await upsertCode('component', COMPONENT_CODE);
    const previewed = await previewCanvasAssetDraft({ draft_id: draft.draft_id }) as {
      status: string; message: string;
    };
    expect(previewed.status).toBe('needs_user_review');
    expect(previewed.message).toContain('inspect_canvas_asset_review');
    expect(await draftStatus(draft.draft_id)).toBe('needs_user_review');
  });

  it('没有 token / 假 token / 批准后又被改过，一律拒绝且零写入', async () => {
    const draft = await upsertCode('component', COMPONENT_CODE);
    await previewCanvasAssetDraft({ draft_id: draft.draft_id });

    await expect(publishCanvasAsset({ draft_id: draft.draft_id }))
      .rejects.toThrow('必须带 approval_token');
    await expect(publishCanvasAsset({ draft_id: draft.draft_id, approval_token: '我自己编的' }))
      .rejects.toThrow('对不上');

    // 批准之后有人直接改了草稿内容：token 还在，content_hash 已经对不上
    const token = await approve(draft.draft_id);
    const db = await getDb();
    await db.execute(
      'UPDATE canvas_asset_drafts SET payload_json = ? WHERE draft_id = ?',
      [JSON.stringify({ name: '', code: `${COMPONENT_CODE}<!-- 偷改 -->` }), draft.draft_id],
    );
    await expect(publishCanvasAsset({ draft_id: draft.draft_id, approval_token: token }))
      .rejects.toThrow('批准之后被改过');

    expect(await count('SELECT COUNT(*) AS n FROM canvas_components')).toBe(0);
  });

  it('带对的 token → 组件进库，同 asset_id 再发一次是原地 version+1', async () => {
    const first = await upsertCode('component', COMPONENT_CODE);
    const token = await submitAndApprove(first.draft_id);
    const published = await publishCanvasAsset({
      draft_id: first.draft_id, approval_token: token,
    }) as PublishReply;
    expect(published).toMatchObject({ id: first.asset_id, version: 1, name: '进度条', status: 'published' });
    expect(await draftStatus(first.draft_id)).toBe('published');
    // 一份批准只兑一次
    expect(await draftToken(first.draft_id)).toBeNull();

    const db = await getDb();
    const [row] = await db.select<Array<{
      name: string; height: number; fields_json: string; version: number; origin: string;
    }>>(
      'SELECT name, height, fields_json, version, origin FROM canvas_components WHERE id = ?',
      [first.asset_id],
    );
    expect(row).toMatchObject({ name: '进度条', height: 120, version: 1, origin: 'user' });
    expect(JSON.parse(row.fields_json)).toEqual([{ key: 'pct', label: '百分比', default: '60' }]);

    const second = await upsertCode(
      'component', COMPONENT_CODE.replace('进度条', '进度条 II'), { asset_id: first.asset_id },
    );
    const secondToken = await submitAndApprove(second.draft_id);
    const again = await publishCanvasAsset({
      draft_id: second.draft_id, approval_token: secondToken,
    }) as PublishReply;
    expect(again).toMatchObject({ id: first.asset_id, version: 2, name: '进度条 II' });
    // 代码资产是原地更新那一行，不像样式预设那样一版一行
    expect(await count('SELECT COUNT(*) AS n FROM canvas_components')).toBe(1);
  });

  it('模板发布进 canvas_templates，slot_model 从源码声明里取', async () => {
    const draft = await upsertCode('template', TEMPLATE_CODE);
    const token = await submitAndApprove(draft.draft_id);
    const published = await publishCanvasAsset({
      draft_id: draft.draft_id, approval_token: token,
    }) as PublishReply;
    expect(published).toMatchObject({ version: 1, name: '两列' });

    const db = await getDb();
    const [row] = await db.select<Array<{ slot_model: string; version: number; origin: string }>>(
      'SELECT slot_model, version, origin FROM canvas_templates WHERE id = ?', [draft.asset_id],
    );
    expect(row).toEqual({ slot_model: 'list', version: 1, origin: 'user' });
  });

  it('改一次草稿内容，之前那份批准就作废', async () => {
    const draft = await upsertCode('component', COMPONENT_CODE);
    const token = await submitAndApprove(draft.draft_id);
    await upsertCode('component', `${COMPONENT_CODE}<!-- 又改了 -->`, { draft_id: draft.draft_id });
    expect(await draftToken(draft.draft_id)).toBeNull();
    await expect(publishCanvasAsset({ draft_id: draft.draft_id, approval_token: token }))
      .rejects.toThrow('对不上');
  });
});

describe('审批闸门 · 面板裁定与 inspect_canvas_asset_review', () => {
  it('批准 → 签发一次性凭证，inspect 查得到，publish 带着它就过闸', async () => {
    const draft = await upsertCode('component', COMPONENT_CODE.replace('进度条', '待审进度条'));
    await previewCanvasAssetDraft({ draft_id: draft.draft_id });

    // 送审后、裁定前：队列里有它，inspect 说「还在等」
    const queue = await listDraftsForReview();
    expect(queue.map(item => item.draftId)).toContain(draft.draft_id);
    expect(queue.find(item => item.draftId === draft.draft_id)).toMatchObject({
      assetKind: 'component', name: '待审进度条', contentHash: draft.content_hash,
    });
    const pending = await inspectCanvasAssetReview({ draft_id: draft.draft_id }) as Record<string, unknown>;
    expect(pending).toMatchObject({ status: 'needs_user_review', has_approval_token: false });
    expect(pending.approval_token).toBeUndefined();
    expect(pending.note).toContain('还没裁定');

    const { status, approvalToken } = await resolveDraftReview(draft.draft_id, 'approve');
    // 批准不改状态：票据在手，publish 即可过闸
    expect(status).toBe('needs_user_review');
    expect(approvalToken).toMatch(/^[0-9a-f]{64}$/);
    // 已裁定的退出待审队列，面板上不再挂着
    expect((await listDraftsForReview()).map(item => item.draftId)).not.toContain(draft.draft_id);

    const approved = await inspectCanvasAssetReview({ draft_id: draft.draft_id }) as Record<string, unknown>;
    expect(approved).toMatchObject({
      status: 'needs_user_review', has_approval_token: true, approval_token: approvalToken,
      review_decision: 'approve',
    });

    const published = await publishCanvasAsset({
      draft_id: draft.draft_id, approval_token: approved.approval_token as string,
    }) as PublishReply;
    expect(published).toMatchObject({ name: '待审进度条', status: 'published' });
    // 兑现即作废
    expect(await draftToken(draft.draft_id)).toBeNull();
    const spent = await inspectCanvasAssetReview({ draft_id: draft.draft_id }) as Record<string, unknown>;
    expect(spent).toMatchObject({ status: 'published', has_approval_token: false });
    expect(spent.note).toContain('已经发布过');
  });

  it('批准之后又改了草稿 → 凭证清空，publish 被拒', async () => {
    const draft = await upsertCode('component', COMPONENT_CODE);
    const token = await submitAndApprove(draft.draft_id);
    await upsertCode('component', `${COMPONENT_CODE}<!-- 批准后又改 -->`, { draft_id: draft.draft_id });

    const after = await inspectCanvasAssetReview({ draft_id: draft.draft_id }) as Record<string, unknown>;
    expect(after).toMatchObject({ status: 'validated', has_approval_token: false });
    await expect(publishCanvasAsset({ draft_id: draft.draft_id, approval_token: token }))
      .rejects.toThrow('对不上');
  });

  it('要求修改 → 打回 draft，意见原话查得到', async () => {
    const draft = await upsertCode('template', TEMPLATE_CODE);
    await previewCanvasAssetDraft({ draft_id: draft.draft_id });
    const { status } = await resolveDraftReview(draft.draft_id, 'request_changes', '  两列太挤，改成三列  ');
    expect(status).toBe('draft');
    expect(await draftStatus(draft.draft_id)).toBe('draft');
    expect(await draftToken(draft.draft_id)).toBeNull();

    const result = await inspectCanvasAssetReview({ draft_id: draft.draft_id }) as Record<string, unknown>;
    expect(result).toMatchObject({
      status: 'draft', has_approval_token: false,
      review_decision: 'request_changes', review_note: '两列太挤，改成三列',
    });
    expect(result.note).toContain('review_note');
    expect((await listDraftsForReview()).map(item => item.draftId)).not.toContain(draft.draft_id);
  });

  it('放弃 → rejected 是终态，发不出去也不能再裁定一次', async () => {
    const draft = await upsertCode('component', COMPONENT_CODE);
    await previewCanvasAssetDraft({ draft_id: draft.draft_id });
    await resolveDraftReview(draft.draft_id, 'reject', '这个我不需要');
    expect(await draftStatus(draft.draft_id)).toBe('rejected');

    const result = await inspectCanvasAssetReview({ draft_id: draft.draft_id }) as Record<string, unknown>;
    expect(result).toMatchObject({ status: 'rejected', review_decision: 'reject', review_note: '这个我不需要' });
    expect(result.note).toContain('终态');

    await expect(publishCanvasAsset({ draft_id: draft.draft_id })).rejects.toThrow('还不能发布');
    await expect(resolveDraftReview(draft.draft_id, 'approve')).rejects.toThrow('不在待审队列');
  });

  it('没送审的草稿不能被裁定，样式预设也一样', async () => {
    const code = await upsertCode('component', COMPONENT_CODE);
    await expect(resolveDraftReview(code.draft_id, 'approve')).rejects.toThrow('不在待审队列');

    const preset = await upsert({ name: '还没送审', description: '', tokens: WARM_TOKENS });
    await expect(resolveDraftReview(preset.draft_id, 'approve')).rejects.toThrow('不在待审队列');
    const result = await inspectCanvasAssetReview({ draft_id: preset.draft_id }) as Record<string, unknown>;
    expect(result).toMatchObject({ asset_kind: 'style_preset', has_approval_token: false });
    expect(result.note).toContain('还没送审');
  });

  it('样式预设走同一条审批线：送审 → 打回 → 改完重送 → 批准', async () => {
    const preset = await upsert({ name: '待审风格', description: '看看', tokens: WARM_TOKENS });
    await previewCanvasAssetDraft({ draft_id: preset.draft_id });
    expect((await listDraftsForReview()).map(item => item.draftId)).toContain(preset.draft_id);

    await resolveDraftReview(preset.draft_id, 'request_changes', '再暖一点');
    expect(await draftStatus(preset.draft_id)).toBe('draft');
    const bounced = await inspectCanvasAssetReview({ draft_id: preset.draft_id }) as Record<string, unknown>;
    expect(bounced).toMatchObject({ review_decision: 'request_changes', review_note: '再暖一点' });

    await upsert(
      { name: '待审风格', description: '看看', tokens: { '--canvas-accent': '#ff5500' } },
      { draft_id: preset.draft_id },
    );
    const token = await submitAndApprove(preset.draft_id);
    const published = await publishCanvasAsset({
      draft_id: preset.draft_id, approval_token: token,
    }) as PublishReply;
    expect(published).toMatchObject({ name: '待审风格', status: 'published' });
  });

  it('草稿 id 不存在 → 报错指回 upsert', async () => {
    await expect(inspectCanvasAssetReview({ draft_id: '查无此稿' })).rejects.toThrow('找不到草稿');
  });
});

describe('三件工具的边界', () => {
  it('asset_kind 缺失或写错 → 明确报错，不落草稿', async () => {
    await expect(upsertCanvasAssetDraft({ payload: { name: 'x', tokens: WARM_TOKENS } }))
      .rejects.toThrow("asset_kind 只接受 'style_preset' / 'template' / 'component'");
  });

  it('同一份草稿不能中途换种类', async () => {
    const draft = await upsert({ name: '本是预设', description: '', tokens: WARM_TOKENS });
    await expect(upsertCanvasAssetDraft({
      asset_kind: 'component', draft_id: draft.draft_id, payload: { code: COMPONENT_CODE },
    })).rejects.toThrow('换种类就新建一份草稿');
  });

  it('三类资产同一道闸门：样式预设也发不出没批准的那一版', async () => {
    const draft = await upsert({ name: '照发不误', description: '', tokens: WARM_TOKENS });
    await expect(publishCanvasAsset({ draft_id: draft.draft_id }))
      .rejects.toThrow('必须带 approval_token');
  });
});

describe('内容判重（批 7）', () => {
  const UNIQUE_TOKENS = { '--canvas-accent': '#0b7285', '--canvas-fs-body': '17px' };

  it('样式预设：token 一模一样就提醒复用，名字与说明不算内容', async () => {
    const first = await upsert({ name: '青色', description: '偏冷', tokens: UNIQUE_TOKENS });
    expect(first.validation.warnings).toBeUndefined();
    const published = await publishCanvasAsset({
      draft_id: first.draft_id, approval_token: await submitAndApprove(first.draft_id),
    }) as PublishReply;

    const same = await upsert({ name: '青色（另存）', description: '换个说明', tokens: UNIQUE_TOKENS });
    expect(same.validation.valid).toBe(true);
    expect(same.validation.warnings?.[0].code).toBe('duplicate_asset');
    expect(same.validation.warnings?.[0].message)
      .toContain(`id=${published.id}, v${published.version}`);
    // 不阻断：草稿照样进 validated
    expect(same.status).toBe('validated');

    const other = await upsert({
      name: '不一样', description: '', tokens: { ...UNIQUE_TOKENS, '--canvas-fs-body': '18px' },
    });
    expect(other.validation.warnings).toBeUndefined();
  });

  it('代码资产：改缩进和换行不算换了个东西，改内容就不再命中', async () => {
    const db = await getDb();
    await db.execute(
      `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version, origin)
       VALUES ('dup-tpl', '两列', 'list', ?, 1, 3, 'user')`,
      [TEMPLATE_CODE],
    );

    const same = await upsertCode('template', `\r\n${TEMPLATE_CODE.replace(/\n/g, '\r\n')}\r\n  `);
    expect(same.validation.valid).toBe(true);
    expect(same.validation.warnings?.[0].message).toContain('id=dup-tpl, v3');

    const changed = await upsertCode('template', TEMPLATE_CODE.replace("name: '两列'", "name: '三列'"));
    expect(changed.validation.warnings).toBeUndefined();

    // 组件与模板各查各的表，不会互相命中
    const component = await upsertCode('component', COMPONENT_CODE);
    expect(component.validation.warnings).toBeUndefined();
  });
});
