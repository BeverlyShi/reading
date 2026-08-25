/**
 * commands/outline.ts — 主题大纲的读写命令（v90 三表）。
 *
 * 写入口径是**整主题重写**：读快照 → 纯函数应用原语 → DELETE 三表中该主题的行 → 按新快照重插 →
 * 记一个版本（ops_json + 全量 snapshot_json）。大纲规模小（几十节点），全量重写换来的是
 * 「库里的状态永远等于最后一版快照」这条硬保证，回滚也就退化成恢复快照。
 *
 * 无头 MCP 侧不调用写命令（写一律转发给 app 渲染进程执行），但实现放在 core：
 * 校验规则只有一份，谁来写都是同一套。
 */
import type { SqlExecutor } from '../db/types.js';
import { applyOps } from '../outline/ops.js';
import {
  parseSnapshotJson,
  snapshotFromRows,
  snapshotToRows,
  type OutlineLinkRow,
  type OutlineNodeRow,
} from '../outline/serialize.js';
import type { OutlineOp, OutlineSnapshot } from '../outline/types.js';
import { preparePresentationCleanupStatements } from './presentationCleanup.js';

/** 在单事务里跑一段逻辑：失败 ROLLBACK 并原样抛出（与 commands/index.ts 同口径）。 */
async function inTransaction<T>(db: SqlExecutor, fn: () => Promise<T>): Promise<T> {
  await db.execute('BEGIN IMMEDIATE');
  try {
    const result = await fn();
    await db.execute('COMMIT');
    return result;
  } catch (e) {
    await db.execute('ROLLBACK').catch(() => {});
    throw e;
  }
}

/** id 前缀照 v90 注释：节点 on_、链接 ol_、版本 ov_。用全局 crypto 而非 node:crypto——
 *  写路径将来跑在 app 渲染进程里，这个模块得能进浏览器打包。 */
function uuid(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '');
}

function newId(kind: 'node' | 'link'): string {
  return `${kind === 'node' ? 'on_' : 'ol_'}${uuid()}`;
}

export interface OutlineVersionMeta {
  seq: number;
  note: string;
  author: string;
  createdAt: number;
}

export interface OutlineTree {
  snapshot: OutlineSnapshot;
  latestVersion: OutlineVersionMeta | null;
}

/** 某个 chunk 的人话出处：`《书名》· 章节`（章节缺失时只给书名）。 */
export type ChunkLabelResolver = (chunkId: string) => { label: string } | null;

// ── 读 ──────────────────────────────────────────────────────────────────────

async function selectSnapshot(db: SqlExecutor, topicId: string): Promise<OutlineSnapshot> {
  const nodes = await db.select<OutlineNodeRow[]>(
    `SELECT id, topic_id, parent_id, kind, position, text, body, attrs_json,
            source_kind, source_chunk_id, source_label, canvas_region_id, canvas_card_id
       FROM outline_nodes WHERE topic_id = ? ORDER BY position ASC`,
    [topicId]
  );
  const links = await db.select<OutlineLinkRow[]>(
    'SELECT id, topic_id, a_node_id, b_node_id, kind, note FROM outline_links WHERE topic_id = ?',
    [topicId]
  );
  return snapshotFromRows(nodes, links);
}

async function selectLatestVersion(
  db: SqlExecutor,
  topicId: string
): Promise<OutlineVersionMeta | null> {
  const rows = await db.select<Array<{ seq: number; note: string; author: string; created_at: number }>>(
    'SELECT seq, note, author, created_at FROM outline_versions WHERE topic_id = ? ORDER BY seq DESC LIMIT 1',
    [topicId]
  );
  const row = rows[0];
  return row
    ? { seq: Number(row.seq), note: row.note, author: row.author, createdAt: Number(row.created_at) }
    : null;
}

/**
 * 版本历史（倒序，只给元信息）。快照体积随大纲长，列表页一条都用不上，
 * 所以这条查询刻意不带 snapshot_json——要快照的是回滚，它按 seq 现查一条。
 */
export async function listOutlineVersions(
  db: SqlExecutor,
  topicId: string,
  limit = 20
): Promise<OutlineVersionMeta[]> {
  const rows = await db.select<Array<{ seq: number; note: string; author: string; created_at: number }>>(
    'SELECT seq, note, author, created_at FROM outline_versions WHERE topic_id = ? ORDER BY seq DESC LIMIT ?',
    [topicId, limit]
  );
  return rows.map(row => ({
    seq: Number(row.seq),
    note: row.note,
    author: row.author,
    createdAt: Number(row.created_at),
  }));
}

/** 读一个主题的整份大纲：快照（节点+链接）+ 最新版本的元信息。 */
export async function readOutlineTree(db: SqlExecutor, topicId: string): Promise<OutlineTree> {
  return {
    snapshot: await selectSnapshot(db, topicId),
    latestVersion: await selectLatestVersion(db, topicId),
  };
}

// ── 写 ──────────────────────────────────────────────────────────────────────

/** ops 里引用到的 chunk 一次查完，供纯函数侧同步取用（纯函数不碰库）。 */
async function prefetchChunkLabels(
  db: SqlExecutor,
  ops: OutlineOp[]
): Promise<ChunkLabelResolver> {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.op !== 'add' || !op.source) continue;
    if ('chunk_id' in op.source && typeof op.source.chunk_id === 'string') {
      ids.add(op.source.chunk_id);
    }
  }
  const labels = new Map<string, string>();
  for (const chunkId of ids) {
    const rows = await db.select<Array<{ book_title: string | null; chapter_title: string | null }>>(
      `SELECT b.title AS book_title, cc.chapter_title AS chapter_title
         FROM paragraph_chunks pc
         LEFT JOIN chapter_chunks cc ON cc.id = pc.chapter_chunk_id
         LEFT JOIN books b ON b.id = pc.book_id
        WHERE pc.id = ? LIMIT 1`,
      [chunkId]
    );
    const row = rows[0];
    if (!row) continue;
    const book = row.book_title ? `《${row.book_title}》` : '';
    const chapter = row.chapter_title ?? '';
    const label = [book, chapter].filter(s => s !== '').join(' · ');
    if (label !== '') labels.set(chunkId, label);
  }
  return chunkId => {
    const label = labels.get(chunkId);
    return label ? { label } : null;
  };
}

/** 节点的 created_at 快照：重写三表时未变的节点保留原来的建档时间。 */
async function selectNodeCreatedAt(
  db: SqlExecutor,
  topicId: string
): Promise<Map<string, number>> {
  const createdAt = new Map<string, number>();
  const old = await db.select<Array<{ id: string; created_at: number }>>(
    'SELECT id, created_at FROM outline_nodes WHERE topic_id = ?',
    [topicId]
  );
  for (const row of old) createdAt.set(row.id, Number(row.created_at));
  return createdAt;
}

/** 整主题重写三表的语句清单（DELETE 旧行 → 按新快照重插；节点已按层序，父先于子）。 */
function snapshotStatements(
  topicId: string,
  snapshot: OutlineSnapshot,
  now: number,
  createdAt: Map<string, number>
): OutlineStatement[] {
  const statements: OutlineStatement[] = [
    { sql: 'DELETE FROM outline_links WHERE topic_id = ?', params: [topicId] },
    { sql: 'DELETE FROM outline_nodes WHERE topic_id = ?', params: [topicId] },
  ];

  const rows = snapshotToRows(snapshot);
  for (const n of rows.nodes) {
    statements.push({
      sql: `INSERT INTO outline_nodes
          (id, topic_id, parent_id, kind, position, text, body, attrs_json,
           source_kind, source_chunk_id, source_label, canvas_region_id, canvas_card_id,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        n.id,
        topicId,
        n.parent_id,
        n.kind,
        n.position,
        n.text,
        n.body,
        n.attrs_json,
        n.source_kind,
        n.source_chunk_id,
        n.source_label,
        n.canvas_region_id,
        n.canvas_card_id,
        createdAt.get(n.id) ?? now,
        now,
      ],
    });
  }
  for (const l of rows.links) {
    statements.push({
      sql: `INSERT INTO outline_links (id, topic_id, a_node_id, b_node_id, kind, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [l.id, topicId, l.a_node_id, l.b_node_id, l.kind, l.note, now],
    });
  }
  return statements;
}

/**
 * 一次重写之后还活着的节点 id。整主题重写会作废没进新快照的旧 id，画布呈现元数据里指向
 * 它们的绑定就成了孤儿——这个集合就是清理的判据（见 commands/presentationCleanup.ts）。
 */
function liveNodeIds(snapshot: OutlineSnapshot): Set<string> {
  return new Set(snapshot.nodes.map(n => n.id));
}

/** 下一个版本号（每主题自增，从 1 起）。 */
async function nextSeq(db: SqlExecutor, topicId: string): Promise<number> {
  const rows = await db.select<Array<{ m: number | null }>>(
    'SELECT MAX(seq) AS m FROM outline_versions WHERE topic_id = ?',
    [topicId]
  );
  return Number(rows[0]?.m ?? 0) + 1;
}

function versionStatement(
  topicId: string,
  seq: number,
  note: string,
  author: string,
  opsJson: string,
  snapshot: OutlineSnapshot,
  now: number
): OutlineStatement {
  return {
    sql: `INSERT INTO outline_versions (id, topic_id, seq, note, author, ops_json, snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      `ov_${uuid()}`,
      topicId,
      seq,
      note,
      author,
      opsJson,
      JSON.stringify(snapshot),
      now,
    ],
  };
}

/** 逐条执行一批语句（调用方须已在事务内）。 */
async function runStatements(db: SqlExecutor, statements: OutlineStatement[]): Promise<void> {
  for (const s of statements) await db.execute(s.sql, s.params);
}

export interface OutlineRevision {
  seq: number;
  snapshot: OutlineSnapshot;
}

/** 一条待执行的写语句。 */
export interface OutlineStatement {
  sql: string;
  params: unknown[];
}

/**
 * 算好但还没落库的一版：语句清单交给宿主一次性原子执行。
 *
 * 拆出这一层是给 app 侧用的：那边的 db 是 tauri-plugin-sql 的连接池，逐条 execute 会散到不同
 * 连接上，`BEGIN IMMEDIATE` 与后续语句根本不在同一条连接（后者反而会被前者的写锁挡住，
 * 5 秒后报 database is locked）。所以 app 侧改成「事务外算好 → 一次 invoke 交给 Rust 在单条
 * 连接的真事务里跑完」，core 只负责算，不负责怎么开事务。
 */
export interface PreparedOutlineRevision extends OutlineRevision {
  statements: OutlineStatement[];
}

/**
 * 算出一版修订该写哪些语句，一行都不落库。任何一条 op 非法 → 抛出带人话说明的错误。
 * resolveChunkLabel 不给时按 ops 里引用到的 chunk 现查（书名+章节）。
 *
 * 版本行的 INSERT 刻意排在最前：`outline_versions(topic_id, seq)` 上有 UNIQUE 索引，读快照与
 * 真正落库之间隔着一段时间，两次修订撞上同一个 seq 时先撞先败、整批回滚，不会写出半份大纲。
 */
export async function prepareOutlineRevision(
  db: SqlExecutor,
  topicId: string,
  ops: OutlineOp[],
  note: string,
  author: string,
  resolveChunkLabel?: ChunkLabelResolver
): Promise<PreparedOutlineRevision> {
  const resolver = resolveChunkLabel ?? (await prefetchChunkLabels(db, ops));

  const now = Date.now();
  const current = await selectSnapshot(db, topicId);
  const applied = applyOps(current, ops, {
    genId: newId,
    now: () => now,
    topicId,
    resolveChunkLabel: resolver,
  });
  if (applied.errors) throw new Error(applied.errors.join('\n'));

  const createdAt = await selectNodeCreatedAt(db, topicId);
  const seq = await nextSeq(db, topicId);
  const cleanup = await preparePresentationCleanupStatements(db, topicId, liveNodeIds(applied.snapshot));
  return {
    seq,
    snapshot: applied.snapshot,
    statements: [
      versionStatement(topicId, seq, note, author, JSON.stringify(ops), applied.snapshot, now),
      ...snapshotStatements(topicId, applied.snapshot, now, createdAt),
      ...cleanup,
    ],
  };
}

/**
 * 应用一批原语并记一个版本。任何一条 op 非法 → 抛出带人话说明的错误，一行都不落库。
 *
 * 单连接的宿主（无头侧的 node:sqlite）直接用这个；连接池的宿主（app）走
 * prepareOutlineRevision + 一次性原子批执行，见 PreparedOutlineRevision 的注释。
 */
export async function writeOutlineRevision(
  db: SqlExecutor,
  topicId: string,
  ops: OutlineOp[],
  note: string,
  author: string,
  resolveChunkLabel?: ChunkLabelResolver
): Promise<OutlineRevision> {
  const prepared = await prepareOutlineRevision(db, topicId, ops, note, author, resolveChunkLabel);
  await inTransaction(db, () => runStatements(db, prepared.statements));
  return { seq: prepared.seq, snapshot: prepared.snapshot };
}

/**
 * 算出一次回滚该写哪些语句，一行都不落库（写入同 prepareOutlineRevision 的口径）。
 * 画布映射（canvas_region_id / canvas_card_id）按节点 id 从当前表尽量保留——投影是画布那边的
 * 事实，不该被一次内容回滚牵连着推倒重画。
 */
export async function prepareOutlineRollback(
  db: SqlExecutor,
  topicId: string,
  targetSeq: number
): Promise<PreparedOutlineRevision> {
  const now = Date.now();
  const rows = await db.select<Array<{ snapshot_json: string }>>(
    'SELECT snapshot_json FROM outline_versions WHERE topic_id = ? AND seq = ? LIMIT 1',
    [topicId, targetSeq]
  );
  if (rows.length === 0) throw new Error(`找不到版本 ${targetSeq}，回滚不了`);

  const target = parseSnapshotJson(rows[0].snapshot_json);

  const mapping = new Map<string, { region: string | null; card: string | null }>();
  const currentRows = await db.select<
    Array<{ id: string; canvas_region_id: string | null; canvas_card_id: string | null }>
  >('SELECT id, canvas_region_id, canvas_card_id FROM outline_nodes WHERE topic_id = ?', [topicId]);
  for (const row of currentRows) {
    mapping.set(row.id, { region: row.canvas_region_id, card: row.canvas_card_id });
  }

  const snapshot: OutlineSnapshot = {
    nodes: target.nodes.map(n => {
      const kept = mapping.get(n.id);
      return {
        ...n,
        canvasRegionId: kept?.region ?? n.canvasRegionId ?? null,
        canvasCardId: kept?.card ?? n.canvasCardId ?? null,
      };
    }),
    links: target.links.map(l => ({ ...l })),
  };

  const createdAt = await selectNodeCreatedAt(db, topicId);
  const seq = await nextSeq(db, topicId);
  const cleanup = await preparePresentationCleanupStatements(db, topicId, liveNodeIds(snapshot));
  return {
    seq,
    snapshot,
    statements: [
      versionStatement(topicId, seq, `回滚到版本 ${targetSeq}`, 'rollback', '[]', snapshot, now),
      ...snapshotStatements(topicId, snapshot, now, createdAt),
      ...cleanup,
    ],
  };
}

/**
 * 回滚到某一版：恢复那一版的快照，并把这次回滚本身记成一个新版本（author='rollback'）。
 * 连接池宿主（app）同样走 prepare + 原子批执行，不用这条。
 */
export async function rollbackOutline(
  db: SqlExecutor,
  topicId: string,
  targetSeq: number
): Promise<OutlineRevision> {
  const prepared = await prepareOutlineRollback(db, topicId, targetSeq);
  await inTransaction(db, () => runStatements(db, prepared.statements));
  return { seq: prepared.seq, snapshot: prepared.snapshot };
}

/**
 * 彻底删除一个主题的大纲该写哪些语句：三表的行一起清掉（节点、链接、**全部版本历史**）。
 *
 * 与「清空内容再记一版」不是一回事——版本历史本身也没了，**回滚找不回来**，所以调用方必须先
 * 跟用户二次确认。删完这个主题回到「从没有过大纲」，下一次修订从 v1 重新起步。
 * 纯拼语句、不碰库；连接池宿主（app）拿去走一次原子批执行，见 PreparedOutlineRevision 的注释。
 */
export function outlineDeletionStatements(topicId: string): OutlineStatement[] {
  return [
    { sql: 'DELETE FROM outline_versions WHERE topic_id = ?', params: [topicId] },
    { sql: 'DELETE FROM outline_links WHERE topic_id = ?', params: [topicId] },
    { sql: 'DELETE FROM outline_nodes WHERE topic_id = ?', params: [topicId] },
  ];
}

/**
 * 删大纲的完整语句清单：三表的行 + 该主题全部呈现绑定/属性基线（大纲没了，节点一个不剩，
 * 绑定全是孤儿）。要查库算孤儿所以是异步的，`outlineDeletionStatements` 那条同步版留着不动，
 * 给只想清三表、不碰画布的调用方用。
 */
export async function prepareOutlineDeletion(
  db: SqlExecutor,
  topicId: string
): Promise<OutlineStatement[]> {
  const cleanup = await preparePresentationCleanupStatements(db, topicId, new Set<string>());
  return [...outlineDeletionStatements(topicId), ...cleanup];
}

/** 彻底删除一个主题的大纲（单连接宿主直接用；app 走语句清单 + 原子批执行）。 */
export async function deleteOutline(db: SqlExecutor, topicId: string): Promise<void> {
  const statements = await prepareOutlineDeletion(db, topicId);
  await inTransaction(db, () => runStatements(db, statements));
}
