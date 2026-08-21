/**
 * canvas/cardDocs.ts — 画布写作卡片（canvas_cards / v83）读写。
 *
 * 卡片是画布上的一张固定尺寸白卡，内部是 Notion 式文档流；本层只管它的四件事：
 * 在哪（x/y）、叫什么（title）、写了什么（docJson = TipTap 文档 JSON 原文）、什么时候动过。
 * 文档 JSON 在这一层只搬运不解析——它的结构属于编辑器，服务层过早固化只会绑死编辑器演进。
 *
 * 命名用 CardDoc 而非 Card：画布里「卡片」一词已被结论卡 / 内容卡（CanvasNode、cardExpanded）
 * 占用，两者不是一回事，名字上先分开，免得后续重构时混着读。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import type { CanvasScope } from './types';

/** 画布写作卡片（v83）。docJson 为空串 = 还没写，渲染侧按空文档降级。 */
export interface CardDoc {
  id: string;
  scope: CanvasScope;
  x: number;
  y: number;
  title: string;
  /** TipTap editor.getJSON() 的序列化原文；'' = 空白卡。 */
  docJson: string;
  createdAt: number;
  updatedAt: number;
}

interface CardDocRow {
  id: string; scope_kind: string; scope_id: string;
  x: number; y: number; title: string; doc_json: string;
  created_at: number; updated_at: number;
}

const toCardDoc = (r: CardDocRow): CardDoc => ({
  id: r.id,
  // 脏值一律回落 book（同 mappers 的容错纪律）：范围读不出来的卡片不该把整块画布带崩
  scope: { kind: r.scope_kind === 'project' ? 'project' : 'book', id: r.scope_id },
  x: r.x,
  y: r.y,
  title: r.title,
  docJson: r.doc_json,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** 取某范围的全部卡片（created_at 升序 = 先建的排前面）。非 Tauri → 空。 */
export async function listCardDocs(scope: CanvasScope): Promise<CardDoc[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<CardDocRow[]>(
    'SELECT * FROM canvas_cards WHERE scope_kind = ? AND scope_id = ? ORDER BY created_at',
    [scope.kind, scope.id],
  );
  return rows.map(toCardDoc);
}

/**
 * 在画布某个落点新建一张空白卡。标题与正文都是空的——双击空白建卡是「先有地方写，再想写什么」，
 * 不给默认标题（占位文案由 UI 层的 placeholder 承担，不落库）。
 * 非 Tauri 环境不落库，但仍返回同形状的内存对象供调用方走完流程（同 beginArticleWrite 口径）。
 */
export async function createCardDoc(input: { scope: CanvasScope; x: number; y: number }): Promise<CardDoc> {
  const now = Date.now();
  const card: CardDoc = {
    id: crypto.randomUUID(),
    scope: input.scope,
    x: input.x,
    y: input.y,
    title: '',
    docJson: '',
    createdAt: now,
    updatedAt: now,
  };
  if (!isTauri()) return card;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [card.id, card.scope.kind, card.scope.id, card.x, card.y, card.title, card.docJson, card.createdAt, card.updatedAt],
  );
  return card;
}

/** 写作途中的防抖落库：只动标题 / 正文 / updated_at，位置与身份一概不碰。 */
export async function updateCardDocContent(id: string, title: string, docJson: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_cards SET title = ?, doc_json = ?, updated_at = ? WHERE id = ?',
    [title, docJson, Date.now(), id],
  );
}

/** 拖卡头松手后落位置。与内容分开写：拖动不该把在编辑器里的半句话顺手覆盖回去。 */
export async function updateCardDocPosition(id: string, x: number, y: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_cards SET x = ?, y = ?, updated_at = ? WHERE id = ?', [x, y, Date.now(), id],
  );
}

/** 硬删一张卡（卡头删除入口，二次确认在 UI 层）。 */
export async function deleteCardDoc(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, 'DELETE FROM canvas_cards WHERE id = ?', [id]);
}
