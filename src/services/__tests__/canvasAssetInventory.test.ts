/**
 * canvasAssetInventory.test.ts — 「我的资产」的库口径（画布资产 V2.2 · 批 7）
 *
 * 骨架同 canvasAssetDrafts.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-列表：三类已发布资产 + 未发布草稿都在，样式预设折成一行、历史版本挂 versions；
 *   AC-改名：原地改名不产生新版本，样式预设同 id 全部版本一起改；草稿不给改名；
 *   AC-删除：三类资产一律 retired（行还在，已应用的画布照常取得到值）、草稿删行；
 *     软删掉的模板从库面板消失但「我的资产」里还在，恢复后回到库面板。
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
  deleteCanvasAsset, listCanvasAssets, renameCanvasAsset, restoreCanvasAsset,
  type AssetInventoryItem,
} from '../presentation/assetInventory';
import { listTemplates } from '../canvas/templateLibrary';

const TEMPLATE_SOURCE = "({ name: '两列', slotModel: 'list',"
  + ' layout: function () { return { placements: [], size: { w: 1, h: 1 }, extras: {} }; },'
  + " skin: function () { return ''; } })";

async function pick(key: string): Promise<AssetInventoryItem> {
  const item = (await listCanvasAssets()).find(row => row.key === key);
  if (!item) throw new Error(`找不到资产行：${key}`);
  return item;
}

beforeAll(async () => {
  const db = await getDb();
  for (const version of [1, 2]) {
    await db.execute(
      `INSERT INTO canvas_style_presets
        (id, version, name, description, tokens_json, origin, status, created_at)
       VALUES ('warm', ?, '暖色', '偏暖', ?, 'user', 'published', ?)`,
      [version, JSON.stringify({ '--canvas-accent': '#ff8800' }), version],
    );
  }
  await db.execute(
    `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version, origin)
     VALUES ('tpl-1', '两列', 'list', ?, 3, 2, 'user')`,
    [TEMPLATE_SOURCE],
  );
  await db.execute(
    `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at, version, origin)
     VALUES ('comp-1', '进度条', 120, '[]', '<div></div>', '<div></div>', 4, 1, 'user')`,
  );
  await db.execute(
    `INSERT INTO canvas_asset_drafts
      (draft_id, asset_kind, asset_id, payload_json, content_hash, status, validation_json,
       approval_token, created_at, updated_at)
     VALUES ('d-1', 'component', 'comp-2', ?, 'fnv1a32:1', 'needs_user_review', NULL, NULL, 5, 5)`,
    [JSON.stringify({ name: '雷达图', code: '<div></div>' })],
  );
  // 已发布的草稿不再单独列一行：它已经在资产那一行里了
  await db.execute(
    `INSERT INTO canvas_asset_drafts
      (draft_id, asset_kind, asset_id, payload_json, content_hash, status, validation_json,
       approval_token, created_at, updated_at)
     VALUES ('d-done', 'style_preset', 'warm', ?, 'fnv1a32:2', 'published', NULL, NULL, 6, 6)`,
    [JSON.stringify({ name: '暖色', description: '', tokens: {} })],
  );
});

describe('listCanvasAssets', () => {
  it('三类已发布资产 + 未发布草稿都在，样式预设折成一行带历史版本', async () => {
    const items = await listCanvasAssets();
    expect(items.map(row => row.key).sort()).toEqual([
      'component:comp-1', 'draft:d-1', 'style_preset:warm', 'template:tpl-1',
    ]);

    const preset = await pick('style_preset:warm');
    expect(preset).toMatchObject({ name: '暖色', version: 2, published: true, status: 'published' });
    expect(preset.versions.map(row => row.version)).toEqual([2, 1]);
    expect(preset.tokens).toEqual({ '--canvas-accent': '#ff8800' });

    // 代码资产单行版本化：没有历史行，版本号在行上
    expect(await pick('template:tpl-1')).toMatchObject({ version: 2, versions: [], published: true });

    const draft = await pick('draft:d-1');
    expect(draft).toMatchObject({
      draftId: 'd-1', kind: 'component', name: '雷达图', published: false,
      status: 'needs_user_review', version: null,
    });
  });
});

describe('renameCanvasAsset', () => {
  it('样式预设改名：同 id 全部版本一起改，版本号一个都不动', async () => {
    await renameCanvasAsset(await pick('style_preset:warm'), '  暖阳  ');
    const db = await getDb();
    const rows = await db.select<Array<{ version: number; name: string }>>(
      'SELECT version, name FROM canvas_style_presets WHERE id = ? ORDER BY version', ['warm'],
    );
    expect(rows).toEqual([{ version: 1, name: '暖阳' }, { version: 2, name: '暖阳' }]);
  });

  it('模板改名不产生新版本；空名字与草稿改名都被挡住', async () => {
    await renameCanvasAsset(await pick('template:tpl-1'), '双栏');
    expect(await pick('template:tpl-1')).toMatchObject({ name: '双栏', version: 2 });

    await expect(renameCanvasAsset(await pick('template:tpl-1'), '   ')).rejects.toThrow('名字不能为空');
    await expect(renameCanvasAsset(await pick('draft:d-1'), '别的名字'))
      .rejects.toThrow('草稿的名字跟着内容走');
  });
});

describe('deleteCanvasAsset', () => {
  it('样式预设置 retired：行还在，已套用它的画布照常取得到值', async () => {
    await deleteCanvasAsset(await pick('style_preset:warm'));
    const db = await getDb();
    const rows = await db.select<Array<{ version: number; status: string }>>(
      'SELECT version, status FROM canvas_style_presets WHERE id = ? ORDER BY version', ['warm'],
    );
    expect(rows).toEqual([{ version: 1, status: 'retired' }, { version: 2, status: 'retired' }]);
    // 列表里仍看得见，只是标成已删除
    expect(await pick('style_preset:warm')).toMatchObject({ status: 'retired', published: false });
  });

  it('模板软删：库面板里选不到了，「我的资产」里还在且能恢复', async () => {
    expect((await listTemplates()).map(row => row.id)).toContain('tpl-1');

    await deleteCanvasAsset(await pick('template:tpl-1'));
    expect(await pick('template:tpl-1')).toMatchObject({ status: 'retired', published: false });
    // 库面板 / Catalog 那条路只取在册的
    expect((await listTemplates()).map(row => row.id)).not.toContain('tpl-1');

    await restoreCanvasAsset(await pick('template:tpl-1'));
    expect(await pick('template:tpl-1')).toMatchObject({ status: 'published', published: true });
    expect((await listTemplates()).map(row => row.id)).toContain('tpl-1');
  });

  it('样式预设恢复：同 id 全部版本一起放回在册', async () => {
    await restoreCanvasAsset(await pick('style_preset:warm'));
    const db = await getDb();
    expect(await db.select(
      "SELECT version, status FROM canvas_style_presets WHERE id = 'warm' ORDER BY version",
    )).toEqual([{ version: 1, status: 'published' }, { version: 2, status: 'published' }]);
  });

  it('草稿删行，删掉就恢复不回来', async () => {
    const draft = await pick('draft:d-1');
    await expect(restoreCanvasAsset(draft)).rejects.toThrow('恢复不回来');
    await deleteCanvasAsset(draft);
    const keys = (await listCanvasAssets()).map(row => row.key);
    expect(keys).not.toContain('draft:d-1');
    expect(keys).toContain('component:comp-1');
  });
});
