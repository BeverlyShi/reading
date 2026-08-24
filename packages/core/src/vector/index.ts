/**
 * vector —— 向量存储原语与暴力 cosine 检索（原 src-tauri/src/vector.rs + lib.rs 的检索命令）。
 *
 * embedding 在 SQLite 中以小端（little-endian）float32 数组直接存为 BLOB，禁止 JSON。
 * 个人库规模下暴力全表 cosine 足够，不引 sqlite-vec。
 */
import type { SqlExecutor } from '../db/types.js';

/** 将 f32 向量编码为小端 BLOB。 */
export function f32ToBlob(vec: ArrayLike<number>): Uint8Array {
  const buf = new Uint8Array(vec.length * 4);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < vec.length; i += 1) {
    view.setFloat32(i * 4, vec[i], true);
  }
  return buf;
}

/**
 * 将小端 BLOB 解码回 f32 向量。
 * 校验长度必须是 4 的整数倍，且元素数等于 `expectedDim`，否则抛错
 * （防御换模型 / 脏数据）。
 */
export function blobToF32(blob: Uint8Array, expectedDim: number): Float32Array {
  if (blob.length % 4 !== 0) {
    throw new Error(`embedding BLOB 长度 ${blob.length} 不是 4 的整数倍`);
  }
  const n = blob.length / 4;
  if (n !== expectedDim) {
    throw new Error(`embedding 维度不符：BLOB 含 ${n} 维，期望 ${expectedDim} 维`);
  }
  const out = new Float32Array(n);
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  for (let i = 0; i < n; i += 1) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

/** 校验向量实际长度与声明维度一致，不符抛错（拒绝脏向量入库）。 */
export function checkDim(actualLen: number, declaredDim: number): void {
  if (actualLen !== declaredDim) {
    throw new Error(`向量维度不符：实际 ${actualLen} 维，声明 dim=${declaredDim}`);
  }
}

/**
 * 计算两个等长向量的 cosine 相似度。
 * 任一向量模长为 0 时返回 0（而非 NaN）。长度不等返回 0。
 *
 * 逐步用 Math.fround 收敛到 f32 精度，与 Rust 的 f32 运算保持同量级
 * （检索只比大小，量级一致即可）。
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot = Math.fround(dot + Math.fround(a[i] * b[i]));
    normA = Math.fround(normA + Math.fround(a[i] * a[i]));
    normB = Math.fround(normB + Math.fround(b[i] * b[i]));
  }
  if (normA === 0 || normB === 0) return 0;
  return Math.fround(dot / Math.fround(Math.sqrt(normA) * Math.sqrt(normB)));
}

/** chunk_embeddings upsert SQL（命令与测试共用，避免 SQL 漂移）。 */
export const UPSERT_CHUNK_EMBEDDING_SQL = `
    INSERT INTO chunk_embeddings
      (chunk_id, book_id, embedding, dim, model, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(chunk_id) DO UPDATE SET
      embedding  = excluded.embedding,
      dim        = excluded.dim,
      model      = excluded.model,
      created_at = excluded.created_at
`;

export interface ChunkEmbeddingInput {
  chunkId: string;
  bookId: string;
  /** 前端原始 number[]（JSON f64），落库前窄化到 f32。 */
  embedding: number[];
  dim: number;
  model: string;
  createdAt: number;
}

/**
 * 批量写入 chunk 向量（upsert，单事务原子）。
 * 同一 chunkId 重复写走 ON CONFLICT 更新，支持重试 / 换模型 / 重提取。
 * 写入前校验 embedding 维度与 dim 一致，拒绝脏向量。
 */
export async function writeChunkEmbeddingsBatch(
  db: SqlExecutor,
  embeddings: ChunkEmbeddingInput[]
): Promise<void> {
  await db.execute('BEGIN IMMEDIATE');
  try {
    for (const e of embeddings) {
      try {
        checkDim(e.embedding.length, e.dim);
      } catch (err) {
        throw new Error(`chunk ${e.chunkId}: ${err instanceof Error ? err.message : String(err)}`);
      }
      await db.execute(UPSERT_CHUNK_EMBEDDING_SQL, [
        e.chunkId,
        e.bookId,
        f32ToBlob(e.embedding),
        e.dim,
        e.model,
        e.createdAt,
      ]);
    }
    await db.execute('COMMIT');
  } catch (e) {
    await db.execute('ROLLBACK').catch(() => {});
    throw e;
  }
}

/** 单条检索命中：chunk 主键 + cosine 相似度。 */
export interface ChunkScore {
  chunkId: string;
  score: number;
}

/** 检索结果：top-k 命中 + 因损坏/维度不符被跳过的向量条数（供上层记日志）。 */
export interface SearchResult {
  results: ChunkScore[];
  skipped: number;
}

export interface SearchSimilarChunksInput {
  bookId: string;
  queryEmbedding: number[];
  topK: number;
  chapterChunkIds?: string[] | null;
}

/**
 * 对一本书做 top-k cosine 检索。
 * 逐行用该行 `dim` 解码；query 维度与某行不符或 BLOB 损坏 → 记日志跳过并计数，
 * 不让单条脏数据拖垮整次检索。
 */
export async function searchSimilarChunks(
  db: SqlExecutor,
  { bookId, queryEmbedding, topK, chapterChunkIds }: SearchSimilarChunksInput
): Promise<SearchResult> {
  if (queryEmbedding.length === 0) throw new Error('query_embedding 为空');
  if (topK <= 0) return { results: [], skipped: 0 };
  // 传了章节范围但范围是空的 = 「可搜的章节一个都没有」，命中必然为零。
  // 不能退化成不带过滤的全书检索——那会静默返回范围外的结果（Rust 侧走的是
  // `IN ()` 直接 SQL 报错，两边都不会把它当成"不限章节"）。
  if (chapterChunkIds != null && chapterChunkIds.length === 0) return { results: [], skipped: 0 };

  // 与 Rust 侧 serde 的 f64→f32 窄化对齐：前端传来的是 JSON number（f64），
  // 库里存的是 f32，先窄化再算，分数逐位一致。
  const query = Float32Array.from(queryEmbedding);

  const scoped = chapterChunkIds != null && chapterChunkIds.length > 0;
  let sql = 'SELECT e.chunk_id, e.embedding, e.dim FROM chunk_embeddings e ';
  const params: unknown[] = [];
  if (scoped) sql += 'JOIN paragraph_chunks p ON p.id = e.chunk_id ';
  sql += 'WHERE e.book_id = ?';
  params.push(bookId);
  if (scoped) {
    sql += ` AND p.chapter_chunk_id IN (${chapterChunkIds!.map(() => '?').join(', ')})`;
    params.push(...chapterChunkIds!);
  }

  const rows = await db.select<Array<{ chunk_id: string; embedding: Uint8Array; dim: number }>>(
    sql,
    params
  );

  const scored: ChunkScore[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (query.length !== row.dim) {
      console.warn(
        `[search] 跳过 chunk=${row.chunk_id}: query 维度 ${query.length} 与存储 dim ${row.dim} 不符`
      );
      skipped += 1;
      continue;
    }
    try {
      const v = blobToF32(row.embedding, row.dim);
      scored.push({ chunkId: row.chunk_id, score: cosineSimilarity(query, v) });
    } catch (e) {
      console.warn(`[search] 跳过损坏向量 chunk=${row.chunk_id}: ${String(e)}`);
      skipped += 1;
    }
  }

  // 按 score 降序，取前 topK（不足则全返回）
  scored.sort((a, b) => b.score - a.score);
  return { results: scored.slice(0, topK), skipped };
}
