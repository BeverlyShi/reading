/**
 * canvasAssetDrafts.test.ts — 三件资产创作工具的验收（画布资产 V2.1 · 批 4）
 *
 * 骨架同 presentationStyleApply.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链，
 * executeBatchAtomic 走同一条 db_execute_batch 的假事务。覆盖：
 *   AC-草稿：合法 payload → validated；白名单外的键 / 不安全的值 → draft + 逐条错误清单。
 *   AC-预览：置 previewed，token 过滤后进内存预览层，不落库。
 *   AC-发布：首版 version=1，同 asset_id 再发一次是 2；没校验过的草稿发不出去。
 *   AC-边界：asset_kind='template' 三件工具一律拒绝（代码资产 V2.2 才开放）。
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
  previewCanvasAssetDraft,
  publishCanvasAsset,
  upsertCanvasAssetDraft,
} from '../presentation/assetDrafts';
import { useCanvasStyleStore } from '@/stores/canvasStyleStore';

const WARM_TOKENS = { '--canvas-accent': '#ff8800', '--canvas-fs-body': '15px' };

interface DraftReply {
  draft_id: string;
  asset_id: string;
  status: string;
  content_hash: string;
  validation: { valid: boolean; issues: Array<{ path: string; code: string }> };
}

interface PublishReply { id: string; version: number; name: string; status: string }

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
  it('校验通过 → previewed，过滤后的 token 进内存预览层，不落库', async () => {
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
    expect(previewed.status).toBe('previewed');
    expect(await draftStatus(clean.draft_id)).toBe('previewed');
    expect(useCanvasStyleStore.getState().preview).toEqual({
      name: '预览风格', tokens: WARM_TOKENS,
    });
    // 没开画布也不算失败，只是如实说明
    expect(previewed.preview_applied).toBe(false);
    expect(previewed.note).toContain('打开画布');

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
    const published = await publishCanvasAsset({ draft_id: first.draft_id }) as PublishReply;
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
    const again = await publishCanvasAsset({ draft_id: second.draft_id }) as PublishReply;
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
    await previewCanvasAssetDraft({ draft_id: draft.draft_id });
    expect(useCanvasStyleStore.getState().preview).not.toBeNull();
    await publishCanvasAsset({ draft_id: draft.draft_id });
    expect(useCanvasStyleStore.getState().preview).toBeNull();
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

describe('V2.1 的边界', () => {
  it("asset_kind='template' / 'component' 三件工具一律拒绝", async () => {
    for (const kind of ['template', 'component']) {
      await expect(upsertCanvasAssetDraft({
        asset_kind: kind, payload: { name: '代码资产', description: '', tokens: {} },
      })).rejects.toThrow('V2.2 开放');
    }

    // 库里被手改成代码资产的草稿，preview / publish 同样挡下
    const db = await getDb();
    await db.execute(
      `INSERT INTO canvas_asset_drafts
        (draft_id, asset_kind, asset_id, payload_json, content_hash, status, validation_json,
         approval_token, created_at, updated_at)
       VALUES ('code-draft', 'template', 'tpl-1', '{}', 'h', 'validated', NULL, NULL, 1, 1)`,
    );
    await expect(previewCanvasAssetDraft({ draft_id: 'code-draft' })).rejects.toThrow('V2.2 开放');
    await expect(publishCanvasAsset({ draft_id: 'code-draft' })).rejects.toThrow('V2.2 开放');
  });

  it('asset_kind 缺失或写错 → 明确报错，不落草稿', async () => {
    await expect(upsertCanvasAssetDraft({ payload: { name: 'x', tokens: WARM_TOKENS } }))
      .rejects.toThrow("asset_kind 只接受 'style_preset'");
  });
});
