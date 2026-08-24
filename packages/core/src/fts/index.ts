/**
 * fts —— BM25 通路的中英混排分词与检索（原 src-tauri/src/fts.rs + lib.rs 的 FTS 命令）。
 *
 * 写入（writeChapterPhase1 落 chunk_fts）与查询（searchChunksFts）共用 `ftsTokenize`，
 * 保证 token 口径一致——否则查询词分出的 token 与库里存的对不上，MATCH 永远落空。
 *
 * jieba 的 `cutForSearch`（搜索引擎模式，开 HMM）在长词基础上再细分出短词，适合检索
 * 场景召回率优先；英文/数字串 jieba 不切分，原样作为一个 token 保留（转小写后与查询侧
 * 归一）。用的是与 Rust 侧 jieba-rs 同一内核 + 同一默认词典，分词结果逐字一致（见
 * __tests__/ftsTokenize.golden.test.ts）。
 */
import { Jieba } from '@node-rs/jieba';
import { dict } from '@node-rs/jieba/dict.js';
import type { SqlExecutor } from '../db/types.js';
import type { ChunkScore } from '../vector/index.js';

let instance: Jieba | null = null;

/**
 * 懒加载 jieba 实例。
 * 必须走 `withDict(dict)`：`new Jieba()` 是**空词典**，与 Rust 的 `Jieba::new()`
 * （默认词典）不是一回事，用错分词结果会整体漂移。
 */
function jieba(): Jieba {
  if (!instance) instance = Jieba.withDict(dict);
  return instance;
}

/**
 * C4（docs/C组需求-产品真实缺陷.md）：剥掉 context_text 开头的旧版书名前缀
 * `本段出自《书名》`，只截到第一个 `》`，其后的「章题」部分原样保留——章题是刻意
 * 进 FTS 索引的检索资产（用户实际会搜的词，如章节名），不能被误伤。
 *
 * 书名在同一本书内对每个 chunk 恒定重复，对检索没有区分度，纯粹是分词后的底噪。
 * 保守策略：认不出的形态（英文注释、无该前缀的其他旧数据）一律原样返回。
 */
export function stripBookTitlePrefix(text: string): string {
  const PREFIX = '本段出自《';
  if (!text.startsWith(PREFIX)) return text;
  const rest = text.slice(PREFIX.length);
  const idx = rest.indexOf('》');
  if (idx < 0) return text;
  return rest.slice(idx + 1);
}

/**
 * 对文本做搜索模式分词，token 转小写、过滤纯空白 token，空格连接返回。
 * 空串/纯空白输入返回空串。
 */
export function ftsTokenize(text: string): string {
  if (text.trim().length === 0) return '';
  return jieba()
    .cutForSearch(text, true)
    .map(t => t.trim().toLowerCase())
    .filter(t => t.length > 0)
    .join(' ');
}

/** 命中结构与向量检索共用 `ChunkScore`（score 越大越相关，两路口径一致）。 */
export interface FtsSearchResult {
  results: ChunkScore[];
}

export interface SearchChunksFtsInput {
  bookId: string;
  query: string;
  topK: number;
  chapterChunkIds?: string[] | null;
}

/** chunk_fts（FTS5 虚表）是否已就绪。迁移由前端 getDb 驱动，与写入命令的时序解耦。 */
export async function chunkFtsTableExists(db: SqlExecutor): Promise<boolean> {
  const rows = await db.select<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='chunk_fts'"
  );
  if (rows.length === 0) {
    console.warn('[fts] chunk_fts 表不存在，跳过本次 FTS 写入（等待迁移完成）');
  }
  return rows.length > 0;
}

/**
 * BM25 全文检索：query 经 ftsTokenize 分词后按 OR 拼 MATCH 表达式检索该书的 chunk_fts。
 * 空 tokens / 表不存在 / MATCH 语法出错均返回空结果（不视为连接级故障，不抛）。
 */
export async function searchChunksFts(
  db: SqlExecutor,
  { bookId, query, topK, chapterChunkIds }: SearchChunksFtsInput
): Promise<FtsSearchResult> {
  const tokens = ftsTokenize(query);
  if (tokens.length === 0 || topK <= 0) return { results: [] };

  // 各 token 用双引号包裹（FTS5 短语语法），OR 连接——防查询词里混入 FTS5
  // 语法保留字符（如 "-"、"*"）时整条 MATCH 表达式解析失败。
  const matchExpr = tokens
    .split(' ')
    .map(t => `"${t.replace(/"/g, '""')}"`)
    .join(' OR ');

  // 传了章节范围但范围是空的 = 「可搜的章节一个都没有」，命中必然为零（同 searchSimilarChunks）。
  if (chapterChunkIds != null && chapterChunkIds.length === 0) return { results: [] };

  let sql = 'SELECT chunk_id, bm25(chunk_fts) AS rank FROM chunk_fts WHERE book_id = ?';
  const params: unknown[] = [bookId];
  sql += ' AND chunk_fts MATCH ?';
  params.push(matchExpr);
  if (chapterChunkIds && chapterChunkIds.length > 0) {
    const placeholders = chapterChunkIds.map(() => '?').join(', ');
    sql += ` AND chunk_id IN (SELECT id FROM paragraph_chunks WHERE chapter_chunk_id IN (${placeholders}))`;
    params.push(...chapterChunkIds);
  }
  sql += ' ORDER BY rank LIMIT ?';
  params.push(topK);

  let rows: Array<{ chunk_id: string; rank: number }>;
  try {
    rows = await db.select<Array<{ chunk_id: string; rank: number }>>(sql, params);
  } catch (e) {
    console.warn(`[fts] searchChunksFts 降级为空（表未就绪或 MATCH 语法异常）: ${String(e)}`);
    return { results: [] };
  }

  return {
    results: rows.map(r => ({
      chunkId: r.chunk_id,
      // bm25 越小越相关，取负让越大越相关（对齐 cosine 口径）
      score: -r.rank,
    })),
  };
}

/** backfill / 上下文刷新共用的分词口径：context（剥书名前缀）+ 换行 + 原文。 */
export function tokenizeSource(text: string, contextText?: string | null): string {
  if (contextText && contextText.length > 0) {
    return ftsTokenize(`${stripBookTitlePrefix(contextText)}\n${text}`);
  }
  return ftsTokenize(text);
}

/**
 * 存量补齐：为已建库但尚未有 chunk_fts 行的 paragraph_chunks 补插分词记录。
 * 幂等（INSERT ... WHERE NOT EXISTS）；表不存在返回 0（等待迁移，不报错）。
 */
export async function backfillChunkFts(db: SqlExecutor, bookId: string): Promise<number> {
  if (
    (
      await db.select<Array<{ name: string }>>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='chunk_fts'"
      )
    ).length === 0
  ) {
    return 0;
  }

  // 取该书全部 chunk（含已在 chunk_fts 里的），缺失判定挪到事务内的 INSERT ... WHERE
  // NOT EXISTS 里做，避免「先查缺失再插入」两步之间的竞态窗口。
  // 一并取 context_text：若已被上下文注释流程提前写入，分词口径需与
  // updateChunkContextsBatch 一致（context + 原文），否则这批 chunk 的 BM25 召回
  // 会缺失上下文增强信号。
  const rows = await db.select<Array<{ id: string; text: string; context_text: string | null }>>(
    'SELECT id, text, context_text FROM paragraph_chunks WHERE book_id = ?',
    [bookId]
  );

  await db.execute('BEGIN IMMEDIATE');
  let inserted = 0;
  try {
    for (const row of rows) {
      const tokens = tokenizeSource(row.text, row.context_text);
      // 存在性判定 + 插入合并为单条原子语句：同一 chunk 被并发调用两次时，
      // 第二条语句的 NOT EXISTS 判定与写入在同一事务内一次性求值，不会重复插入。
      const r = await db.execute(
        'INSERT INTO chunk_fts (tokens, chunk_id, book_id) ' +
          'SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM chunk_fts WHERE chunk_id = ?)',
        [tokens, row.id, bookId, row.id]
      );
      if (r.rowsAffected > 0) inserted += 1;
    }
    await db.execute('COMMIT');
  } catch (e) {
    await db.execute('ROLLBACK').catch(() => {});
    throw e;
  }

  return inserted;
}
