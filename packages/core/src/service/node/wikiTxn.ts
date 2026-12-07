/**
 * wiki 写入事务的执行器（任务 14）：把 core/wikiWrite 规划出的 WikiTxn 经意图日志执行。
 * 提交点之前的操作都能撤销（建 / 改 / 删页面带原文、挪动能挪回、SQL 带反向语句）；提交点之后是收尾（删整个文件夹、
 * 删原文、删书、左栏顺序、地图坐标、git 提交），幂等，失败下次启动补完。
 *
 * 每一步的 do 都先看盘上现状再动手：恢复时重做一步，或者这一步其实已经做过，都不会做两遍、也不会盖掉别人的内容。
 * 写页面撞写（盘上已不是规划时读到的那版）：soft 的跳过这页，否则整批回滚、抛 WikiConflictError。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { deleteBookWithDegrade, deleteTopicWithDegrade } from '../../commands/index.js';
import type { SqlExecutor } from '../../db/types.js';
import {
  docToTreeOrder,
  parseTreeOrderDoc,
  rekeyOrder,
  removeFromOrder,
  serializeTreeOrderDoc,
  treeOrderRel,
  treeOrderToDoc,
  type TreeOrder,
} from '../../topicTreeOrder.js';
import {
  noteSelfWrite,
  removeBookText,
  safeJoin,
  topicNativeRel,
  wikiCanonicalRoot,
  wikiCommit,
  wikiEnsureDir,
  wikiMove,
  wikiReadFile,
  wikiRemoveDir,
  wikiWriteFile,
} from '../../wiki/index.js';
import {
  MAP_GROUPS_KEY,
  MAP_LAYOUT_V4_KEY,
  MAP_LAYOUT_V5_KEY,
  relMapOf,
  remapKnowledgeGroups,
  remapKnowledgeLayouts,
  remapMapLayouts,
} from '../../wikiWrite/mapRemap.js';
import type { RelMove, TxnStatement, WikiOp, WikiTxn } from '../../wikiWrite/txn.js';
import type { AtomicStep, IntentLog } from './intentLog.js';
import type { Repository } from './repository.js';

export const WIKI_TXN_OP = 'wiki.txn';

/** 撞写：盘上的页已经不是规划时读到的那版（别人刚写过） */
export class WikiConflictError extends Error {
  constructor(readonly rel: string) {
    super(`${rel} changed on disk`);
    this.name = 'WikiConflictError';
  }
}

export interface WikiTxnDeps {
  repo: Pick<Repository, 'executeBatch' | 'db' | 'exclusive'>;
  /** 收尾改了设置行（地图坐标）：发 setting 变更 */
  onSettings?: (keys: string[]) => void;
  /** 真删一本书之后（库行已删）：数据目录里的派生文件等（测试不给） */
  afterDeleteBook?: (bookId: string) => Promise<void>;
}

// ── 盘上现状 ───────────────────────────────────────────────────────────────

async function readOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await wikiReadFile(root, rel);
  } catch {
    return null;
  }
}

async function present(abs: string): Promise<boolean> {
  try {
    await fs.lstat(abs);
    return true;
  } catch {
    return false;
  }
}

/** 一个 rel（文件、文件夹，主题的逻辑 .md 连同原生 JSON）在盘上有没有 */
async function relExists(root: string, rel: string): Promise<boolean> {
  if (await present(await safeJoin(root, rel, false))) return true;
  const native = topicNativeRel(rel);
  return !!native && (await present(await safeJoin(root, native, false)));
}

/** 删一个逻辑页面（.md 与主题原生 JSON 都删），不提交 git；不存在不算错 */
async function removePage(root: string, rel: string): Promise<void> {
  const targets = [await safeJoin(root, rel, false)];
  const native = topicNativeRel(rel);
  if (native) targets.push(await safeJoin(root, native, false));
  for (const abs of targets) {
    noteSelfWrite(abs);
    await fs.rm(abs, { force: true });
  }
}

async function writeFresh(root: string, rel: string, content: string): Promise<void> {
  const at = rel.lastIndexOf('/');
  if (at > 0) await wikiEnsureDir(root, rel.slice(0, at));
  await wikiWriteFile(root, rel, content, false);
}

// ── 收尾 ───────────────────────────────────────────────────────────────────

const topicOf = (rel: string) => rel.split('/')[0];

/** 左栏手排顺序（口径同界面 rekeyTreeOrder / forgetTreeOrder）：整个主题文件夹挪 / 删时顺序文件跟着文件夹走 */
async function applyTreeOrder(root: string, moves: readonly RelMove[], removed: readonly string[]): Promise<void> {
  const inner = moves.filter(m => m.from !== m.to && m.from.includes('/') && m.to.includes('/'));
  const gone = removed.filter(rel => rel.includes('/'));
  const topics = [...new Set([...inner.flatMap(m => [topicOf(m.from), topicOf(m.to)]), ...gone.map(topicOf)])]
    .filter(topic => !!treeOrderRel(topic));
  if (topics.length === 0) return;
  const before = new Map<string, TreeOrder>();
  const merged = new Map<string, readonly string[]>();
  for (const topic of topics) {
    const order = docToTreeOrder(topic, parseTreeOrderDoc(await readOrNull(root, treeOrderRel(topic)!)));
    before.set(topic, order);
    for (const [dir, names] of order) merged.set(dir, names);
  }
  let next: TreeOrder = merged;
  if (inner.length) next = rekeyOrder(next, inner);
  if (gone.length) next = removeFromOrder(next, gone);
  if (next === merged) return;
  for (const topic of topics) {
    const text = serializeTreeOrderDoc(treeOrderToDoc(topic, next));
    const prev = serializeTreeOrderDoc(treeOrderToDoc(topic, before.get(topic)!));
    if (text === prev) continue;
    // 主题文件夹已经不在（整个删掉了）：没有地方放
    if (!(await relExists(root, topic))) continue;
    await wikiWriteFile(root, treeOrderRel(topic)!, text, false);
  }
}

function parseJsonRecord(text: string | undefined): Record<string, never> | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, never>) : null;
  } catch {
    return null;
  }
}

/** 地图坐标与分组（三行设置）跟着改键；改了哪几行返回哪几行 */
async function applyMapRemap(db: SqlExecutor, root: string, moves: readonly RelMove[], removed: readonly string[]): Promise<string[]> {
  const map = relMapOf(moves, removed);
  const keys = [MAP_LAYOUT_V5_KEY, MAP_LAYOUT_V4_KEY, MAP_GROUPS_KEY];
  const rows = await db.select<Array<{ key: string; value: string }>>(
    `SELECT key, value FROM settings WHERE key IN (${keys.map(() => '?').join(', ')})`,
    keys,
  );
  const changed: string[] = [];
  for (const row of rows) {
    const store = parseJsonRecord(row.value);
    if (!store) continue;
    const next = row.key === MAP_LAYOUT_V5_KEY
      ? remapMapLayouts(store, root, map)
      : row.key === MAP_LAYOUT_V4_KEY
        ? remapKnowledgeLayouts(store, root, map)
        : remapKnowledgeGroups(store, root, map);
    if (next === store) continue;
    await db.execute('UPDATE settings SET value = ? WHERE key = ?', [JSON.stringify(next), row.key]);
    changed.push(row.key);
  }
  return changed;
}

/** 书从库里真删：级联删表与全文检索行、订阅条目解绑、给助手读的文字版 */
async function deleteBook(deps: WikiTxnDeps, root: string, bookId: string): Promise<void> {
  const db = deps.repo.db;
  const exists = await db.select<Array<{ id: string }>>('SELECT id FROM books WHERE id = ?', [bookId]);
  if (exists.length > 0) await deps.repo.exclusive(ex => deleteBookWithDegrade(ex, bookId));
  // 这两句不看书在不在、每次都跑：崩在删书之后、这两句之前，恢复重做时书已经没了，也得把全文检索行与收录标记清掉（幂等）
  await db.execute('DELETE FROM chunk_fts WHERE book_id = ?', [bookId]).catch(() => {});
  await db.execute('UPDATE feed_items SET saved_book_id = NULL WHERE saved_book_id = ?', [bookId]).catch(() => {});
  await removeBookText(root, bookId).catch(() => {});
  await deps.afterDeleteBook?.(bookId);
}

// ── 计划 ───────────────────────────────────────────────────────────────────

function preStep(deps: WikiTxnDeps, root: string, op: WikiOp, i: number): AtomicStep {
  const name = `${i}:${op.op}`;
  const batch = (statements: TxnStatement[] | undefined) =>
    statements && statements.length ? deps.repo.executeBatch(statements) : Promise.resolve();
  switch (op.op) {
    case 'mkdir':
      return {
        name,
        do: () => wikiEnsureDir(root, op.rel, op.keep ?? false),
        // 只删空着的（别人放进东西了就留着）
        undo: async () => { await wikiRemoveDir(root, op.rel, false).catch(() => false); },
      };
    case 'create':
      return {
        name,
        do: async () => {
          const current = await readOrNull(root, op.rel);
          if (current === op.content) return;
          if (current !== null || (await relExists(root, op.rel))) throw new WikiConflictError(op.rel);
          await writeFresh(root, op.rel, op.content);
          await batch(op.state);
        },
        undo: async () => {
          const current = await readOrNull(root, op.rel);
          // 写到一半（先截断再写）留下的是全文的前缀
          if (current !== null && current !== op.content && !op.content.startsWith(current)) return;
          if (current !== null) await removePage(root, op.rel);
        },
      };
    case 'write':
      return {
        name,
        do: async () => {
          const current = await readOrNull(root, op.rel);
          if (current === op.after) return;
          if (current !== op.before) {
            if (op.soft) return;
            throw new WikiConflictError(op.rel);
          }
          // 先推指纹再写盘：监听那头对账时看到指纹一致，不当成外部改动
          await batch(op.state);
          if (op.before === null) await writeFresh(root, op.rel, op.after);
          else await wikiWriteFile(root, op.rel, op.after, false);
        },
        undo: async () => {
          await batch(op.stateUndo);
          const current = await readOrNull(root, op.rel);
          if (current === op.before) return;
          const ours = current === null || current === op.after || op.after.startsWith(current);
          if (!ours) return;
          if (op.before === null) await removePage(root, op.rel);
          else await wikiWriteFile(root, op.rel, op.before, false);
        },
      };
    case 'delete':
      return {
        name,
        do: () => removePage(root, op.rel),
        undo: async () => {
          if (await relExists(root, op.rel)) return;
          await writeFresh(root, op.rel, op.content);
        },
      };
    case 'move':
      return {
        name,
        do: async () => {
          const from = await relExists(root, op.from);
          const to = await relExists(root, op.to);
          if (!from && to) return; // 已经挪过
          if (!from) throw new Error(`${op.from} 不存在`);
          // 只改大小写（a.md → A.md）在不分大小写的盘上目标「已存在」，交给 wikiMove
          if (to && op.from.toLowerCase() !== op.to.toLowerCase()) throw new WikiConflictError(op.to);
          await wikiMove(root, op.from, op.to);
        },
        undo: async () => {
          const from = await relExists(root, op.from);
          const to = await relExists(root, op.to);
          if (to && (!from || op.from.toLowerCase() === op.to.toLowerCase())) await wikiMove(root, op.to, op.from);
        },
      };
    case 'sql':
      return { name, do: () => batch(op.statements), undo: () => batch(op.undo) };
    default:
      throw new Error(`提交点之前不能有 ${op.op}`);
  }
}

function finishStep(deps: WikiTxnDeps, root: string, op: WikiOp, i: number): AtomicStep {
  const name = `${i}:${op.op}`;
  switch (op.op) {
    case 'rmdir':
      return { name, do: async () => { await wikiRemoveDir(root, op.rel, true); } };
    case 'deleteSource':
      return {
        name,
        do: async () => {
          const abs = await safeJoin(root, op.rel, false);
          noteSelfWrite(abs);
          await fs.rm(abs, { force: true });
        },
      };
    case 'deleteBook':
      return { name, do: () => deleteBook(deps, root, op.bookId) };
    case 'deleteTopicRow':
      return { name, do: () => deps.repo.exclusive(ex => deleteTopicWithDegrade(ex, op.topicId)) };
    case 'treeOrder':
      return { name, do: () => applyTreeOrder(root, op.moves, op.removed) };
    case 'mapRemap':
      return {
        name,
        do: async () => {
          const keys = await applyMapRemap(deps.repo.db, root, op.moves, op.removed);
          if (keys.length) deps.onSettings?.(keys);
        },
      };
    case 'gitCommit':
      return { name, do: () => wikiCommit(root, null, op.message) };
    default:
      throw new Error(`收尾里不能有 ${op.op}`);
  }
}

/** 启动时（recover 之前）登记 */
export function registerWikiTxn(intents: IntentLog, deps: WikiTxnDeps): void {
  intents.register(WIKI_TXN_OP, (raw) => {
    const txn = raw as WikiTxn;
    const pre = txn.ops.map((op, i) => preStep(deps, txn.root, op, i));
    // 提交点：没有可撤销的操作（只有收尾）时补一个空步骤当提交点
    const steps: AtomicStep[] = pre.length ? pre : [{ name: 'noop', do: async () => {}, undo: async () => {} }];
    const finish = txn.finish.map((op, i) => finishStep(deps, txn.root, op, i + steps.length));
    return { steps: [...steps, ...finish], commitAfter: steps.length - 1 };
  });
}

/** 执行一个事务（经意图日志）。撞写抛 WikiConflictError（已回滚） */
export async function runWikiTxn(intents: IntentLog, txn: WikiTxn): Promise<void> {
  try {
    await intents.run(WIKI_TXN_OP, txn);
  } catch (e) {
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof WikiConflictError) throw cause;
    throw e;
  }
}

/** realpath 过的根下一个 rel 的绝对路径（主进程登记自写用） */
export async function txnAbsPaths(root: string, rels: readonly string[]): Promise<string[]> {
  const rootC = await wikiCanonicalRoot(root);
  return rels.map(rel => path.join(rootC, ...rel.split('/')));
}
