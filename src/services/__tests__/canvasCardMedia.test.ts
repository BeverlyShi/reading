/**
 * canvasCardMedia.test.ts — 写作卡片媒体登记与回收的验收（写作卡片内嵌媒体块 · 批 1）
 *
 * 骨架同 canvasCardDocs.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链；Rust 命令与
 * 文件对话框用 mock 替身（拷文件这件事在 Rust 侧自己有单测）。覆盖：
 *   AC-类型表：kindOfExt / mimeOfExt 的白名单与拒绝。
 *   AC-扫正文：collectMediaIds 嵌套、无媒体、坏值。
 *   AC-导入：落一行登记，字段照 Rust 返回；文件名取 basename。
 *   AC-取消：选择器返回 null → 不落行。
 *   AC-去重：Rust 报 duplicate → 复用该卡里同 hash 的旧行，不落新行。
 *   AC-回滚：登记 INSERT 失败 → 调 remove_card_media_file 删掉刚拷进来的文件。
 *   AC-宽限：正文里删掉的块，超过 10 分钟才回收；新块一律不动。
 *   AC-孤儿：卡已删的登记行被扫掉，活着的卡不受牵连。
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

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

/** 文件对话框：每个用例自己设下一次返回什么 */
let nextPick: string | null = null;
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: async () => nextPick,
}));

/** Rust 命令替身：import 的返回值由用例摆好，remove 记账 */
let nextImport: { hash: string; size: number; ext: string; duplicate: boolean } = {
  hash: 'h-default', size: 10, ext: 'png', duplicate: false,
};
const removed: Array<{ mediaId: string; ext: string }> = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'import_card_media') return nextImport;
    if (cmd === 'remove_card_media_file') {
      removed.push(args as unknown as { mediaId: string; ext: string });
      return undefined;
    }
    return undefined;
  },
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));

import { getDb } from '../db';
import {
  collectMediaIds, gcCardMedia, gcOrphanCardMedia, kindOfExt, listCardMedia, mimeOfExt,
  pickAndImportCardMedia,
} from '../canvas/cardMedia';

const HOUR = 60 * 60 * 1000;

async function seedMedia(over: Partial<{
  id: string; cardId: string; hash: string; kind: string; ext: string; createdAt: number;
}> = {}) {
  const row = {
    id: 'm-seed', cardId: 'card-1', hash: 'h-seed', kind: 'image', ext: 'png',
    createdAt: Date.now(), ...over,
  };
  const db = await getDb();
  await db.execute(
    `INSERT INTO canvas_card_media (id, card_id, hash, kind, ext, mime, file_name, size, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.cardId, row.hash, row.kind, row.ext, '', '', 0, row.createdAt],
  );
  return row;
}

beforeAll(async () => {
  await getDb();
});

beforeEach(async () => {
  const db = await getDb();
  await db.execute('DELETE FROM canvas_card_media');
  await db.execute('DELETE FROM canvas_cards');
  removed.length = 0;
  nextPick = null;
});

describe('扩展名白名单', () => {
  it('AC-类型表：认识的归类、认不出的返回 null', () => {
    expect(kindOfExt('PNG')).toBe('image');
    expect(kindOfExt('.Mp4')).toBe('video');
    expect(kindOfExt('m4a')).toBe('audio');
    expect(kindOfExt('mkv')).toBeNull();
    expect(kindOfExt('')).toBeNull();
  });

  it('AC-MIME：常见格式给准值，认不出给空串（交给浏览器嗅探）', () => {
    expect(mimeOfExt('jpg')).toBe('image/jpeg');
    expect(mimeOfExt('MOV')).toBe('video/quicktime');
    expect(mimeOfExt('svg')).toBe('image/svg+xml');
    expect(mimeOfExt('mkv')).toBe('');
  });
});

describe('扫正文里的媒体块', () => {
  it('AC-扫正文：嵌套结构里的 mediaBlock 都收得到', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '开头' }] },
        { type: 'mediaBlock', attrs: { mediaId: 'm-1', kind: 'image', ext: 'png' } },
        {
          type: 'blockquote',
          content: [{ type: 'mediaBlock', attrs: { mediaId: 'm-2', kind: 'audio', ext: 'mp3' } }],
        },
        // 同一个 id 出现两次只算一个
        { type: 'mediaBlock', attrs: { mediaId: 'm-1', kind: 'image', ext: 'png' } },
      ],
    };
    expect(collectMediaIds(doc)).toEqual(new Set(['m-1', 'm-2']));
    // 落库的是字符串原文，也要能扫
    expect(collectMediaIds(JSON.stringify(doc))).toEqual(new Set(['m-1', 'm-2']));
  });

  it('AC-无媒体与坏值：一律空集，不抛', () => {
    expect(collectMediaIds({ type: 'doc', content: [{ type: 'paragraph' }] }).size).toBe(0);
    expect(collectMediaIds('').size).toBe(0);
    expect(collectMediaIds('{ 不是 JSON').size).toBe(0);
    expect(collectMediaIds(null).size).toBe(0);
    expect(collectMediaIds(undefined).size).toBe(0);
    // 有块但 attrs 缺 mediaId / 类型不对 → 不收
    expect(collectMediaIds({ content: [{ type: 'mediaBlock', attrs: { mediaId: 42 } }] }).size).toBe(0);
    expect(collectMediaIds({ content: [{ type: 'mediaBlock' }] }).size).toBe(0);
  });
});

describe('导入媒体', () => {
  it('AC-导入：落一行登记，字段照 Rust 返回，文件名取 basename', async () => {
    nextPick = '/Users/me/图库/风景.PNG';
    nextImport = { hash: 'h-new', size: 2048, ext: 'png', duplicate: false };

    const row = await pickAndImportCardMedia('card-1', 'image');

    expect(row).toMatchObject({
      cardId: 'card-1', hash: 'h-new', kind: 'image', ext: 'png',
      mime: 'image/png', fileName: '风景.PNG', size: 2048,
    });
    const rows = await listCardMedia('card-1');
    expect(rows).toEqual([row]);
    expect(removed).toEqual([]);
  });

  it('AC-取消：选择器什么都没选 → 返回 null，不落行', async () => {
    nextPick = null;

    expect(await pickAndImportCardMedia('card-1', 'image')).toBeNull();
    expect(await listCardMedia('card-1')).toEqual([]);
  });

  it('AC-去重：Rust 报 duplicate → 复用该卡的旧行，不落新行', async () => {
    const seed = await seedMedia({ id: 'm-old', hash: 'h-dup', ext: 'jpg' });
    nextPick = '/tmp/另存一份.jpg';
    nextImport = { hash: 'h-dup', size: 999, ext: 'jpg', duplicate: true };

    const row = await pickAndImportCardMedia('card-1', 'image');

    expect(row?.id).toBe(seed.id);
    expect((await listCardMedia('card-1')).map(r => r.id)).toEqual(['m-old']);
  });

  it('AC-回滚：登记 INSERT 失败 → 删掉刚拷进来的文件并把错抛出去', async () => {
    // 同卡同 hash 触发 UNIQUE(card_id, hash)：登记写不进去
    await seedMedia({ id: 'm-old', hash: 'h-clash', ext: 'png' });
    nextPick = '/tmp/x.png';
    nextImport = { hash: 'h-clash', size: 10, ext: 'png', duplicate: false };

    await expect(pickAndImportCardMedia('card-1', 'image')).rejects.toThrow();

    expect(removed).toHaveLength(1);
    expect(removed[0].ext).toBe('png');
    expect((await listCardMedia('card-1')).map(r => r.id)).toEqual(['m-old']);
  });
});

describe('回收', () => {
  it('AC-宽限：正文里删掉的块超过 10 分钟才回收，新块一动不动', async () => {
    const stale = await seedMedia({ id: 'm-stale', hash: 'h1', createdAt: Date.now() - HOUR });
    await seedMedia({ id: 'm-live', hash: 'h2', createdAt: Date.now() - HOUR });
    await seedMedia({ id: 'm-fresh', hash: 'h3', createdAt: Date.now() });

    const n = await gcCardMedia('card-1', new Set(['m-live']));

    expect(n).toBe(1);
    expect((await listCardMedia('card-1')).map(r => r.id).sort()).toEqual(['m-fresh', 'm-live']);
    expect(removed).toEqual([{ mediaId: stale.id, ext: 'png' }]);
  });

  it('AC-隔卡：只回收本卡的行，别的卡不受影响', async () => {
    await seedMedia({ id: 'm-other', cardId: 'card-2', hash: 'h1', createdAt: Date.now() - HOUR });

    expect(await gcCardMedia('card-1', new Set())).toBe(0);
    expect((await listCardMedia('card-2')).map(r => r.id)).toEqual(['m-other']);
  });

  it('AC-孤儿：卡已删的登记行被扫掉，活着的卡不受牵连', async () => {
    const db = await getDb();
    const now = Date.now();
    await db.execute(
      `INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['card-1', 'project', 'prj-1', 0, 0, '', '', now, now],
    );
    await seedMedia({ id: 'm-kept', cardId: 'card-1', hash: 'h1' });
    await seedMedia({ id: 'm-orphan', cardId: 'card-gone', hash: 'h2', ext: 'mp3' });

    const n = await gcOrphanCardMedia();

    expect(n).toBe(1);
    expect((await listCardMedia('card-1')).map(r => r.id)).toEqual(['m-kept']);
    expect(await listCardMedia('card-gone')).toEqual([]);
    expect(removed).toEqual([{ mediaId: 'm-orphan', ext: 'mp3' }]);
  });
});
