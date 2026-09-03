/**
 * rag-eval-node-ports.mjs —— 检索核心（src/services/retrieval/）的 Node 适配器（BEV-378 A1 P4）。
 *
 * 实现 RetrievalPorts（见 src/services/retrieval/ports.ts）：node:sqlite 读库、Node 版 fts-tokenize
 * 分词、复用 rag-eval-core.mjs 的 createProxyClient 做 embed/rerank。与产品侧
 * semanticSearchService.ts（Tauri 适配器）共用 src/services/retrieval/pipeline.ts 的编排逻辑。
 *
 * 评测侧纪律（与产品侧不同）：分词器缺失、FTS 查询报错、rerank 部分返回，一律
 * 显式抛错，不静默降级——评测的职责是暴露问题，不是掩盖问题。
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 定位 Node 版 fts-tokenize（packages/core/src/bin/fts-tokenize.ts，与产品建索引/查询同一份
 * jieba 实现）。Rust 版 bin 已退役：额外的 [[bin]] 会让 Tauri 通用包打包失败，而 core 里的
 * Node 版行为完全一致（golden 测试见 packages/core/src/fts/__tests__/ftsTokenize.test.ts）。
 * TS 源码直出，靠 tsx 加载；文件不存在直接抛错，不允许静默回退到 JS 近似分词。
 * @returns fts-tokenize.ts 的绝对路径
 */
export function ensureFtsTokenizeBin() {
  const exe = fileURLToPath(new URL('../packages/core/src/bin/fts-tokenize.ts', import.meta.url));
  if (!existsSync(exe)) {
    throw new Error(`找不到 Node 版 fts-tokenize：${exe}`);
  }
  return exe;
}

/**
 * 用 fts-tokenize bin 对单条查询文本分词，与产品建索引/查询同一实现（jieba cut_for_search）。
 * bin 按行分帧（stdin 一行→stdout 一行），query 内嵌换行会打乱行对齐——显式拒绝而非
 * 静默取错行。
 */
export function ftsTokenizeViaBin(binPath, text) {
  if (text.includes('\n')) {
    throw new Error('fts_tokenize 输入不支持内嵌换行（bin 按行分帧，会打乱行对齐）');
  }
  const out = execFileSync(process.execPath, ['--import', 'tsx/esm', binPath], { input: `${text}\n`, encoding: 'utf8' });
  const [firstLine] = out.split('\n');
  return firstLine ?? '';
}

/** 对齐 Rust vector::cosine_similarity：任一模长为 0 或长度不等返回 0（不返回 NaN）。 */
function cosineSimilarity(a, b) {
  if (a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** paragraph_chunks 行（含 JOIN 出的 chapter_title / language）→ ChunkRow。 */
function rowToChunkRow(r) {
  return {
    id: r.id,
    bookId: r.book_id,
    chapterChunkId: r.chapter_chunk_id,
    text: r.text,
    contextText: r.context_text ?? null,
    charCount: r.char_count ?? 0,
    seq: r.seq ?? 0,
    cfiStart: r.cfi_start ?? null,
    cfiEnd: r.cfi_end ?? null,
    chapterTitle: r.chapter_title ?? undefined,
    bookLang: r.language ?? undefined,
  };
}

const CHUNK_SELECT_COLUMNS =
  'p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, c.chapter_title, b.language';
const CHUNK_JOIN = `FROM paragraph_chunks p
     LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
     LEFT JOIN books b ON p.book_id = b.id`;

/**
 * 构建 RetrievalPorts（结构对齐 src/services/retrieval/ports.ts，JS 侧不强类型校验）。
 * @param db          node:sqlite DatabaseSync 实例（readOnly）
 * @param ftsBinPath  ensureFtsTokenizeBin 返回的可执行文件路径
 * @param proxyClient createProxyClient(...)（rag-eval-core.mjs），提供 embedQueries/rerank
 */
export function createNodeRetrievalPorts({ db, ftsBinPath, proxyClient }) {
  return {
    async vectorSearch(bookId, queryEmbedding, topK, chapterChunkIds) {
      // 对齐 Rust search_similar_in_scope：query_embedding 为空是硬错误，不是「无结果」。
      if (!queryEmbedding || queryEmbedding.length === 0) {
        throw new Error('query_embedding 为空');
      }
      if (topK <= 0) return [];

      const hasChapterFilter = Array.isArray(chapterChunkIds) && chapterChunkIds.length > 0;
      let sql = 'SELECT e.chunk_id AS chunkId, e.embedding AS embedding, e.dim AS dim FROM chunk_embeddings e ';
      if (hasChapterFilter) sql += 'JOIN paragraph_chunks p ON p.id = e.chunk_id ';
      sql += 'WHERE e.book_id = ?';
      const params = [bookId];
      if (hasChapterFilter) {
        sql += ` AND p.chapter_chunk_id IN (${chapterChunkIds.map(() => '?').join(', ')})`;
        params.push(...chapterChunkIds);
      }

      const rows = db.prepare(sql).all(...params);
      // query 向量转 Float32（与 Rust serde Vec<f32> 反序列化同精度），逐行与存量向量比较。
      const q = Float32Array.from(queryEmbedding);
      const scored = [];
      for (const row of rows) {
        const dim = Number(row.dim);
        if (q.length !== dim) {
          console.warn(`[retrieval-node] 跳过 chunk=${row.chunkId}: query 维度 ${q.length} 与存储 dim ${dim} 不符`);
          continue;
        }
        const blob = row.embedding; // Uint8Array，小端 float32
        if (blob.byteLength % 4 !== 0 || blob.byteLength / 4 !== dim) {
          console.warn(`[retrieval-node] 跳过损坏向量 chunk=${row.chunkId}`);
          continue;
        }
        const vec = new Float32Array(blob.buffer, blob.byteOffset, dim);
        scored.push({ chunkId: row.chunkId, score: cosineSimilarity(q, vec) });
      }
      // 降序；JS Array#sort 稳定（ES2019+），与 Rust sort_by 对同分项保持原（表扫描）顺序一致。
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, topK);
    },

    async ftsSearch(bookId, query, topK, chapterChunkIds) {
      const tokens = ftsTokenizeViaBin(ftsBinPath, query);
      if (!tokens || topK <= 0) return [];

      // 与 Rust search_chunks_fts 同构造：每 token 双引号包裹（内部 " 转义为 ""），OR 连接。
      const matchExpr = tokens
        .split(' ')
        .map((t) => `"${t.replace(/"/g, '""')}"`)
        .join(' OR ');

      const hasChapterFilter = Array.isArray(chapterChunkIds) && chapterChunkIds.length > 0;
      let sql = 'SELECT chunk_id AS chunkId, bm25(chunk_fts) AS rank FROM chunk_fts WHERE book_id = ? AND chunk_fts MATCH ?';
      const params = [bookId, matchExpr];
      if (hasChapterFilter) {
        sql += ` AND chunk_id IN (SELECT id FROM paragraph_chunks WHERE chapter_chunk_id IN (${chapterChunkIds.map(() => '?').join(', ')}))`;
        params.push(...chapterChunkIds);
      }
      sql += ' ORDER BY rank LIMIT ?';
      params.push(topK);

      // BEV-378 A1 纪律：SQL 出错评测侧显式抛错（Rust 侧对同一错误是静默返回空列表，
      // 那是产品的降级策略；评测要暴露问题，不能延续这个静默）。
      const rows = db.prepare(sql).all(...params);
      return rows.map((r) => ({ chunkId: r.chunkId, score: -r.rank }));
    },

    async loadChunksByIds(ids) {
      const rows = new Map();
      if (ids.length === 0) return rows;
      const placeholders = ids.map(() => '?').join(', ');
      const dbRows = db.prepare(`SELECT ${CHUNK_SELECT_COLUMNS} ${CHUNK_JOIN} WHERE p.id IN (${placeholders})`).all(...ids);
      for (const r of dbRows) {
        const row = rowToChunkRow(r);
        rows.set(row.id, row);
      }
      return rows;
    },

    async loadAllChunksOfBook(bookId, chapterChunkIds) {
      if (Array.isArray(chapterChunkIds) && chapterChunkIds.length === 0) return [];
      let sql = `SELECT ${CHUNK_SELECT_COLUMNS} ${CHUNK_JOIN} WHERE p.book_id = ?`;
      const params = [bookId];
      if (Array.isArray(chapterChunkIds)) {
        sql += ` AND p.chapter_chunk_id IN (${chapterChunkIds.map(() => '?').join(', ')})`;
        params.push(...chapterChunkIds);
      }
      sql += ' ORDER BY p.chapter_chunk_id, p.seq';
      const rows = db.prepare(sql).all(...params);
      return rows.map(rowToChunkRow);
    },

    async getBookIndexedChars(bookId) {
      // 与产品侧 getBookIndexedChars 同语义：查询失败返回 null（未知，不判定直读），
      // 但评测侧不设模块级缓存（长跑进程里可能跨书/跨题重复调用，缓存会串味）。
      try {
        const row = db.prepare('SELECT COALESCE(SUM(char_count), 0) AS total FROM paragraph_chunks WHERE book_id = ?').get(bookId);
        return row?.total ?? 0;
      } catch (e) {
        console.warn(`[retrieval-node] 查询已索引字数失败（book=${bookId}），按"未知"处理:`, e);
        return null;
      }
    },

    async getBookLanguage(bookId) {
      // P1-2：与产品侧 getBookLanguage 同语义（查询失败/未设置返回 null）；不设模块级缓存
      // （理由同 getBookIndexedChars）——单次检索内的重复查询由 pipeline.ts 侧的 Map 缓存兜底。
      try {
        const row = db.prepare('SELECT language FROM books WHERE id = ?').get(bookId);
        return row?.language ?? null;
      } catch (e) {
        console.warn(`[retrieval-node] 查询书籍语言失败（book=${bookId}），按"未知"处理:`, e);
        return null;
      }
    },

    async embedQuery(text) {
      const [vec] = await proxyClient.embedQueries([text]);
      if (!vec) throw new Error('embedding 代理未返回向量');
      return vec;
    },

    async rerank(query, documents) {
      const rr = await proxyClient.rerank(query, documents);
      if (rr.length !== documents.length) {
        throw new Error(`rerank 部分返回：期望 ${documents.length} 个，实际 ${rr.length} 个`);
      }
      const scores = new Array(documents.length).fill(0);
      for (const { index, score } of rr) {
        if (index < 0 || index >= documents.length) {
          throw new Error(`rerank 返回越界 index=${index}`);
        }
        scores[index] = score;
      }
      return scores;
    },
  };
}
