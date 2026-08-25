/**
 * canvas/cardDocs.ts — 画布写作卡片（canvas_cards / v83）读写。
 *
 * 卡片是画布上的一张固定尺寸白卡，内部是 Notion 式文档流；本层只管它的四件事：
 * 在哪（x/y）、叫什么（title）、写了什么（docJson = TipTap 文档 JSON 原文）、什么时候动过。
 * 文档 JSON 在这一层只搬运不解析——它的结构属于编辑器，服务层过早固化只会绑死编辑器演进。
 *
 * 命名用 CardDoc 而非 Card：起名时画布里「卡片」一词还被老结论卡占用（该系统已于 2026-08-23
 * 退役），名字沿用不改，避免无谓的改名噪音。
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
  /** 收起（v89）：不在画布上长节点，只能从引用它的卡里点开。x/y 保留旧值不清。 */
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
}

interface CardDocRow {
  id: string; scope_kind: string; scope_id: string;
  x: number; y: number; title: string; doc_json: string;
  collapsed: number;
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
  collapsed: r.collapsed === 1,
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
export async function createCardDoc(
  input: { scope: CanvasScope; x: number; y: number; collapsed?: boolean },
): Promise<CardDoc> {
  const now = Date.now();
  const card: CardDoc = {
    id: crypto.randomUUID(),
    scope: input.scope,
    x: input.x,
    y: input.y,
    title: '',
    docJson: '',
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: now,
  };
  await insertCardRow(card);
  return card;
}

/**
 * 按原样重新落一张卡（撤销删除专用，见 canvas/batchDelete）：id、正文、坐标、时间戳一个不变。
 * 与 createCardDoc 共用同一条 INSERT——撤销恢复出来的卡必须和原来那张一模一样，不能是「新建了一张像它的卡」。
 */
export async function restoreCardDoc(card: CardDoc): Promise<void> {
  await insertCardRow(card);
}

async function insertCardRow(card: CardDoc): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, collapsed, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      card.id, card.scope.kind, card.scope.id, card.x, card.y, card.title, card.docJson,
      card.collapsed ? 1 : 0, card.createdAt, card.updatedAt,
    ],
  );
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

/**
 * 收起 / 钉回画布。给了 pos 就连坐标一起写：钉回画布是「在这个位置重新出现」，落位与状态
 * 得是一次写入，分两条 UPDATE 会出现「已展开但还在旧坐标」的中间帧。
 */
export async function updateCardDocCollapsed(
  id: string, collapsed: boolean, pos?: { x: number; y: number },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const sql = pos
    ? 'UPDATE canvas_cards SET collapsed = ?, x = ?, y = ?, updated_at = ? WHERE id = ?'
    : 'UPDATE canvas_cards SET collapsed = ?, updated_at = ? WHERE id = ?';
  const params = pos
    ? [collapsed ? 1 : 0, pos.x, pos.y, Date.now(), id]
    : [collapsed ? 1 : 0, Date.now(), id];
  await execWithRetry(db, sql, params);
}

/** 硬删一张卡（删除入口不弹二次确认，撤销靠 canvas/batchDelete 的快照）。 */
export async function deleteCardDoc(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, 'DELETE FROM canvas_cards WHERE id = ?', [id]);
}
