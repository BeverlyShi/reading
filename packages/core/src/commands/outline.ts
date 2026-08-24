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
    `SELECT id, topic_id, parent_id, kind, position, text, body, confidence, attrs_json,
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

/** 整主题重写三表（调用方须已在事务内）。 */
async function persistSnapshot(
  db: SqlExecutor,
  topicId: string,
  snapshot: OutlineSnapshot,
  now: number
): Promise<void> {
  const createdAt = new Map<string, number>();
  const old = await db.select<Array<{ id: string; created_at: number }>>(
    'SELECT id, created_at FROM outline_nodes WHERE topic_id = ?',
    [topicId]
  );
  for (const row of old) createdAt.set(row.id, Number(row.created_at));

  await db.execute('DELETE FROM outline_links WHERE topic_id = ?', [topicId]);
  await db.execute('DELETE FROM outline_nodes WHERE topic_id = ?', [topicId]);

  const rows = snapshotToRows(snapshot);
  for (const n of rows.nodes) {
    await db.execute(
      `INSERT INTO outline_nodes
          (id, topic_id, parent_id, kind, position, text, body, confidence, attrs_json,
           source_kind, source_chunk_id, source_label, canvas_region_id, canvas_card_id,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        n.id,
        topicId,
        n.parent_id,
        n.kind,
        n.position,
        n.text,
        n.body,
        n.confidence,
        n.attrs_json,
        n.source_kind,
        n.source_chunk_id,
        n.source_label,
        n.canvas_region_id,
        n.canvas_card_id,
        createdAt.get(n.id) ?? now,
        now,
      ]
    );
  }
  for (const l of rows.links) {
    await db.execute(
      `INSERT INTO outline_links (id, topic_id, a_node_id, b_node_id, kind, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [l.id, topicId, l.a_node_id, l.b_node_id, l.kind, l.note, now]
    );
  }
}

/** 下一个版本号（每主题自增，从 1 起）。 */
async function nextSeq(db: SqlExecutor, topicId: string): Promise<number> {
  const rows = await db.select<Array<{ m: number | null }>>(
    'SELECT MAX(seq) AS m FROM outline_versions WHERE topic_id = ?',
    [topicId]
  );
  return Number(rows[0]?.m ?? 0) + 1;
}

async function insertVersion(
  db: SqlExecutor,
  topicId: string,
  seq: number,
  note: string,
  author: string,
  opsJson: string,
  snapshot: OutlineSnapshot,
  now: number
): Promise<void> {
  await db.execute(
    `INSERT INTO outline_versions (id, topic_id, seq, note, author, ops_json, snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `ov_${uuid()}`,
      topicId,
      seq,
      note,
      author,
      opsJson,
      JSON.stringify(snapshot),
      now,
    ]
  );
}

export interface OutlineRevision {
  seq: number;
  snapshot: OutlineSnapshot;
}

/**
 * 应用一批原语并记一个版本。任何一条 op 非法 → 抛出带人话说明的错误，一行都不落库。
 * resolveChunkLabel 不给时按 ops 里引用到的 chunk 现查（书名+章节）。
 */
export async function writeOutlineRevision(
  db: SqlExecutor,
  topicId: string,
  ops: OutlineOp[],
  note: string,
  author: string,
  resolveChunkLabel?: ChunkLabelResolver
): Promise<OutlineRevision> {
  const resolver = resolveChunkLabel ?? (await prefetchChunkLabels(db, ops));

  return inTransaction(db, async () => {
    const now = Date.now();
    const current = await selectSnapshot(db, topicId);
    const applied = applyOps(current, ops, {
      genId: newId,
      now: () => now,
      topicId,
      resolveChunkLabel: resolver,
    });
    if (applied.errors) throw new Error(applied.errors.join('\n'));

    await persistSnapshot(db, topicId, applied.snapshot, now);
    const seq = await nextSeq(db, topicId);
    await insertVersion(db, topicId, seq, note, author, JSON.stringify(ops), applied.snapshot, now);
    return { seq, snapshot: applied.snapshot };
  });
}

/**
 * 回滚到某一版：恢复那一版的快照，并把这次回滚本身记成一个新版本（author='rollback'）。
 * 画布映射（canvas_region_id / canvas_card_id）按节点 id 从当前表尽量保留——投影是画布那边的
 * 事实，不该被一次内容回滚牵连着推倒重画。
 */
export async function rollbackOutline(
  db: SqlExecutor,
  topicId: string,
  targetSeq: number
): Promise<OutlineRevision> {
  return inTransaction(db, async () => {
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
    >('SELECT id, canvas_region_id, canvas_card_id FROM outline_nodes WHERE topic_id = ?', [
      topicId,
    ]);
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

    await persistSnapshot(db, topicId, snapshot, now);
    const seq = await nextSeq(db, topicId);
    await insertVersion(db, topicId, seq, `回滚到版本 ${targetSeq}`, 'rollback', '[]', snapshot, now);
    return { seq, snapshot };
  });
}
