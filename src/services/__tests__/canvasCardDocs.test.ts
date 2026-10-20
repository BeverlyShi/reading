// @vitest-environment node
/**
 * canvasCardDocs.test.ts — 画布写作卡片的数据层验收（画布交互重构 · 批 1）
 *
 * 骨架同 canvasArticles.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-新建：落一行空白卡，坐标照传入，标题与正文为空。
 *   AC-范围隔离：不同 scope（book / project、不同 id）互不串场。
 *   AC-改内容：只动标题与文档 JSON，坐标不动。
 *   AC-改位置：只动坐标，内容不动（拖卡不能把在编辑器里的半句话覆盖回去）。
 *   AC-删除：硬删，读不回来。
 *   AC-收起：新建可直接收起；收起 / 钉回画布单独一条写入（带落点时坐标一起改）。
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@/platform', async importOriginal => {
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
  return {
    ...(await importOriginal<typeof import('@/platform')>()),
    openDatabase: () => FakeDb.load(),
  };
});

import { getDb } from '../db';
import {
  createCardDoc, deleteCardDoc, listCardDocs, updateCardDocCollapsed, updateCardDocContent,
  updateCardDocPosition,
} from '../canvas/cardDocs';
import type { CanvasScope } from '../canvas/types';

const PRJ: CanvasScope = { kind: 'project', id: 'prj-1' };
const BOOK: CanvasScope = { kind: 'book', id: 'bk-1' };
const DOC = JSON.stringify({
  type: 'doc',
  content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '压力三连症' }] }],
});

beforeAll(async () => {
  await getDb();
});

describe('新建卡片', () => {
  it('AC-新建：落一行空白卡，坐标照传入', async () => {
    const card = await createCardDoc({ scope: PRJ, x: 120, y: -40 });

    expect(card.title).toBe('');
    expect(card.docJson).toBe('');
    expect(card.collapsed).toBe(false);
    const rows = await listCardDocs(PRJ);
    expect(rows).toEqual([card]);
    expect(rows[0].x).toBe(120);
    expect(rows[0].y).toBe(-40);
    expect(rows[0].scope).toEqual(PRJ);
  });

  it('AC-范围隔离：不同镜头的卡片互不串场', async () => {
    const inBook = await createCardDoc({ scope: BOOK, x: 0, y: 0 });
    const inOther = await createCardDoc({ scope: { kind: 'project', id: 'prj-other' }, x: 0, y: 0 });

    const bookCards = await listCardDocs(BOOK);
    expect(bookCards.map(c => c.id)).toEqual([inBook.id]);
    const otherCards = await listCardDocs({ kind: 'project', id: 'prj-other' });
    expect(otherCards.map(c => c.id)).toEqual([inOther.id]);
    // 同 id 不同 kind 也是两个范围
    expect((await listCardDocs({ kind: 'book', id: 'prj-other' })).length).toBe(0);
  });
});

describe('收起卡片', () => {
  it('AC-新建收起：建出来就不在画布上', async () => {
    const scope: CanvasScope = { kind: 'project', id: 'prj-collapsed-new' };
    const card = await createCardDoc({ scope, x: 0, y: 0, collapsed: true });

    expect(card.collapsed).toBe(true);
    const [row] = await listCardDocs(scope);
    expect(row.collapsed).toBe(true);
  });

  it('AC-收起：只动收起位，坐标与正文不动', async () => {
    const scope: CanvasScope = { kind: 'project', id: 'prj-collapse' };
    const card = await createCardDoc({ scope, x: 80, y: 90 });
    await updateCardDocContent(card.id, '术语', DOC);

    await updateCardDocCollapsed(card.id, true);

    const [row] = await listCardDocs(scope);
    expect(row.collapsed).toBe(true);
    expect([row.x, row.y]).toEqual([80, 90]);
    expect(row.docJson).toBe(DOC);
  });

  it('AC-钉回画布：展开与落点一次写入', async () => {
    const scope: CanvasScope = { kind: 'project', id: 'prj-pin' };
    const card = await createCardDoc({ scope, x: 0, y: 0, collapsed: true });

    await updateCardDocCollapsed(card.id, false, { x: 520, y: -60 });

    const [row] = await listCardDocs(scope);
    expect(row.collapsed).toBe(false);
    expect([row.x, row.y]).toEqual([520, -60]);
  });
});

describe('改卡片', () => {
  it('AC-改内容：标题与文档 JSON 落库，坐标不动', async () => {
    const card = await createCardDoc({ scope: { kind: 'project', id: 'prj-edit' }, x: 30, y: 60 });

    await updateCardDocContent(card.id, '压力三连症', DOC);

    const [row] = await listCardDocs({ kind: 'project', id: 'prj-edit' });
    expect(row.title).toBe('压力三连症');
    expect(JSON.parse(row.docJson)).toMatchObject({ type: 'doc' });
    expect([row.x, row.y]).toEqual([30, 60]);
  });

  it('AC-改位置：只动坐标，内容一个字不动', async () => {
    const card = await createCardDoc({ scope: { kind: 'project', id: 'prj-move' }, x: 0, y: 0 });
    await updateCardDocContent(card.id, '写到一半', DOC);

    await updateCardDocPosition(card.id, 400, 250);

    const [row] = await listCardDocs({ kind: 'project', id: 'prj-move' });
    expect([row.x, row.y]).toEqual([400, 250]);
    expect(row.title).toBe('写到一半');
    expect(row.docJson).toBe(DOC);
  });
});

describe('删卡片', () => {
  it('AC-删除：硬删，读不回来，同范围其它卡不受影响', async () => {
    const scope: CanvasScope = { kind: 'project', id: 'prj-del' };
    const doomed = await createCardDoc({ scope, x: 0, y: 0 });
    const kept = await createCardDoc({ scope, x: 100, y: 0 });

    await deleteCardDoc(doomed.id);

    expect((await listCardDocs(scope)).map(c => c.id)).toEqual([kept.id]);
  });
});
