use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use sqlx::{Acquire, Row};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

mod article_images;
mod extension_server;
pub mod fts;
mod mcp_endpoint;
mod preview;
mod transcribe;
mod vector;

const KEYRING_SERVICE: &str = "reading-sby";
pub(crate) const DB_KEY: &str = "sqlite:reading-sby.db";

#[tauri::command]
fn get_api_key(provider: String) -> Result<String, String> {
    let entry = Entry::new(KEYRING_SERVICE, &provider).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(key) => Ok(key),
        Err(KeyringError::NoEntry) => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn set_api_key(provider: String, key: String) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, &provider).map_err(|e| e.to_string())?;
    if key.is_empty() {
        match entry.delete_credential() {
            Ok(_) | Err(KeyringError::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    } else {
        entry.set_password(&key).map_err(|e| e.to_string())
    }
}

// ── V2 数据结构（新脑图系统）────────────────────────────────────────────────

// ── V3 数据结构（语义分块）────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChapterChunkInput {
    id: String,
    book_id: String,
    chapter_href: String,
    chapter_title: Option<String>,
    char_count: i64,
    cfi_start: Option<String>,
    cfi_end: Option<String>,
    summary_order: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParagraphChunkInput {
    id: String,
    book_id: String,
    chapter_chunk_id: String,
    text: String,
    char_count: i64,
    cfi_start: Option<String>,
    cfi_end: Option<String>,
    seq: i64,
    /// C1 结构感知切块：该 chunk 属于某个被切成多块的结构组（列表/表格/引用/代码块）时非空，
    /// 同组多块共享同一 id；整组落单块或无结构信息时为 None。
    struct_group_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SentenceInputV2 {
    id: String,
    book_id: String,
    chapter_href: String,
    chunk_id: Option<String>,
    seq_in_chunk: Option<i64>,
    ordinal: i64,
    text: String,
    cfi_range: String,
    created_at: i64,
}

// ── V4 数据结构（向量存储）──────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkEmbeddingInput {
    chunk_id: String,
    book_id: String,
    embedding: Vec<f32>, // 前端原始 number[]（JSON f64）→ serde 窄化到 f32
    dim: i64,
    model: String,
    created_at: i64,
}


/// chunk_fts（BEV-377 第二步 FTS5 虚表）是否已就绪。迁移由前端 db.ts 在 getDb 时
/// 驱动，与 Rust 写入命令的调用时序解耦（正常时序迁移先行，但仍需防御老库场景）。
async fn chunk_fts_table_exists(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<bool, String> {
    let row = sqlx::query("SELECT name FROM sqlite_master WHERE type='table' AND name='chunk_fts'")
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| e.to_string())?;
    if row.is_none() {
        eprintln!("[fts] chunk_fts 表不存在，跳过本次 FTS 写入（等待迁移完成）");
    }
    Ok(row.is_some())
}

/// 原子写入一章的语义分块数据（chapter_chunk + paragraph_chunks + sentences）
/// 替代旧的 write_sentences_batch，支持三层数据结构
#[tauri::command]
async fn write_chapter_phase1(
    db_instances: State<'_, DbInstances>,
    chapter_chunk: ChapterChunkInput,
    paragraph_chunks: Vec<ParagraphChunkInput>,
    sentences: Vec<SentenceInputV2>,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let now = chrono_millis();

    // BEV-377 第二步：chunk_fts（FTS5 虚表）可能尚未迁移到位（老库 v54 迁移在前端
    // getDb 时才跑）。护栏：表不存在则本次跳过全部 FTS 读写，不让分块写入回滚。
    let fts_available = chunk_fts_table_exists(&mut tx).await?;

    // 1. 删除该章旧数据（幂等，支持重跑）
    //    先删 chunk_fts（依赖 paragraph_chunks 行还在，须在删 paragraph_chunks 之前）、
    //    再删 sentences（引用 paragraph_chunks）、paragraph_chunks，最后 chapter_chunks
    if fts_available {
        sqlx::query(
            "DELETE FROM chunk_fts WHERE chunk_id IN \
             (SELECT id FROM paragraph_chunks WHERE chapter_chunk_id IN \
              (SELECT id FROM chapter_chunks WHERE book_id = ? AND chapter_href = ?))"
        )
        .bind(&chapter_chunk.book_id)
        .bind(&chapter_chunk.chapter_href)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    sqlx::query(
        "DELETE FROM sentences WHERE book_id = ? AND chapter_href = ?"
    )
    .bind(&chapter_chunk.book_id)
    .bind(&chapter_chunk.chapter_href)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query(
        "DELETE FROM paragraph_chunks WHERE chapter_chunk_id IN \
         (SELECT id FROM chapter_chunks WHERE book_id = ? AND chapter_href = ?)"
    )
    .bind(&chapter_chunk.book_id)
    .bind(&chapter_chunk.chapter_href)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query(
        "DELETE FROM chapter_chunks WHERE book_id = ? AND chapter_href = ?"
    )
    .bind(&chapter_chunk.book_id)
    .bind(&chapter_chunk.chapter_href)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // 2. 插入 chapter_chunk
    sqlx::query(
        r#"
        INSERT OR IGNORE INTO chapter_chunks
          (id, book_id, chapter_href, chapter_title, char_count,
           cfi_start, cfi_end, summary_order, extraction_status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        "#,
    )
    .bind(&chapter_chunk.id)
    .bind(&chapter_chunk.book_id)
    .bind(&chapter_chunk.chapter_href)
    .bind(&chapter_chunk.chapter_title)
    .bind(chapter_chunk.char_count)
    .bind(&chapter_chunk.cfi_start)
    .bind(&chapter_chunk.cfi_end)
    .bind(chapter_chunk.summary_order)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // 3. 插入 paragraph_chunks
    for pc in &paragraph_chunks {
        sqlx::query(
            r#"
            INSERT OR IGNORE INTO paragraph_chunks
              (id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq, struct_group_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&pc.id)
        .bind(&pc.book_id)
        .bind(&pc.chapter_chunk_id)
        .bind(&pc.text)
        .bind(pc.char_count)
        .bind(&pc.cfi_start)
        .bind(&pc.cfi_end)
        .bind(pc.seq)
        .bind(&pc.struct_group_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        if fts_available {
            sqlx::query(
                "INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?, ?, ?)"
            )
            .bind(fts::fts_tokenize(&pc.text))
            .bind(&pc.id)
            .bind(&pc.book_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    // 4. 插入 sentences（带 chunk_id / seq_in_chunk）
    for s in &sentences {
        sqlx::query(
            r#"
            INSERT OR IGNORE INTO sentences
              (id, book_id, chapter_href, chunk_id, seq_in_chunk, ordinal, text, cfi_range, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&s.id)
        .bind(&s.book_id)
        .bind(&s.chapter_href)
        .bind(&s.chunk_id)
        .bind(s.seq_in_chunk)
        .bind(s.ordinal)
        .bind(&s.text)
        .bind(&s.cfi_range)
        .bind(s.created_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    // 5. 触碰 mm_book_status（确保记录存在）
    sqlx::query(
        r#"
        INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, created_at, updated_at)
        VALUES (?, 0, 0, ?, ?)
        ON CONFLICT(book_id) DO UPDATE SET updated_at = excluded.updated_at
        "#,
    )
    .bind(&chapter_chunk.book_id)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())
}

/// chunk_embeddings upsert SQL（命令与集成测试共用，避免 SQL 漂移）。
const UPSERT_CHUNK_EMBEDDING_SQL: &str = r#"
    INSERT INTO chunk_embeddings
      (chunk_id, book_id, embedding, dim, model, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(chunk_id) DO UPDATE SET
      embedding  = excluded.embedding,
      dim        = excluded.dim,
      model      = excluded.model,
      created_at = excluded.created_at
"#;

/// 批量写入 chunk 向量（upsert，单事务原子）。
/// 同一 chunk_id 重复写走 ON CONFLICT 更新，支持 BEV-40 重试 / 换模型 / 重提取。
/// 写入前校验 embedding 维度与 dim 一致，拒绝脏向量。
#[tauri::command]
async fn write_chunk_embeddings_batch(
    db_instances: State<'_, DbInstances>,
    embeddings: Vec<ChunkEmbeddingInput>,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    for e in &embeddings {
        vector::check_dim(e.embedding.len(), e.dim)
            .map_err(|msg| format!("chunk {}: {msg}", e.chunk_id))?;
        let blob = vector::f32_to_blob(&e.embedding);
        sqlx::query(UPSERT_CHUNK_EMBEDDING_SQL)
            .bind(&e.chunk_id)
            .bind(&e.book_id)
            .bind(blob)
            .bind(e.dim)
            .bind(&e.model)
            .bind(e.created_at)
            .execute(&mut *tx)
            .await
            .map_err(|err| err.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())
}

/// 单条检索命中：chunk 主键 + cosine 相似度。前端据 chunk_id 回填 paragraph_chunks。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChunkScore {
    chunk_id: String,
    score: f32,
}

/// 检索结果：top-k 命中 + 因损坏/维度不符被跳过的向量条数（供前端记日志）。
#[derive(Serialize)]
struct SearchResult {
    results: Vec<ChunkScore>,
    skipped: usize,
}

/// 在给定连接池上对一本书做 top-k cosine 检索（命令与集成测试共用，避免逻辑漂移）。
/// 逐行用该行 `dim` 解码；query 维度与某行不符或 BLOB 损坏 → eprintln 跳过并计数，
/// 不让单条脏数据拖垮整次检索（BEV-41 评审决策）。
#[cfg(test)]
async fn search_similar_in_pool(
    pool: &sqlx::SqlitePool,
    book_id: &str,
    query_embedding: &[f32],
    top_k: i64,
) -> Result<SearchResult, String> {
    search_similar_in_scope(pool, book_id, query_embedding, top_k, None).await
}

async fn search_similar_in_scope(
    pool: &sqlx::SqlitePool,
    book_id: &str,
    query_embedding: &[f32],
    top_k: i64,
    chapter_chunk_ids: Option<&[String]>,
) -> Result<SearchResult, String> {
    if query_embedding.is_empty() {
        return Err("query_embedding 为空".to_string());
    }
    if top_k <= 0 {
        return Ok(SearchResult { results: Vec::new(), skipped: 0 });
    }

    let mut query = sqlx::QueryBuilder::new(
        "SELECT e.chunk_id, e.embedding, e.dim FROM chunk_embeddings e ",
    );
    if chapter_chunk_ids.is_some() {
        query.push("JOIN paragraph_chunks p ON p.id = e.chunk_id ");
    }
    query.push("WHERE e.book_id = ");
    query.push_bind(book_id);
    if let Some(ids) = chapter_chunk_ids {
        query.push(" AND p.chapter_chunk_id IN (");
        let mut separated = query.separated(", ");
        for id in ids {
            separated.push_bind(id);
        }
        separated.push_unseparated(")");
    }
    let rows = query.build().fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut scored: Vec<ChunkScore> = Vec::with_capacity(rows.len());
    let mut skipped = 0usize;
    for row in rows {
        let chunk_id: String = row.get("chunk_id");
        let blob: Vec<u8> = row.get("embedding");
        let dim: i64 = row.get("dim");

        if query_embedding.len() as i64 != dim {
            eprintln!(
                "[search] 跳过 chunk={chunk_id}: query 维度 {} 与存储 dim {dim} 不符",
                query_embedding.len()
            );
            skipped += 1;
            continue;
        }
        match vector::blob_to_f32(&blob, dim as usize) {
            Ok(v) => {
                let score = vector::cosine_similarity(query_embedding, &v);
                scored.push(ChunkScore { chunk_id, score });
            }
            Err(e) => {
                eprintln!("[search] 跳过损坏向量 chunk={chunk_id}: {e}");
                skipped += 1;
            }
        }
    }

    // 按 score 降序，取前 top_k（不足则全返回）
    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(top_k as usize);

    Ok(SearchResult { results: scored, skipped })
}

/// 语义检索：传入 query 向量（前端经 embeddingService 生成的原始 number[]），
/// 加载该书所有 chunk 向量算 top-k cosine，返回 {chunkId, score}。
/// 文本/CFI 回填由前端据 chunk_id 查 paragraph_chunks 完成（Rust 只碰向量）。
#[tauri::command]
async fn search_similar_chunks(
    db_instances: State<'_, DbInstances>,
    book_id: String,
    query_embedding: Vec<f32>,
    top_k: i64,
    chapter_chunk_ids: Option<Vec<String>>,
) -> Result<SearchResult, String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    search_similar_in_scope(
        pool,
        &book_id,
        &query_embedding,
        top_k,
        chapter_chunk_ids.as_deref(),
    ).await
}

// ── BEV-377 第二步：BM25（FTS5）检索通路 ─────────────────────────────────────
// 与向量检索并列的第二路召回，二者经 RRF 在前端融合。分词/建表见 fts 模块 +
// v54 迁移；这里只管查询与存量补齐，静默降级风格与向量检索一致（表/语法异常
// 不算连接级故障，返回空结果而非 Err）。

/// FTS 检索结果：命中 + score（bm25 排名转正，越大越相关，与 cosine 口径一致）。
#[derive(Serialize)]
struct FtsSearchResult {
    results: Vec<ChunkScore>,
}

/// BM25 全文检索：query 经 fts_tokenize 分词后按 OR 拼 MATCH 表达式检索该书的 chunk_fts。
/// 空 tokens / 表不存在 / MATCH 语法出错均返回空结果（不视为连接级故障，不 Err）。
#[tauri::command]
async fn search_chunks_fts(
    db_instances: State<'_, DbInstances>,
    book_id: String,
    query: String,
    top_k: i64,
    chapter_chunk_ids: Option<Vec<String>>,
) -> Result<FtsSearchResult, String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;

    let tokens = fts::fts_tokenize(&query);
    if tokens.is_empty() || top_k <= 0 {
        return Ok(FtsSearchResult { results: Vec::new() });
    }

    // 各 token 用双引号包裹（FTS5 短语语法），OR 连接——防查询词里混入 FTS5
    // 语法保留字符（如 "-"、"*"）时整条 MATCH 表达式解析失败。
    let match_expr = tokens
        .split(' ')
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ");

    let mut query = sqlx::QueryBuilder::new(
        "SELECT chunk_id, bm25(chunk_fts) AS rank FROM chunk_fts WHERE book_id = ",
    );
    query.push_bind(&book_id);
    query.push(" AND chunk_fts MATCH ");
    query.push_bind(&match_expr);
    if let Some(ids) = chapter_chunk_ids.as_deref() {
        query.push(" AND chunk_id IN (SELECT id FROM paragraph_chunks WHERE chapter_chunk_id IN (");
        let mut separated = query.separated(", ");
        for id in ids {
            separated.push_bind(id);
        }
        separated.push_unseparated("))");
    }
    query.push(" ORDER BY rank LIMIT ");
    query.push_bind(top_k);
    let rows = match query.build().fetch_all(pool).await {
        Ok(rows) => rows,
        Err(e) => {
            eprintln!("[fts] search_chunks_fts 降级为空（表未就绪或 MATCH 语法异常）: {e}");
            return Ok(FtsSearchResult { results: Vec::new() });
        }
    };

    let results = rows
        .into_iter()
        .map(|row| {
            let chunk_id: String = row.get("chunk_id");
            let rank: f64 = row.get("rank");
            ChunkScore {
                chunk_id,
                score: -rank as f32, // bm25 越小越相关，取负让越大越相关（对齐 cosine 口径）
            }
        })
        .collect();

    Ok(FtsSearchResult { results })
}

/// 存量补齐：为已建库但尚未有 chunk_fts 行的 paragraph_chunks 补插分词记录。
/// 幂等（INSERT...WHERE NOT EXISTS）；表不存在返回 0（等待迁移，不报错）。
/// 与命令入口拆开、直接吃 pool，供测试直接驱动（同 update_chunk_contexts_in_pool 口径）。
async fn backfill_chunk_fts_in_pool(
    pool: &sqlx::SqlitePool,
    book_id: &str,
) -> Result<usize, String> {
    let table_exists = sqlx::query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='chunk_fts'"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .is_some();
    if !table_exists {
        return Ok(0);
    }

    // 取该书全部 chunk（含已在 chunk_fts 里的），缺失判定挪到事务内的 INSERT...WHERE
    // NOT EXISTS 里做（见下），避免「先查缺失再插入」两步之间的竞态窗口。
    // 一并取 context_text：若已被上下文注释流程提前写入，分词口径需与
    // update_chunk_contexts_in_pool 一致（context + 原文），否则这批 chunk 的 BM25
    // 召回会缺失上下文增强信号。
    let rows = sqlx::query("SELECT id, text, context_text FROM paragraph_chunks WHERE book_id = ?1")
        .bind(book_id)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let mut inserted = 0usize;
    for row in &rows {
        let chunk_id: String = row.get("id");
        let text: String = row.get("text");
        let context_text: Option<String> = row.get("context_text");
        // C4：分词前先剥掉 context_text 开头的旧版书名前缀（章题保留，见 fts::strip_book_title_prefix）。
        let tokenize_source = match context_text {
            Some(ctx) if !ctx.is_empty() => {
                format!("{}\n{}", fts::strip_book_title_prefix(&ctx), text)
            }
            _ => text,
        };
        let tokens = fts::fts_tokenize(&tokenize_source);
        // 存在性判定 + 插入合并为单条原子语句：同一 chunk 被并发调用两次时，
        // 第二条语句的 NOT EXISTS 判定与写入在同一事务内一次性求值，不会各自读到
        // 「缺失」而重复插入。
        let result = sqlx::query(
            "INSERT INTO chunk_fts (tokens, chunk_id, book_id) \
             SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM chunk_fts WHERE chunk_id = ?2)",
        )
        .bind(tokens)
        .bind(&chunk_id)
        .bind(book_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if result.rows_affected() > 0 {
            inserted += 1;
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(inserted)
}

#[tauri::command]
async fn backfill_chunk_fts(
    db_instances: State<'_, DbInstances>,
    book_id: String,
) -> Result<usize, String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    backfill_chunk_fts_in_pool(pool, &book_id).await
}

// ── BEV-377 第三步：上下文注释（Contextual Retrieval）落库 ───────────────────
// context_text 由前端 contextAnnotationService 逐章调 LLM 生成，这里只管落库：
// 写 paragraph_chunks.context_text，并同步刷新 chunk_fts.tokens（若表已就绪）——
// 三路索引（embedding/FTS/rerank）统一以 context_text + 原 text 参与检索。

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkContextInput {
    chunk_id: String,
    book_id: String,
    context_text: String,
}

/// 批量写入 chunk 的上下文注释（单事务逐条），命令与测试共用（避免逻辑漂移，同
/// search_similar_in_pool 口径）：
/// 1. UPDATE paragraph_chunks.context_text
/// 2. chunk_fts 已就绪时，取该行原 text 与新 context_text 拼接重新分词，UPDATE tokens
async fn update_chunk_contexts_in_pool(
    pool: &sqlx::SqlitePool,
    items: &[ChunkContextInput],
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    let fts_available = chunk_fts_table_exists(&mut tx).await?;

    for item in items {
        sqlx::query("UPDATE paragraph_chunks SET context_text = ?1 WHERE id = ?2")
            .bind(&item.context_text)
            .bind(&item.chunk_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

        if fts_available {
            let row = sqlx::query("SELECT text FROM paragraph_chunks WHERE id = ?1")
                .bind(&item.chunk_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            if let Some(row) = row {
                let text: String = row.get("text");
                // C4：同上，分词前先剥掉 context_text 开头的旧版书名前缀。
                let tokens = fts::fts_tokenize(&format!(
                    "{}\n{}",
                    fts::strip_book_title_prefix(&item.context_text),
                    text
                ));
                let result = sqlx::query("UPDATE chunk_fts SET tokens = ?1 WHERE chunk_id = ?2")
                    .bind(tokens.clone())
                    .bind(&item.chunk_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
                if result.rows_affected() == 0 {
                    // 该 chunk 在 chunk_fts 里本来就没有行（老库从未跑过 backfill_chunk_fts）：
                    // 裸 UPDATE 会静默丢失这次更新——改走 INSERT 兜底，避免 BM25 永远召回不到它。
                    sqlx::query(
                        "INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?1, ?2, ?3)",
                    )
                    .bind(tokens)
                    .bind(&item.chunk_id)
                    .bind(&item.book_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }
        }
    }

    tx.commit().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn update_chunk_contexts_batch(
    db_instances: State<'_, DbInstances>,
    items: Vec<ChunkContextInput>,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    update_chunk_contexts_in_pool(pool, &items).await
}

// ── BEV-295：簇向量（cluster_embeddings）写入与检索 ──────────────────────────
// 落位两阶段「召回 → 精判」的阶段一。与 chunk_embeddings 同一套 vector:: 编解码，
// 但表访问独立（每种实体一张向量表的既有模式，参照 kg_node_embeddings）。

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClusterEmbeddingInput {
    cluster_id: String,
    embedding: Vec<f32>,
    dim: i64,
    model: String,
    created_at: i64,
}

const UPSERT_CLUSTER_EMBEDDING_SQL: &str = r#"
    INSERT INTO cluster_embeddings
      (cluster_id, embedding, dim, model, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(cluster_id) DO UPDATE SET
      embedding  = excluded.embedding,
      dim        = excluded.dim,
      model      = excluded.model,
      created_at = excluded.created_at
"#;

/// 批量写入簇向量（upsert，单事务原子）。整合重写/标题变更后重写同一 cluster_id 即覆盖。
#[tauri::command]
async fn write_cluster_embeddings_batch(
    db_instances: State<'_, DbInstances>,
    embeddings: Vec<ClusterEmbeddingInput>,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    for e in &embeddings {
        vector::check_dim(e.embedding.len(), e.dim)
            .map_err(|msg| format!("cluster {}: {msg}", e.cluster_id))?;
        let blob = vector::f32_to_blob(&e.embedding);
        sqlx::query(UPSERT_CLUSTER_EMBEDDING_SQL)
            .bind(&e.cluster_id)
            .bind(blob)
            .bind(e.dim)
            .bind(&e.model)
            .bind(e.created_at)
            .execute(&mut *tx)
            .await
            .map_err(|err| err.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())
}

/// 簇检索命中：簇主键 + cosine 相似度。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterScore {
    cluster_id: String,
    score: f32,
}

/// 簇检索结果：top-k 命中 + 跳过的脏向量数 + 池内没有向量的簇 id（供前端懒回填）。
#[derive(Serialize)]
struct ClusterSearchResult {
    results: Vec<ClusterScore>,
    skipped: usize,
    missing: Vec<String>,
}

/// 在给定簇 id 池内做 top-k cosine 检索。锚定过滤（book/project、排除同批兄弟簇）由前端
/// 圈定 cluster_ids 完成，Rust 只碰向量。池内无向量的簇进 missing（不计 skipped）。
#[tauri::command]
async fn search_similar_clusters(
    db_instances: State<'_, DbInstances>,
    cluster_ids: Vec<String>,
    query_embedding: Vec<f32>,
    top_k: i64,
) -> Result<ClusterSearchResult, String> {
    if query_embedding.is_empty() {
        return Err("query_embedding 为空".to_string());
    }
    if top_k <= 0 || cluster_ids.is_empty() {
        return Ok(ClusterSearchResult { results: Vec::new(), skipped: 0, missing: cluster_ids });
    }

    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;

    let placeholders = vec!["?"; cluster_ids.len()].join(", ");
    let sql = format!(
        "SELECT cluster_id, embedding, dim FROM cluster_embeddings WHERE cluster_id IN ({placeholders})"
    );
    let mut q = sqlx::query(&sql);
    for id in &cluster_ids {
        q = q.bind(id);
    }
    let rows = q.fetch_all(pool).await.map_err(|e| e.to_string())?;

    let mut found: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut scored: Vec<ClusterScore> = Vec::with_capacity(rows.len());
    let mut skipped = 0usize;
    for row in rows {
        let cluster_id: String = row.get("cluster_id");
        let blob: Vec<u8> = row.get("embedding");
        let dim: i64 = row.get("dim");
        found.insert(cluster_id.clone());

        if query_embedding.len() as i64 != dim {
            eprintln!(
                "[cluster-search] 跳过 cluster={cluster_id}: query 维度 {} 与存储 dim {dim} 不符",
                query_embedding.len()
            );
            skipped += 1;
            continue;
        }
        match vector::blob_to_f32(&blob, dim as usize) {
            Ok(v) => {
                let score = vector::cosine_similarity(&query_embedding, &v);
                scored.push(ClusterScore { cluster_id, score });
            }
            Err(e) => {
                eprintln!("[cluster-search] 跳过损坏向量 cluster={cluster_id}: {e}");
                skipped += 1;
            }
        }
    }

    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(top_k as usize);

    let missing: Vec<String> = cluster_ids
        .into_iter()
        .filter(|id| !found.contains(id))
        .collect();

    Ok(ClusterSearchResult { results: scored, skipped, missing })
}

// ── BEV-172 / A-4：项目派生副本（fork）原子命令 ───────────────────────────────
// 多表联动写（建副本 + 写 override + 改研究边），前端跨 execute 事务在本库不可靠，
// 故走 Rust + sqlx 事务，复刻 write_chapter_phase1 的连接池 + 事务范式：半途失败整体回滚。

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForkNodeInput {
    project_id: String,
    original_node_id: String,
    copy_id: String,
    label: String,
    detail_json: Option<String>,
    created_at: i64,
    now: i64,
}

/// 议题1 派生：在 project 锚下把一个引用（book 锚）节点复制为项目原生副本（带首次编辑内容）
/// + 写 `kind='derive'` override（原引用节点在本项目隐藏并指向副本）
/// + 把本项目研究边（project 锚）指向原节点的端点改连到副本。整个过程单事务原子。
#[tauri::command]
async fn fork_canvas_node(
    db_instances: State<'_, DbInstances>,
    input: ForkNodeInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    fork_node_in_pool(pool, &input).await
}

/// fork 的事务逻辑（命令与集成测试共用，避免 SQL 漂移）。
async fn fork_node_in_pool(pool: &sqlx::SqlitePool, input: &ForkNodeInput) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    // 1. 校验原节点：存在、未软删，且为 book 锚（引用节点）
    let row = sqlx::query("SELECT book_id FROM canvas_nodes WHERE id = ? AND is_deleted = 0")
        .bind(&input.original_node_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let book_id: Option<String> = match row {
        Some(r) => r.try_get("book_id").map_err(|e| e.to_string())?,
        None => return Err("派生失败：原节点不存在或已删除".into()),
    };
    if book_id.is_none() {
        return Err("派生失败：仅引用（书锚）节点可派生".into());
    }

    // 2. 防重复 fork：该项目下原节点不应已有 override
    let exists =
        sqlx::query("SELECT 1 FROM project_node_overrides WHERE project_id = ? AND original_node_id = ?")
            .bind(&input.project_id)
            .bind(&input.original_node_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if exists.is_some() {
        return Err("派生失败：该节点在本项目已有覆写".into());
    }

    // 3. 插入项目锚副本（book_id=NULL，project_id 锚，derived_from 溯源，用户态）
    sqlx::query(
        r#"
        INSERT INTO canvas_nodes
          (id, book_id, project_id, cluster_id, label, detail_json, node_source,
           position_x, position_y, position_locked, is_deleted, derived_from_node_id, created_at)
        VALUES (?, NULL, ?, NULL, ?, ?, 'user', 0, 0, 0, 0, ?, ?)
        "#,
    )
    .bind(&input.copy_id)
    .bind(&input.project_id)
    .bind(&input.label)
    .bind(&input.detail_json)
    .bind(&input.original_node_id)
    .bind(input.created_at)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // 4. 写 derive override（原引用节点在本项目隐藏、指向副本）
    sqlx::query(
        r#"
        INSERT INTO project_node_overrides
          (project_id, original_node_id, kind, replacement_node_id, created_at)
        VALUES (?, ?, 'derive', ?, ?)
        "#,
    )
    .bind(&input.project_id)
    .bind(&input.original_node_id)
    .bind(&input.copy_id)
    .bind(input.now)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // 5. 把本项目研究边（project 锚）指向原节点的端点改连到副本（决策1：只动 project 锚边，book 锚边不碰）
    sqlx::query(
        "UPDATE canvas_edges SET source_node_id = ? \
         WHERE project_id = ? AND source_kind = 'node' AND source_node_id = ?",
    )
    .bind(&input.copy_id)
    .bind(&input.project_id)
    .bind(&input.original_node_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query(
        "UPDATE canvas_edges SET target_node_id = ? \
         WHERE project_id = ? AND target_kind = 'node' AND target_node_id = ?",
    )
    .bind(&input.copy_id)
    .bind(&input.project_id)
    .bind(&input.original_node_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UnforkNodeInput {
    project_id: String,
    original_node_id: String,
}

/// 撤销 fork：把研究边端点还原回原节点 + 删副本 + 删 derive override → 恢复引用态。单事务原子。
/// 备注（P2-6）：以"副本仍属纯净派生态"为前提；副本上后加的 net-new 研究边一并还原到原节点。
#[tauri::command]
async fn unfork_canvas_node(
    db_instances: State<'_, DbInstances>,
    input: UnforkNodeInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    unfork_node_in_pool(pool, &input).await
}

/// unfork 的事务逻辑（命令与集成测试共用，避免 SQL 漂移）。
async fn unfork_node_in_pool(pool: &sqlx::SqlitePool, input: &UnforkNodeInput) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    // 1. 找 derive override → 副本 id
    let row = sqlx::query(
        "SELECT replacement_node_id FROM project_node_overrides \
         WHERE project_id = ? AND original_node_id = ? AND kind = 'derive'",
    )
    .bind(&input.project_id)
    .bind(&input.original_node_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let copy_id: String = match row {
        Some(r) => {
            let v: Option<String> = r.try_get("replacement_node_id").map_err(|e| e.to_string())?;
            v.ok_or_else(|| "撤销失败：派生记录缺副本指向".to_string())?
        }
        None => return Err("撤销失败：未找到派生记录".into()),
    };

    // 2. 研究边端点还原回原节点（与 fork 第 5 步反向）
    sqlx::query(
        "UPDATE canvas_edges SET source_node_id = ? \
         WHERE project_id = ? AND source_kind = 'node' AND source_node_id = ?",
    )
    .bind(&input.original_node_id)
    .bind(&input.project_id)
    .bind(&copy_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query(
        "UPDATE canvas_edges SET target_node_id = ? \
         WHERE project_id = ? AND target_kind = 'node' AND target_node_id = ?",
    )
    .bind(&input.original_node_id)
    .bind(&input.project_id)
    .bind(&copy_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // 3. 删副本节点
    sqlx::query("DELETE FROM canvas_nodes WHERE id = ?")
        .bind(&copy_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // 4. 删 override 行 → 恢复引用态
    sqlx::query("DELETE FROM project_node_overrides WHERE project_id = ? AND original_node_id = ?")
        .bind(&input.project_id)
        .bind(&input.original_node_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())
}

// ── 大纲 2.0 / 阶段 2b：ChangeSet 执行器的跨表原子写 ──────────────────────────
// 变更计划里绝大多数操作一条 SQL 就写完（建章 = 插一行岛、补材料 = 插一行材料、
// 移动 = 改一行簇），留在 TS 侧；只有三种操作跨表多步，前端跨 execute 的手动
// BEGIN/COMMIT 在连接池上不可靠，故整体搬进 Rust 单事务（同 fork_canvas_node 范式）：
//   create_node   新增观点 / 问题 = 1 簇 + 1 节点 + 来源记账（PRD 决策 13：陈述句写簇标题，
//                 节点标签镜像同一句）——半途失败会留下「有簇没节点」的空壳卡。
//   rewrite_node  改写陈述 = 改簇标题 + 镜像改节点标签——半途失败两处文字会打架。
//   delete_node   删节点 = 删边 + 删材料 + 删节点 + 删来源记账 + 删簇——半途失败留孤儿。
// 三者共用一个命令：它们是同一件事（对一个大纲节点的整体写入）的三种形态，拆成三个命令
// 只会让 TS 侧多三个入口。写入用 INSERT OR REPLACE：执行器给的是预分配 id，崩溃续跑
// 会拿同一个 id 重放同一条操作，覆盖写才幂等。

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutlineCreateNodeInput {
    /// 研究主题（projects.id）= 新簇 / 新节点的 project 锚
    topic_id: String,
    cluster_id: String,
    node_id: String,
    /// 观点陈述 / 问题陈述（同时写簇标题与节点标签）
    text: String,
    /// 'claim' | 'question'
    node_kind: String,
    /// 顶层节点所属章（岛）；挂在别的节点下时为 None（子簇随父簇所属岛）
    island_id: Option<String>,
    parent_cluster_id: Option<String>,
    sort_key: Option<f64>,
    /// 主来源消息（写 canvas_clusters.source_message_id）
    source_message_id: Option<String>,
    /// 其余来源消息（写 cluster_merged_sources，保住 since_last 总结边界）
    extra_source_message_ids: Vec<String>,
    created_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutlineRewriteNodeInput {
    cluster_id: String,
    /// 新的簇标题（观点陈述）
    title: Option<String>,
    /// 新的节点标签；仅当该簇恰好只有一个存活节点时镜像写入（存量多节点旧卡不动）
    label: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutlineDeleteNodeInput {
    cluster_id: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum OutlineChangeOpInput {
    CreateNode(OutlineCreateNodeInput),
    RewriteNode(OutlineRewriteNodeInput),
    DeleteNode(OutlineDeleteNodeInput),
}

/// 大纲 2.0 变更执行器的跨表原子写（三种形态，见上方注释）。
#[tauri::command]
async fn apply_outline_change_op(
    db_instances: State<'_, DbInstances>,
    input: OutlineChangeOpInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    apply_outline_change_op_in_pool(pool, &input).await
}

/// 变更操作的事务逻辑（命令与集成测试共用，避免 SQL 漂移）。
async fn apply_outline_change_op_in_pool(
    pool: &sqlx::SqlitePool,
    input: &OutlineChangeOpInput,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    match input {
        OutlineChangeOpInput::CreateNode(i) => {
            sqlx::query(
                r#"
                INSERT OR REPLACE INTO canvas_clusters
                  (id, book_id, project_id, source_message_id, title, cluster_source, archetype,
                   parent_cluster_id, island_id, sort_key, node_kind,
                   position_x, position_y, position_locked, is_deleted, created_at)
                VALUES (?, NULL, ?, ?, ?, 'ai', 'card', ?, ?, ?, ?, 0, 0, 0, 0, ?)
                "#,
            )
            .bind(&i.cluster_id)
            .bind(&i.topic_id)
            .bind(&i.source_message_id)
            .bind(&i.text)
            .bind(&i.parent_cluster_id)
            .bind(&i.island_id)
            .bind(i.sort_key)
            .bind(&i.node_kind)
            .bind(i.created_at)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            sqlx::query(
                r#"
                INSERT OR REPLACE INTO canvas_nodes
                  (id, book_id, project_id, cluster_id, birth_batch_id, label, detail_json,
                   node_source, position_x, position_y, position_locked, is_deleted, created_at)
                VALUES (?, NULL, ?, ?, ?, ?, NULL, 'ai', 0, 0, 0, 0, ?)
                "#,
            )
            .bind(&i.node_id)
            .bind(&i.topic_id)
            .bind(&i.cluster_id)
            .bind(&i.cluster_id)
            .bind(&i.text)
            .bind(i.created_at)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            for message_id in &i.extra_source_message_ids {
                sqlx::query(
                    "INSERT OR IGNORE INTO cluster_merged_sources (cluster_id, message_id, created_at) VALUES (?, ?, ?)",
                )
                .bind(&i.cluster_id)
                .bind(message_id)
                .bind(i.created_at)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
        }
        OutlineChangeOpInput::RewriteNode(i) => {
            sqlx::query("UPDATE canvas_clusters SET title = ? WHERE id = ?")
                .bind(&i.title)
                .bind(&i.cluster_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            // 一簇一节点的新形态才镜像；存量多节点旧卡只改簇标题，不动它的板块
            sqlx::query(
                "UPDATE canvas_nodes SET label = ? WHERE cluster_id = ? AND is_deleted = 0 \
                 AND (SELECT COUNT(*) FROM canvas_nodes WHERE cluster_id = ? AND is_deleted = 0) = 1",
            )
            .bind(&i.label)
            .bind(&i.cluster_id)
            .bind(&i.cluster_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        OutlineChangeOpInput::DeleteNode(i) => {
            // 顺序照 canvas/clusters.ts deleteCluster：边 → 材料 → 节点 → 附属记账 → 簇本身。
            // 空岛回收不在此列——章节由 create_chapter / 用户显式管理，删掉最后一个节点不该连章一起没。
            for sql in [
                "DELETE FROM canvas_edges WHERE (source_kind = 'node' AND source_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?)) \
                 OR (target_kind = 'node' AND target_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))",
            ] {
                sqlx::query(sql)
                    .bind(&i.cluster_id)
                    .bind(&i.cluster_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            for sql in [
                "DELETE FROM canvas_edges WHERE (source_kind = 'cluster' AND source_node_id = ?) OR (target_kind = 'cluster' AND target_node_id = ?)",
            ] {
                sqlx::query(sql)
                    .bind(&i.cluster_id)
                    .bind(&i.cluster_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            for sql in [
                "DELETE FROM canvas_materials WHERE cluster_id = ?",
                "DELETE FROM canvas_nodes WHERE cluster_id = ?",
                "DELETE FROM cluster_embeddings WHERE cluster_id = ?",
                "DELETE FROM cluster_merged_sources WHERE cluster_id = ?",
                "DELETE FROM canvas_clusters WHERE id = ?",
            ] {
                sqlx::query(sql)
                    .bind(&i.cluster_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    tx.commit().await.map_err(|e| e.to_string())
}

// ── BEV-173 / A-5：删书降级（应用层原子）──────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteBookInput {
    book_id: String,
}

/// 删一本书：软删该书的 canvas 书锚行（节点/簇/边，`is_deleted=1`）+ 清悬空 `project_books`
/// 成员行 + `DELETE books`（经 FK CASCADE 清 content_raw / chunks / translations / kg_* 子表）。
/// project 锚的研究产出（归纳节点/连线/fork 副本）不被触及——「内容随来源走、思考永远留下」。
/// CASCADE 需 FK 开启；`PRAGMA foreign_keys` 是 per-connection 且事务内设置无效，故先在
/// 取到的连接上（事务外）置 ON，再在同一连接开事务。
#[tauri::command]
async fn delete_book_with_degrade(
    db_instances: State<'_, DbInstances>,
    input: DeleteBookInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    delete_book_in_pool(pool, &input.book_id).await
}

/// 删书降级的事务逻辑（命令与集成测试共用，避免 SQL 漂移）。
async fn delete_book_in_pool(pool: &sqlx::SqlitePool, book_id: &str) -> Result<(), String> {
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;

    let mut tx = conn.begin().await.map_err(|e| e.to_string())?;

    // 1. 软删书锚 canvas 行（节点/簇/边）；project 锚行（book_id IS NULL）不受影响
    for sql in [
        "UPDATE canvas_nodes    SET is_deleted = 1 WHERE book_id = ? AND is_deleted = 0",
        "UPDATE canvas_clusters SET is_deleted = 1 WHERE book_id = ? AND is_deleted = 0",
        "UPDATE canvas_edges    SET is_deleted = 1 WHERE book_id = ? AND is_deleted = 0",
    ] {
        sqlx::query(sql)
            .bind(book_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }

    // 2. 清该书在各项目的引用成员行（避免悬空 project_books）
    sqlx::query("DELETE FROM project_books WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // 2b. 清该书在 canvas_node_sources 中的孤儿行（无 FK，代码维护完整性 —— BEV-244）
    sqlx::query("DELETE FROM canvas_node_sources WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // 3. 删书本体 —— FK CASCADE 清 content_raw / chunks / translations / kg_* 等子表
    sqlx::query("DELETE FROM books WHERE id = ?")
        .bind(book_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())
}

// ── BEV-194 / ①：删除主题（硬删，含项目层降级）原子命令 ──────────────────────────
// 「主题即研究」概念合并后，删除主题是唯一的破坏性操作（取代旧「解散项目 + 删主题」两套）：
//   1. 该主题名下所有项目（含历史软删）连同其 project 锚画布产出（归纳/用户节点/跨书连线/
//      领地/内容节点）整体硬删 —— project_id 在 canvas_* 是裸列、无 FK，须按 project_id 显式删；
//      project_books / project_node_* / canvas_layout / synthesis_sources 也是无 FK 裸表，硬删
//      须显式清，否则留孤儿。
//   2. 成员书 topic_id→NULL 回未分类（书本体与其数据键在 book_id，永不丢）。
//   3. 删 topics 行。
// 决策（BEV-194 方案 2）：硬删、无撤销；破坏面已足够温和（书及其数据全留）。多表破坏性写需
// 原子性，故走 Rust 单事务（同 delete_book / dissolve 范式）。CASCADE（canvas_nodes.cluster_id）
// 需 FK 开启；PRAGMA foreign_keys 是 per-connection 且事务内设置无效，故先在
// 取到的连接上（事务外）置 ON，再在同一连接开事务。
#[tauri::command]
async fn delete_topic_with_degrade(
    db_instances: State<'_, DbInstances>,
    topic_id: String,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    delete_topic_in_pool(pool, &topic_id).await
}

/// 删主题降级的事务逻辑（命令与集成测试共用，避免 SQL 漂移）。
async fn delete_topic_in_pool(pool: &sqlx::SqlitePool, topic_id: &str) -> Result<(), String> {
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;

    let mut tx = conn.begin().await.map_err(|e| e.to_string())?;

    // 1. 该主题名下所有项目（含历史软删行）——逐个硬删其项目层全部数据
    let project_rows = sqlx::query("SELECT id FROM projects WHERE source_topic_id = ?")
        .bind(topic_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    for row in &project_rows {
        let pid: String = row.get("id");
        // 项目锚关联行 + 画布产出。synthesis_sources 须在删 canvas_nodes 前清（靠子查询取节点）；
        // 删 canvas_clusters 会经 cluster_id CASCADE 连带删簇内节点，剩余游离节点由其后显式删收尾。
        for sql in [
            "DELETE FROM synthesis_sources WHERE synth_node_id IN (SELECT id FROM canvas_nodes WHERE project_id = ?)",
            "DELETE FROM canvas_layout WHERE scope_kind = 'project' AND scope_id = ?",
            "DELETE FROM project_node_inclusions WHERE project_id = ?",
            "DELETE FROM project_node_overrides  WHERE project_id = ?",
            "DELETE FROM project_books           WHERE project_id = ?",
            "DELETE FROM canvas_edges            WHERE project_id = ?",
            // 删簇前清理关联的无 FK 表（cluster_merged_sources、cluster_embeddings），防孤儿行
            "DELETE FROM cluster_merged_sources WHERE cluster_id IN (SELECT id FROM canvas_clusters WHERE project_id = ?)",
            "DELETE FROM cluster_embeddings     WHERE cluster_id IN (SELECT id FROM canvas_clusters WHERE project_id = ?)",
            "DELETE FROM canvas_clusters         WHERE project_id = ?",
            "DELETE FROM canvas_nodes            WHERE project_id = ?",
        ] {
            sqlx::query(sql)
                .bind(&pid)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    // 2. 删项目行
    sqlx::query("DELETE FROM projects WHERE source_topic_id = ?")
        .bind(topic_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // 3. 成员书回未分类（topic_source 置 'ai' 交还 AI 重聚类）；书本体与数据不动
    sqlx::query("UPDATE books SET topic_id = NULL, topic_source = 'ai' WHERE topic_id = ?")
        .bind(topic_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // 4. 删主题
    sqlx::query("DELETE FROM topics WHERE id = ?")
        .bind(topic_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())
}

// ── BEV-298 / P1-1：移动书到主题（原子）────────────────────────────────────────
// 原前端实现（bookService.moveBookToTopic）跨 4 条 execute 且 tauri-plugin-sql 连接池下
// 手动 BEGIN/COMMIT 不可靠，中途失败会留下「书已移、项目成员关系仍旧」的脏数据，
// 故整体搬入 Rust 单事务（同 delete_book / delete_topic 范式）。语义与原前端逐句对应：
//   1. UPDATE books 落新主题与 topic_source；
//   2. 跨主题时：脱离旧主题项目（撤成员 + 撤并入 + 软删旧项目的该书内容节点，
//      canvas_layout 坐标行保留为 inert，便于撤销复位）；接入新主题项目（补成员行）。

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveBookInput {
    book_id: String,
    topic_id: Option<String>,
    source: String,
}

#[tauri::command]
async fn move_book_to_topic(
    db_instances: State<'_, DbInstances>,
    input: MoveBookInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;
    let DbPool::Sqlite(pool) = db;
    move_book_in_pool(pool, &input.book_id, input.topic_id.as_deref(), &input.source).await
}

/// 移动书的事务逻辑（命令与集成测试共用，避免 SQL 漂移）。
async fn move_book_in_pool(
    pool: &sqlx::SqlitePool,
    book_id: &str,
    topic_id: Option<&str>,
    source: &str,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    let old_topic: Option<String> = sqlx::query("SELECT topic_id FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?
        .and_then(|row| row.get("topic_id"));

    sqlx::query("UPDATE books SET topic_id = ?, topic_source = ? WHERE id = ?")
        .bind(topic_id)
        .bind(source)
        .bind(book_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // 同主题（含撤销到原位）→ 无需同步项目成员关系
    if old_topic.as_deref() == topic_id {
        return tx.commit().await.map_err(|e| e.to_string());
    }

    // 主题对应的活项目（未建项目时为 None，等「深入研究」时建 + 开场对账兜底）
    async fn project_of_topic(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        tid: &str,
    ) -> Result<Option<String>, String> {
        Ok(
            sqlx::query("SELECT id FROM projects WHERE source_topic_id = ? AND is_deleted = 0 LIMIT 1")
                .bind(tid)
                .fetch_optional(&mut **tx)
                .await
                .map_err(|e| e.to_string())?
                .map(|row| row.get("id")),
        )
    }

    if let Some(old_tid) = old_topic.as_deref() {
        if let Some(old_pid) = project_of_topic(&mut tx, old_tid).await? {
            for sql in [
                "DELETE FROM project_books WHERE project_id = ? AND book_id = ?",
                "DELETE FROM project_included_books WHERE project_id = ? AND book_id = ?",
                "UPDATE canvas_nodes SET is_deleted = 1 WHERE project_id = ? AND node_type = 'content' AND content_book_id = ?",
            ] {
                sqlx::query(sql)
                    .bind(&old_pid)
                    .bind(book_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    if let Some(new_tid) = topic_id {
        if let Some(new_pid) = project_of_topic(&mut tx, new_tid).await? {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            sqlx::query("INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(&new_pid)
                .bind(book_id)
                .bind(now_ms)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().await.map_err(|e| e.to_string())
}

// ── 知乎回答导入（BEV-201）：WebView 抓正文，过 zse-ck 风控 ─────────────────────
// 知乎对无 Cookie 的纯 HTTP 请求一律返回 403 + zse-ck JS 挑战页，必须用真实浏览器
// 环境跑通它自己的验证脚本才放行正文。这里开一个隐藏 WebView 加载回答页，让知乎
// 自己的 JS 过验证 + 渲染，再从 js-initialData（首选）/ DOM（兜底）抽正文回传。
// 回传走双通道：1) 远程页面 emit 事件携带完整正文（需 capabilities/zhihu-fetch.json
//   授权 core:event:allow-emit）；2) 写 document.title 携带「不含正文」的精简状态，由
//   Rust 轮询原生窗口标题兜底——正文体量大塞不进窗口标题，故完整正文只走事件通道。
const ZHIHU_FETCH_SCRIPT: &str = r#"
(function () {
  if (window.top !== window) return; // 只在顶层页面运行
  function emit(entry) {
    // 事件通道：携带完整 entry（含正文 HTML）
    try {
      window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
        event: 'zhihu-fetch-progress',
        payload: encodeURIComponent(JSON.stringify(entry)),
      });
    } catch (e) {}
    // 标题兜底通道：剥掉正文，只留精简状态（窗口标题装不下大正文）
    try {
      var lite = {};
      for (var k in entry) if (k !== 'contentHtml') lite[k] = entry[k];
      document.title = 'ZHFETCH|' + encodeURIComponent(JSON.stringify(lite));
    } catch (e) {}
  }
  function report(stage, data) {
    var entry = { stage: stage, t: Date.now() };
    if (data) for (var k in data) entry[k] = data[k];
    emit(entry);
  }
  report('init', { hostname: location.hostname });

  function answerId() {
    var m = location.pathname.match(/answer\/(\d+)/);
    return m ? m[1] : null;
  }

  // 正文里的图片归一化：知乎懒加载把真实地址放在 data-actualsrc/data-original，
  // 真实 src 可能是占位图。提升真实地址到 src，并删掉重复的 <noscript> 镜像图。
  function normalizeImages(html) {
    var d = document.createElement('div');
    d.innerHTML = html;
    var imgs = d.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var real = img.getAttribute('data-actualsrc') || img.getAttribute('data-original') || img.getAttribute('data-src');
      var cur = img.getAttribute('src') || '';
      if (real && (!cur || cur.indexOf('data:') === 0)) img.setAttribute('src', real);
      img.removeAttribute('data-actualsrc');
      img.removeAttribute('data-original');
      img.removeAttribute('data-src');
    }
    var ns = d.querySelectorAll('noscript');
    for (var j = 0; j < ns.length; j++) ns[j].parentNode.removeChild(ns[j]);
    return d.innerHTML;
  }

  // 首选：服务端直出的 js-initialData JSON（最干净，含正文 HTML + 作者 + 问题标题）
  function tryInitialData() {
    var el = document.getElementById('js-initialData');
    if (!el) return null;
    try {
      var j = JSON.parse(el.textContent);
      var ent = j && j.initialState && j.initialState.entities;
      var answers = ent && ent.answers;
      if (!answers) return null;
      var aid = answerId();
      var ans = (aid && answers[aid]) || answers[Object.keys(answers)[0]];
      if (!ans || !ans.content) return null;
      return {
        source: 'initialData',
        title: (ans.question && ans.question.title) || '',
        author: (ans.author && ans.author.name) || '',
        voteup: ans.voteupCount,
        contentHtml: ans.content,
      };
    } catch (e) { return null; }
  }

  // 兜底：从渲染后的 DOM 抓正文容器
  function tryDom() {
    var inner = document.querySelector('.AnswerCard .RichContent-inner, .QuestionAnswer-content .RichContent-inner, .RichContent-inner');
    if (!inner || !inner.innerHTML.trim()) return null;
    var titleEl = document.querySelector('.QuestionHeader-title');
    var ogTitle = document.querySelector('meta[property="og:title"]');
    var authorEl = document.querySelector('.AnswerCard .AuthorInfo-name, .AuthorInfo-name');
    return {
      source: 'dom',
      title: (titleEl && titleEl.innerText) || (ogTitle && ogTitle.getAttribute('content')) || '',
      author: (authorEl && authorEl.innerText) || '',
      contentHtml: inner.innerHTML,
    };
  }

  function plain(html) {
    var d = document.createElement('div');
    d.innerHTML = html;
    return (d.innerText || d.textContent || '').trim();
  }

  // 风控/登录墙提示，便于上层给出针对性文案
  function wallHint() {
    if (document.getElementById('zh-zse-ck') || document.querySelector('meta#zh-zse-ck')) return 'zse-ck-challenge';
    var bt = document.body ? document.body.innerText.slice(0, 200) : '';
    if (/系统监测|安全验证|unhuman|异常流量/.test(bt)) return 'risk-wall';
    if (document.querySelector('.signFlowModal, .Login-content')) return 'login-wall';
    return null;
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    var data = tryInitialData() || tryDom();
    if (data && data.contentHtml) {
      clearInterval(timer);
      var html = normalizeImages(data.contentHtml);
      report('content', {
        source: data.source,
        title: (data.title || '').slice(0, 200),
        author: data.author || '',
        voteup: data.voteup,
        charCount: plain(html).length,
        contentHtml: html,
      });
      return;
    }
    if (tries % 6 === 0) {
      report('waiting', { try: tries, wall: wallHint() });
    }
    if (tries > 60) { // ~30s
      clearInterval(timer);
      report('timeout', { wall: wallHint(), title: String(document.title).slice(0, 80) });
    }
  }, 500);
})();
"#;

/// 打开（默认隐藏的）知乎抓取窗口，加载回答页。抽取结果由页内脚本走
/// `zhihu-fetch-progress` 事件回传；前端在收到 content/timeout 后调用 `zhihu_fetch_close`。
/// `visible` 仅供调试，生产路径传 false。
#[tauri::command]
fn zhihu_fetch_run(app: tauri::AppHandle, answer_url: String, visible: bool) -> Result<(), String> {
    use tauri::{Emitter, Manager};

    if let Some(w) = app.get_webview_window("zhihu-fetch") {
        let _ = w.close();
    }
    let url: tauri::Url = answer_url.parse().map_err(|e| format!("URL 无效: {e}"))?;
    let window = tauri::WebviewWindowBuilder::new(
        &app,
        "zhihu-fetch",
        tauri::WebviewUrl::External(url),
    )
    .title("zhihu-fetch")
    .inner_size(1100.0, 800.0)
    .visible(visible)
    // 伪装成桌面 Safari，贴近真实浏览器，降低被风控特征命中的概率
    .user_agent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 \
         (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    )
    .initialization_script(ZHIHU_FETCH_SCRIPT)
    .build()
    .map_err(|e| format!("创建窗口失败: {e}"))?;

    // 通道2兜底：轮询原生窗口标题（精简状态，不含正文），变化即转发给主窗口。
    // 最长 ~100 秒后自动关窗，避免前端异常时遗留隐藏窗口。
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let mut last = String::new();
        for _ in 0..200 {
            std::thread::sleep(std::time::Duration::from_millis(500));
            let title = match window.title() {
                Ok(t) => t,
                Err(_) => break, // 窗口已关
            };
            if let Some(payload) = title.strip_prefix("ZHFETCH|") {
                if payload != last {
                    last = payload.to_string();
                    let _ = app_handle.emit("zhihu-fetch-progress", payload);
                }
            }
        }
        if let Some(w) = app_handle.get_webview_window("zhihu-fetch") {
            let _ = w.close();
        }
    });
    Ok(())
}

#[tauri::command]
fn zhihu_fetch_close(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("zhihu-fetch") {
        let _ = w.close();
    }
}

fn chrono_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // 必须在 fs 之后注册：持久化 dialog 选中文件的 fs/asset 运行时授权（配合收紧的 fs:scope）
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_http::init())
        // ⑥ 转写「在飞」去重的共享状态（同一文件不被并发双跑双计费）
        .manage(transcribe::TranscribeInFlight::default())
        .setup(|app| {
            #[cfg(debug_assertions)]
            {
                use tauri::Manager;
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                }
            }
            // 浏览器插件导入通道（批次 1）：起不来只打日志，不拦 app 启动
            extension_server::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_api_key,
            set_api_key,
            write_chapter_phase1,
            write_chunk_embeddings_batch,
            search_similar_chunks,
            search_chunks_fts,
            backfill_chunk_fts,
            update_chunk_contexts_batch,
            write_cluster_embeddings_batch,
            search_similar_clusters,
            fork_canvas_node,
            unfork_canvas_node,
            apply_outline_change_op,
            delete_book_with_degrade,
            delete_topic_with_degrade,
            move_book_to_topic,
            zhihu_fetch_run,
            zhihu_fetch_close,
            extension_server::get_extension_import_token,
            mcp_endpoint::mcp_tool_result,
            article_images::download_article_image,
            transcribe::transcribe_media,
            transcribe::transcribe_remote,
            transcribe::write_transcript_cleanup,
            transcribe::allow_media_file,
            preview::preview_git_state,
            preview::preview_switch
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// chunk_embeddings 存储层集成测试：真实 SQLite（内存）走完整 BLOB 往返 +
/// upsert 幂等 + FK CASCADE。复用命令同款 UPSERT_CHUNK_EMBEDDING_SQL 与
/// vector 模块，避免测试与生产 SQL / 序列化漂移。
#[cfg(test)]
mod storage_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    // 镜像 v8 schema + 满足 FK 所需的最小父表。
    const SCHEMA: &str = r#"
        CREATE TABLE books (id TEXT PRIMARY KEY);
        CREATE TABLE chapter_chunks (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
        );
        CREATE TABLE paragraph_chunks (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            chapter_chunk_id TEXT NOT NULL,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
            FOREIGN KEY (chapter_chunk_id) REFERENCES chapter_chunks(id) ON DELETE CASCADE
        );
        CREATE TABLE chunk_embeddings (
            chunk_id   TEXT PRIMARY KEY,
            book_id    TEXT NOT NULL,
            embedding  BLOB NOT NULL,
            dim        INTEGER NOT NULL,
            model      TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (chunk_id) REFERENCES paragraph_chunks(id) ON DELETE CASCADE,
            FOREIGN KEY (book_id)  REFERENCES books(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_chunk_embeddings_book ON chunk_embeddings(book_id);
    "#;

    // 内存库必须单连接：sqlite::memory 每条连接是独立库。
    // 不显式设 foreign_keys——验证 sqlx 默认即开启（P0#2 结论）。
    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(SCHEMA).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO books (id) VALUES ('b1')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO chapter_chunks (id, book_id) VALUES ('c1', 'b1')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id) VALUES ('p1', 'b1', 'c1')",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    // 走命令同款 SQL + 序列化写一条向量。
    async fn upsert(pool: &SqlitePool, chunk_id: &str, vec: &[f32], model: &str, created_at: i64) {
        vector::check_dim(vec.len(), vec.len() as i64).unwrap();
        let blob = vector::f32_to_blob(vec);
        sqlx::query(UPSERT_CHUNK_EMBEDDING_SQL)
            .bind(chunk_id)
            .bind("b1")
            .bind(blob)
            .bind(vec.len() as i64)
            .bind(model)
            .bind(created_at)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn read_vec(pool: &SqlitePool, chunk_id: &str) -> Vec<f32> {
        let row = sqlx::query("SELECT embedding, dim FROM chunk_embeddings WHERE chunk_id = ?")
            .bind(chunk_id)
            .fetch_one(pool)
            .await
            .unwrap();
        let blob: Vec<u8> = row.get("embedding");
        let dim: i64 = row.get("dim");
        vector::blob_to_f32(&blob, dim as usize).unwrap()
    }

    async fn count(pool: &SqlitePool) -> i64 {
        sqlx::query("SELECT COUNT(*) AS n FROM chunk_embeddings")
            .fetch_one(pool)
            .await
            .unwrap()
            .get::<i64, _>("n")
    }

    // 验证真实前后端接缝：前端传的 JSON number[]（f64）能被 serde 反序列化进
    // Vec<f32>，且 camelCase 字段正确映射。这是 BEV-40 直接依赖的调用契约。
    #[test]
    fn deserialize_frontend_payload_narrows_f64_to_f32() {
        let json = r#"{
            "chunkId": "p1",
            "bookId": "b1",
            "embedding": [0.1, 0.2, 1.5, -2.25],
            "dim": 4,
            "model": "BAAI/bge-m3",
            "createdAt": 1700000000000
        }"#;
        let input: ChunkEmbeddingInput = serde_json::from_str(json).unwrap();
        assert_eq!(input.chunk_id, "p1");
        assert_eq!(input.book_id, "b1");
        assert_eq!(input.dim, 4);
        assert_eq!(input.created_at, 1700000000000);
        // 0.1 在 f64→f32 会发生窄化（这是预期行为，存的是 f32）
        assert_eq!(input.embedding[0], 0.1f32);
        assert_eq!(input.embedding.len(), 4);
        // 经 BLOB 往返后仍等于「窄化后的 f32」，而非原始 f64
        let back = vector::blob_to_f32(&vector::f32_to_blob(&input.embedding), 4).unwrap();
        assert_eq!(back, input.embedding);
    }

    #[tokio::test]
    async fn blob_roundtrip_through_sqlite() {
        let pool = setup().await;
        let v = vec![1.5f32, -2.25, 3.125, 0.0];
        upsert(&pool, "p1", &v, "BAAI/bge-m3", 100).await;
        assert_eq!(read_vec(&pool, "p1").await, v);
    }

    #[tokio::test]
    async fn upsert_same_chunk_is_idempotent() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 1.0, 1.0], "m1", 100).await;
        upsert(&pool, "p1", &[9.0, 8.0, 7.0], "m2", 200).await;
        assert_eq!(count(&pool).await, 1, "重复写同一 chunk_id 不应新增行");
        assert_eq!(read_vec(&pool, "p1").await, vec![9.0f32, 8.0, 7.0]);
        // 验证非向量字段也被更新
        let model: String = sqlx::query("SELECT model FROM chunk_embeddings WHERE chunk_id='p1'")
            .fetch_one(&pool)
            .await
            .unwrap()
            .get("model");
        assert_eq!(model, "m2");
    }

    #[tokio::test]
    async fn cascade_delete_book_removes_embedding() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 2.0, 3.0], "m1", 100).await;
        assert_eq!(count(&pool).await, 1);
        // 删书应级联清掉向量（验证 sqlx 默认 foreign_keys=ON）
        sqlx::query("DELETE FROM books WHERE id = 'b1'")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(count(&pool).await, 0, "删书后向量应被 CASCADE 清理");
    }

    // ── BEV-41 语义检索 ──────────────────────────────────────────────────────

    // 插入一条 paragraph_chunks 满足 chunk_embeddings 的 FK（setup 只建了 p1）。
    async fn insert_pc(pool: &SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id) VALUES (?, 'b1', 'c1')",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    // 直接写一条任意 blob/dim 的向量行（用于构造损坏数据）。
    async fn insert_raw(pool: &SqlitePool, chunk_id: &str, blob: Vec<u8>, dim: i64) {
        sqlx::query(UPSERT_CHUNK_EMBEDDING_SQL)
            .bind(chunk_id)
            .bind("b1")
            .bind(blob)
            .bind(dim)
            .bind("m")
            .bind(100i64)
            .execute(pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn search_ranks_by_cosine_descending() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 0.0, 0.0], "m", 100).await; // 与 query 完全同向 → 1.0
        insert_pc(&pool, "p2").await;
        upsert(&pool, "p2", &[0.0, 1.0, 0.0], "m", 100).await; // 正交 → 0.0
        insert_pc(&pool, "p3").await;
        upsert(&pool, "p3", &[0.9, 0.1, 0.0], "m", 100).await; // 高度相似

        let q = vec![1.0f32, 0.0, 0.0];
        let r = search_similar_in_pool(&pool, "b1", &q, 2).await.unwrap();

        assert_eq!(r.skipped, 0);
        assert_eq!(r.results.len(), 2, "top_k=2 只返回两条");
        assert_eq!(r.results[0].chunk_id, "p1");
        assert_eq!(r.results[1].chunk_id, "p3");
        assert!(r.results[0].score >= r.results[1].score, "score 应降序");
        assert!((r.results[0].score - 1.0).abs() < 1e-6);
    }

    #[tokio::test]
    async fn search_skips_corrupt_blob() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 0.0, 0.0], "m", 100).await;
        insert_pc(&pool, "pbad").await;
        // dim 声明 3（与 query 维度一致，绕过维度检查），但 blob 长度非 4 倍数 → 解码失败
        insert_raw(&pool, "pbad", vec![1u8, 2, 3, 4, 5], 3).await;

        let q = vec![1.0f32, 0.0, 0.0];
        let r = search_similar_in_pool(&pool, "b1", &q, 10).await.unwrap();

        assert_eq!(r.skipped, 1, "损坏向量应被跳过并计数");
        assert_eq!(r.results.len(), 1, "其余向量照常返回");
        assert_eq!(r.results[0].chunk_id, "p1");
    }

    #[tokio::test]
    async fn search_skips_dim_mismatch() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 0.0, 0.0], "m", 100).await; // dim 3
        let q = vec![1.0f32, 0.0]; // query 2 维，与存储 3 维不符
        let r = search_similar_in_pool(&pool, "b1", &q, 10).await.unwrap();
        assert_eq!(r.skipped, 1);
        assert_eq!(r.results.len(), 0);
    }

    #[tokio::test]
    async fn search_empty_book_returns_empty() {
        let pool = setup().await;
        let q = vec![1.0f32, 0.0, 0.0];
        let r = search_similar_in_pool(&pool, "b1", &q, 5).await.unwrap();
        assert_eq!(r.results.len(), 0);
        assert_eq!(r.skipped, 0);
    }

    #[tokio::test]
    async fn search_top_k_larger_than_count_returns_all() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 0.0, 0.0], "m", 100).await;
        let q = vec![1.0f32, 0.0, 0.0];
        let r = search_similar_in_pool(&pool, "b1", &q, 100).await.unwrap();
        assert_eq!(r.results.len(), 1, "top_k 超过实际数应返回全部");
    }

    #[tokio::test]
    async fn search_non_positive_top_k_returns_empty() {
        let pool = setup().await;
        upsert(&pool, "p1", &[1.0, 0.0, 0.0], "m", 100).await;
        let q = vec![1.0f32, 0.0, 0.0];
        let r = search_similar_in_pool(&pool, "b1", &q, 0).await.unwrap();
        assert_eq!(r.results.len(), 0);
    }
}

/// BEV-377 第三步：update_chunk_contexts_batch 落库 + chunk_fts 同步刷新。
#[cfg(test)]
mod chunk_context_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    const SCHEMA: &str = r#"
        CREATE TABLE books (id TEXT PRIMARY KEY);
        CREATE TABLE chapter_chunks (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
        );
        CREATE TABLE paragraph_chunks (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            chapter_chunk_id TEXT NOT NULL,
            text TEXT NOT NULL,
            context_text TEXT,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
            FOREIGN KEY (chapter_chunk_id) REFERENCES chapter_chunks(id) ON DELETE CASCADE
        );
        CREATE VIRTUAL TABLE chunk_fts USING fts5(tokens, chunk_id UNINDEXED, book_id UNINDEXED);
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(SCHEMA).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO books (id) VALUES ('b1')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO chapter_chunks (id, book_id) VALUES ('c1', 'b1')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text) VALUES ('p1', 'b1', 'c1', '英伟达的CUDA生态很强')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?, 'p1', 'b1')")
            .bind(fts::fts_tokenize("英伟达的CUDA生态很强"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[tokio::test]
    async fn writes_context_text_and_refreshes_fts_tokens() {
        let pool = setup().await;

        update_chunk_contexts_in_pool(
            &pool,
            &[ChunkContextInput {
                chunk_id: "p1".to_string(),
                book_id: "b1".to_string(),
                context_text: "本段出自《测试书》第一章，讨论英伟达在人工智能领域的布局".to_string(),
            }],
        )
        .await
        .unwrap();

        let row = sqlx::query("SELECT context_text FROM paragraph_chunks WHERE id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let context_text: String = row.get("context_text");
        assert_eq!(
            context_text,
            "本段出自《测试书》第一章，讨论英伟达在人工智能领域的布局"
        );

        let fts_row = sqlx::query("SELECT tokens FROM chunk_fts WHERE chunk_id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let tokens: String = fts_row.get("tokens");
        assert!(tokens.contains("人工智能"), "tokens={tokens:?}");
        assert!(tokens.contains("cuda"), "tokens={tokens:?}");
    }

    /// code review #4：chunk 在 chunk_fts 里本无行（老库从未跑过 backfill）时，
    /// 裸 UPDATE 会静默丢失更新——改走 INSERT 兜底后应新增该行，tokens 含 context 词。
    #[tokio::test]
    async fn writes_context_text_inserts_fts_row_when_missing() {
        let pool = setup().await;
        // 模拟老库场景：该 chunk 在 chunk_fts 里没有任何行
        sqlx::query("DELETE FROM chunk_fts WHERE chunk_id = 'p1'")
            .execute(&pool)
            .await
            .unwrap();

        let before = sqlx::query("SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let before_n: i64 = before.get("n");
        assert_eq!(before_n, 0);

        update_chunk_contexts_in_pool(
            &pool,
            &[ChunkContextInput {
                chunk_id: "p1".to_string(),
                book_id: "b1".to_string(),
                context_text: "本段出自《测试书》第一章，讨论英伟达在人工智能领域的布局".to_string(),
            }],
        )
        .await
        .unwrap();

        let fts_row = sqlx::query("SELECT tokens, book_id FROM chunk_fts WHERE chunk_id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let tokens: String = fts_row.get("tokens");
        let book_id: String = fts_row.get("book_id");
        assert_eq!(book_id, "b1");
        assert!(tokens.contains("人工智能"), "tokens={tokens:?}");
        assert!(tokens.contains("cuda"), "tokens={tokens:?}");
    }
}

/// code review #12/#13：backfill_chunk_fts 幂等插入 + context_text 分词口径。
#[cfg(test)]
mod backfill_chunk_fts_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    const SCHEMA: &str = r#"
        CREATE TABLE books (id TEXT PRIMARY KEY);
        CREATE TABLE chapter_chunks (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
        );
        CREATE TABLE paragraph_chunks (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            chapter_chunk_id TEXT NOT NULL,
            text TEXT NOT NULL,
            context_text TEXT,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
            FOREIGN KEY (chapter_chunk_id) REFERENCES chapter_chunks(id) ON DELETE CASCADE
        );
        CREATE VIRTUAL TABLE chunk_fts USING fts5(tokens, chunk_id UNINDEXED, book_id UNINDEXED);
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(SCHEMA).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO books (id) VALUES ('b1')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO chapter_chunks (id, book_id) VALUES ('c1', 'b1')")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[tokio::test]
    async fn backfills_missing_rows_and_is_idempotent() {
        let pool = setup().await;
        sqlx::query(
            "INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text) VALUES ('p1', 'b1', 'c1', '英伟达的CUDA生态很强')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let inserted = backfill_chunk_fts_in_pool(&pool, "b1").await.unwrap();
        assert_eq!(inserted, 1);

        let n: i64 = sqlx::query("SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap()
            .get("n");
        assert_eq!(n, 1);

        // 幂等：重跑不再新增、不产生重复行（code review #12）
        let inserted_again = backfill_chunk_fts_in_pool(&pool, "b1").await.unwrap();
        assert_eq!(inserted_again, 0);
        let n_after: i64 = sqlx::query("SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap()
            .get("n");
        assert_eq!(n_after, 1, "不应产生重复行");
    }

    #[tokio::test]
    async fn tokens_include_context_text_when_present() {
        let pool = setup().await;
        sqlx::query(
            "INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, context_text) \
             VALUES ('p1', 'b1', 'c1', '这是正文', '本段出自《测试书》第一章，讨论英伟达CUDA生态')",
        )
        .execute(&pool)
        .await
        .unwrap();

        backfill_chunk_fts_in_pool(&pool, "b1").await.unwrap();

        let tokens: String = sqlx::query("SELECT tokens FROM chunk_fts WHERE chunk_id = 'p1'")
            .fetch_one(&pool)
            .await
            .unwrap()
            .get("tokens");
        assert!(tokens.contains("cuda"), "tokens={tokens:?}（应含 context_text 分词）");
    }
}

/// BEV-172 / A-4：fork / unfork 事务逻辑集成测试（真实内存 SQLite，复用生产 pool helper）。
#[cfg(test)]
mod fork_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    // 镜像 v20 的 canvas 三表 + override 表（fork 涉及的最小子集）。
    const SCHEMA: &str = r#"
        CREATE TABLE canvas_nodes (
            id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT, cluster_id TEXT,
            label TEXT NOT NULL, detail_json TEXT, node_source TEXT NOT NULL DEFAULT 'ai',
            position_x REAL NOT NULL DEFAULT 0, position_y REAL NOT NULL DEFAULT 0,
            position_locked INTEGER NOT NULL DEFAULT 0, is_deleted INTEGER NOT NULL DEFAULT 0,
            derived_from_node_id TEXT, created_at INTEGER NOT NULL
        );
        CREATE TABLE canvas_edges (
            id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT,
            source_node_id TEXT NOT NULL, target_node_id TEXT NOT NULL,
            source_kind TEXT NOT NULL DEFAULT 'node', target_kind TEXT NOT NULL DEFAULT 'node',
            relationship_label TEXT, relationship_type TEXT, evidence_quote TEXT,
            edge_source TEXT NOT NULL DEFAULT 'batch', is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE project_node_overrides (
            project_id TEXT NOT NULL, original_node_id TEXT NOT NULL, kind TEXT NOT NULL,
            replacement_node_id TEXT, created_at INTEGER NOT NULL,
            PRIMARY KEY (project_id, original_node_id)
        );
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(SCHEMA).execute(&pool).await.unwrap();
        pool
    }

    async fn seed_node(pool: &SqlitePool, id: &str, book: Option<&str>, project: Option<&str>) {
        sqlx::query(
            "INSERT INTO canvas_nodes (id, book_id, project_id, label, node_source, created_at) \
             VALUES (?, ?, ?, ?, 'ai', 0)",
        )
        .bind(id)
        .bind(book)
        .bind(project)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn seed_edge(pool: &SqlitePool, id: &str, book: Option<&str>, project: Option<&str>, src: &str, tgt: &str) {
        sqlx::query(
            "INSERT INTO canvas_edges (id, book_id, project_id, source_node_id, target_node_id, created_at) \
             VALUES (?, ?, ?, ?, ?, 0)",
        )
        .bind(id)
        .bind(book)
        .bind(project)
        .bind(src)
        .bind(tgt)
        .execute(pool)
        .await
        .unwrap();
    }

    fn fork_input(copy_id: &str, label: &str) -> ForkNodeInput {
        ForkNodeInput {
            project_id: "P".into(),
            original_node_id: "orig".into(),
            copy_id: copy_id.into(),
            label: label.into(),
            detail_json: None,
            created_at: 1,
            now: 1,
        }
    }

    #[tokio::test]
    async fn fork_creates_copy_override_and_rewires_only_project_edges() {
        let pool = setup().await;
        seed_node(&pool, "orig", Some("A"), None).await; // 引用节点（book 锚）
        seed_node(&pool, "synthX", None, Some("P")).await; // 归纳节点（project 锚）
        seed_edge(&pool, "research", None, Some("P"), "synthX", "orig").await; // project 锚研究边 → orig
        seed_edge(&pool, "bookEdge", Some("A"), None, "orig", "orig").await;   // book 锚边（自环占位，仅验证不被改动）

        fork_node_in_pool(&pool, &fork_input("copy1", "改后标题")).await.unwrap();

        // 副本：project 锚、derived_from=orig、node_source=user、label=改后标题
        let row = sqlx::query("SELECT project_id, book_id, derived_from_node_id, node_source, label FROM canvas_nodes WHERE id = 'copy1'")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(row.get::<Option<String>, _>("project_id"), Some("P".into()));
        assert_eq!(row.get::<Option<String>, _>("book_id"), None);
        assert_eq!(row.get::<Option<String>, _>("derived_from_node_id"), Some("orig".into()));
        assert_eq!(row.get::<String, _>("node_source"), "user");
        assert_eq!(row.get::<String, _>("label"), "改后标题");

        // derive override 写入
        let kind: String = sqlx::query("SELECT kind FROM project_node_overrides WHERE project_id='P' AND original_node_id='orig'")
            .fetch_one(&pool).await.unwrap().get("kind");
        assert_eq!(kind, "derive");

        // project 研究边端点改连到副本
        let rt: String = sqlx::query("SELECT target_node_id FROM canvas_edges WHERE id='research'")
            .fetch_one(&pool).await.unwrap().get("target_node_id");
        assert_eq!(rt, "copy1");

        // book 锚边不动
        let bs: String = sqlx::query("SELECT source_node_id FROM canvas_edges WHERE id='bookEdge'")
            .fetch_one(&pool).await.unwrap().get("source_node_id");
        assert_eq!(bs, "orig", "book 锚边端点不应被 fork 改动");
    }

    #[tokio::test]
    async fn fork_rejects_non_reference_and_duplicate() {
        let pool = setup().await;
        // 原节点不存在
        assert!(fork_node_in_pool(&pool, &fork_input("c", "x")).await.is_err());
        // project 锚节点（非引用）不可派生
        seed_node(&pool, "orig", None, Some("P")).await;
        assert!(fork_node_in_pool(&pool, &fork_input("c", "x")).await.is_err());
        // book 锚节点可派生；二次 fork 被拒
        sqlx::query("DELETE FROM canvas_nodes WHERE id='orig'").execute(&pool).await.unwrap();
        seed_node(&pool, "orig", Some("A"), None).await;
        fork_node_in_pool(&pool, &fork_input("c1", "x")).await.unwrap();
        assert!(fork_node_in_pool(&pool, &fork_input("c2", "y")).await.is_err(), "重复 fork 应被拒");
    }

    #[tokio::test]
    async fn unfork_restores_reference_state() {
        let pool = setup().await;
        seed_node(&pool, "orig", Some("A"), None).await;
        seed_node(&pool, "synthX", None, Some("P")).await;
        seed_edge(&pool, "research", None, Some("P"), "synthX", "orig").await;
        fork_node_in_pool(&pool, &fork_input("copy1", "改后标题")).await.unwrap();

        unfork_node_in_pool(&pool, &UnforkNodeInput { project_id: "P".into(), original_node_id: "orig".into() })
            .await
            .unwrap();

        // 副本删除
        let cnt: i64 = sqlx::query("SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='copy1'")
            .fetch_one(&pool).await.unwrap().get("n");
        assert_eq!(cnt, 0);
        // override 清除
        let ocnt: i64 = sqlx::query("SELECT COUNT(*) AS n FROM project_node_overrides WHERE project_id='P' AND original_node_id='orig'")
            .fetch_one(&pool).await.unwrap().get("n");
        assert_eq!(ocnt, 0);
        // 研究边端点还原回原节点
        let rt: String = sqlx::query("SELECT target_node_id FROM canvas_edges WHERE id='research'")
            .fetch_one(&pool).await.unwrap().get("target_node_id");
        assert_eq!(rt, "orig");
    }
}

/// BEV-173 / A-5：删书降级集成测试（真实内存 SQLite，验软删 + 清成员 + CASCADE + 研究产出存活）。
#[cfg(test)]
mod delete_book_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    // books + content_raw（FK CASCADE）+ canvas 三表 + project_books 的最小子集。
    const SCHEMA: &str = r#"
        CREATE TABLE books (id TEXT PRIMARY KEY);
        CREATE TABLE content_raw (
            book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
            raw_text TEXT
        );
        CREATE TABLE canvas_nodes (
            id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT, is_deleted INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE canvas_clusters (
            id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT, is_deleted INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE canvas_edges (
            id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT, is_deleted INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE project_books (
            project_id TEXT NOT NULL, book_id TEXT NOT NULL, PRIMARY KEY (project_id, book_id)
        );
        CREATE TABLE canvas_node_sources (
            node_id TEXT NOT NULL, book_id TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '',
            cfi TEXT, seq INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (node_id, seq)
        );
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(SCHEMA).execute(&pool).await.unwrap();
        pool
    }

    async fn count(pool: &SqlitePool, sql: &str) -> i64 {
        sqlx::query(sql).fetch_one(pool).await.unwrap().get::<i64, _>("n")
    }

    #[tokio::test]
    async fn delete_book_degrades_canvas_keeps_research_and_cascades_children() {
        let pool = setup().await;
        sqlx::query("INSERT INTO books (id) VALUES ('A')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO content_raw (book_id, raw_text) VALUES ('A', 'x')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_books (project_id, book_id) VALUES ('P', 'A')").execute(&pool).await.unwrap();
        // 书锚内容节点 + project 锚研究节点（归纳/fork 副本）+ 书锚边
        sqlx::query("INSERT INTO canvas_nodes (id, book_id, project_id) VALUES ('bookNode', 'A', NULL)").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, book_id, project_id) VALUES ('synth', NULL, 'P')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, book_id, project_id) VALUES ('copy', NULL, 'P')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_edges (id, book_id, project_id) VALUES ('e1', 'A', NULL)").execute(&pool).await.unwrap();

        delete_book_in_pool(&pool, "A").await.unwrap();

        // 书锚 canvas 行软删
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='bookNode' AND is_deleted=1").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_edges WHERE id='e1' AND is_deleted=1").await, 1);
        // project 锚研究产出存活（未软删）——「思考永远留下」
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id IN ('synth','copy') AND is_deleted=0").await, 2);
        // 成员行清空
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE book_id='A'").await, 0);
        // 书本体删除 + content_raw 经 CASCADE 清空
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id='A'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM content_raw WHERE book_id='A'").await, 0);
    }
}

// ── BEV-194 / ①：删除主题（delete_topic_in_pool）硬删 + 项目层降级测试 ────────────
#[cfg(test)]
mod delete_topic_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    // 命令触及的全部表的最小子集（含 FK CASCADE 关系：canvas_nodes.cluster_id、kg_*_sources）。
    const SCHEMA: &str = r#"
        CREATE TABLE topics (id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT,
            created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE books (id TEXT PRIMARY KEY, topic_id TEXT, topic_source TEXT);
        CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, source_topic_id TEXT,
            is_deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE canvas_clusters (id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT,
            is_deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
            CHECK (((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1));
        CREATE TABLE canvas_nodes (id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT,
            cluster_id TEXT REFERENCES canvas_clusters(id) ON DELETE CASCADE,
            label TEXT NOT NULL DEFAULT '', node_source TEXT NOT NULL DEFAULT 'ai',
            is_deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
            CHECK (((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1));
        CREATE TABLE canvas_edges (id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT,
            source_node_id TEXT NOT NULL, target_node_id TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
            CHECK (((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1));
        CREATE TABLE project_books (project_id TEXT NOT NULL, book_id TEXT NOT NULL,
            added_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, book_id));
        CREATE TABLE project_node_inclusions (project_id TEXT NOT NULL, book_id TEXT NOT NULL,
            target_kind TEXT NOT NULL, target_id TEXT NOT NULL, added_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (project_id, target_kind, target_id));
        CREATE TABLE project_node_overrides (project_id TEXT NOT NULL, original_node_id TEXT NOT NULL,
            kind TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, original_node_id));
        CREATE TABLE canvas_layout (scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
            target_kind TEXT NOT NULL, target_id TEXT NOT NULL, x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0,
            PRIMARY KEY (scope_kind, scope_id, target_kind, target_id));
        CREATE TABLE synthesis_sources (synth_node_id TEXT NOT NULL, book_id TEXT NOT NULL,
            PRIMARY KEY (synth_node_id, book_id));
        CREATE TABLE cluster_merged_sources (cluster_id TEXT NOT NULL, message_id TEXT NOT NULL,
            created_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (cluster_id, message_id));
        CREATE TABLE cluster_embeddings (cluster_id TEXT PRIMARY KEY, embedding BLOB,
            dim INTEGER NOT NULL DEFAULT 0, model TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0);
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        sqlx::query(SCHEMA).execute(&pool).await.unwrap();
        pool
    }

    async fn count(pool: &SqlitePool, sql: &str) -> i64 {
        sqlx::query(sql).fetch_one(pool).await.unwrap().get::<i64, _>("n")
    }

    // 验收 1：空主题（无书无研究）→ 直接删
    #[tokio::test]
    async fn delete_empty_topic_just_removes_it() {
        let pool = setup().await;
        sqlx::query("INSERT INTO topics (id, name) VALUES ('T0', '空')").execute(&pool).await.unwrap();
        delete_topic_in_pool(&pool, "T0").await.unwrap();
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM topics WHERE id='T0'").await, 0);
    }

    // 验收 2：有书、无研究 → 书回未分类（topic_id NULL / source 'ai'），书本体留存
    #[tokio::test]
    async fn delete_topic_demotes_books_to_uncategorized() {
        let pool = setup().await;
        sqlx::query("INSERT INTO topics (id, name) VALUES ('T1', '有书')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b1','T1','user')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b2','T1','ai')").execute(&pool).await.unwrap();

        delete_topic_in_pool(&pool, "T1").await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM topics WHERE id='T1'").await, 0);
        // 两本书都还在，且回到未分类
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id IN ('b1','b2')").await, 2);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE topic_id IS NULL AND topic_source='ai'").await, 2);
    }

    // 验收 3：有研究 → 项目 + 项目锚画布产出 + 关联裸表 + kg 全清；书回未分类；book 锚行一行不动
    #[tokio::test]
    async fn delete_topic_wipes_research_keeps_books_and_book_anchored_rows() {
        let pool = setup().await;
        sqlx::query("INSERT INTO topics (id, name) VALUES ('T2', '研究')").execute(&pool).await.unwrap();
        // 成员书 b1（在主题内）+ 无关书 bX（未分类，其 book 锚节点必须存活）
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b1','T2','user')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('bX',NULL,'ai')").execute(&pool).await.unwrap();
        // 主题的活项目
        sqlx::query("INSERT INTO projects (id, name, source_topic_id) VALUES ('P','P','T2')").execute(&pool).await.unwrap();
        // 项目锚画布：领地簇 + 簇内节点（CASCADE 删）+ 游离归纳节点 + 内容节点 + 跨书连线
        sqlx::query("INSERT INTO canvas_clusters (id, project_id) VALUES ('terr','P')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, project_id, cluster_id) VALUES ('clustered','P','terr')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, project_id) VALUES ('synth','P')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, project_id) VALUES ('content','P')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_edges (id, project_id, source_node_id, target_node_id) VALUES ('cross','P','synth','content')").execute(&pool).await.unwrap();
        // book 锚节点（属无关书 bX）——绝不能被碰
        sqlx::query("INSERT INTO canvas_nodes (id, book_id) VALUES ('bookNode','bX')").execute(&pool).await.unwrap();
        // 项目层无 FK 裸关联表
        sqlx::query("INSERT INTO project_books (project_id, book_id) VALUES ('P','b1')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_node_inclusions (project_id, book_id, target_kind, target_id) VALUES ('P','b1','node','synth')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_node_overrides (project_id, original_node_id, kind) VALUES ('P','orig','edit')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y) VALUES ('project','P','node','synth',1,2)").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO synthesis_sources (synth_node_id, book_id) VALUES ('synth','b1')").execute(&pool).await.unwrap();

        delete_topic_in_pool(&pool, "T2").await.unwrap();

        // 主题 + 项目 + 全部项目锚画布产出清除
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM topics WHERE id='T2'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM projects WHERE id='P'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id IN ('clustered','synth','content')").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='terr'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_edges WHERE id='cross'").await, 0);
        // 无 FK 裸关联表无孤儿
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_node_inclusions WHERE project_id='P'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_node_overrides WHERE project_id='P'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_layout WHERE scope_id='P'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM synthesis_sources WHERE synth_node_id='synth'").await, 0);
        // 书全部留存：b1 回未分类、bX 不变
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id IN ('b1','bX')").await, 2);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id IS NULL AND topic_source='ai'").await, 1);
        // book 锚节点一行不动
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='bookNode' AND is_deleted=0").await, 1);
    }
}

// ── BEV-298 / P1-1：移动书到主题（move_book_in_pool）原子性与成员同步测试 ─────────
#[cfg(test)]
mod move_book_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    // 命令触及的全部表的最小子集
    const SCHEMA: &str = r#"
        CREATE TABLE books (id TEXT PRIMARY KEY, topic_id TEXT, topic_source TEXT);
        CREATE TABLE projects (id TEXT PRIMARY KEY, source_topic_id TEXT,
            is_deleted INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE project_books (project_id TEXT NOT NULL, book_id TEXT NOT NULL,
            added_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, book_id));
        CREATE TABLE project_included_books (project_id TEXT NOT NULL, book_id TEXT NOT NULL,
            PRIMARY KEY (project_id, book_id));
        CREATE TABLE canvas_nodes (id TEXT PRIMARY KEY, project_id TEXT, node_type TEXT,
            content_book_id TEXT, is_deleted INTEGER NOT NULL DEFAULT 0);
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        sqlx::query(SCHEMA).execute(&pool).await.unwrap();
        pool
    }

    async fn count(pool: &SqlitePool, sql: &str) -> i64 {
        sqlx::query(sql).fetch_one(pool).await.unwrap().get::<i64, _>("n")
    }

    // 跨主题移动：书落新主题；旧项目撤成员/撤并入 + 软删旧项目该书内容节点；新项目补成员行
    #[tokio::test]
    async fn move_across_topics_syncs_project_membership() {
        let pool = setup().await;
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b1','T1','ai')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO projects (id, source_topic_id) VALUES ('P1','T1')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO projects (id, source_topic_id) VALUES ('P2','T2')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_books (project_id, book_id) VALUES ('P1','b1')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_included_books (project_id, book_id) VALUES ('P1','b1')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, project_id, node_type, content_book_id) VALUES ('n1','P1','content','b1')").execute(&pool).await.unwrap();
        // 旧项目里另一本书的内容节点：不得被误软删
        sqlx::query("INSERT INTO canvas_nodes (id, project_id, node_type, content_book_id) VALUES ('nX','P1','content','bX')").execute(&pool).await.unwrap();

        move_book_in_pool(&pool, "b1", Some("T2"), "user").await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id='T2' AND topic_source='user'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P1' AND book_id='b1'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_included_books WHERE project_id='P1' AND book_id='b1'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='n1' AND is_deleted=1").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='nX' AND is_deleted=0").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P2' AND book_id='b1'").await, 1);
    }

    // 同主题（撤销到原位）：只更新 topic_source，项目成员关系不动
    #[tokio::test]
    async fn move_to_same_topic_skips_membership_sync() {
        let pool = setup().await;
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b1','T1','ai')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO projects (id, source_topic_id) VALUES ('P1','T1')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_books (project_id, book_id) VALUES ('P1','b1')").execute(&pool).await.unwrap();

        move_book_in_pool(&pool, "b1", Some("T1"), "user").await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_source='user'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P1' AND book_id='b1'").await, 1);
    }

    // 移回未分类（topic_id NULL）：脱离旧项目，无新项目可接
    #[tokio::test]
    async fn move_to_uncategorized_detaches_old_project() {
        let pool = setup().await;
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b1','T1','user')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO projects (id, source_topic_id) VALUES ('P1','T1')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_books (project_id, book_id) VALUES ('P1','b1')").execute(&pool).await.unwrap();

        move_book_in_pool(&pool, "b1", None, "ai").await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id IS NULL AND topic_source='ai'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE book_id='b1'").await, 0);
    }

    // 软删的旧项目不参与同步（只同步活项目，历史行为一致）
    #[tokio::test]
    async fn soft_deleted_project_is_ignored() {
        let pool = setup().await;
        sqlx::query("INSERT INTO books (id, topic_id, topic_source) VALUES ('b1','T1','ai')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO projects (id, source_topic_id, is_deleted) VALUES ('P1','T1',1)").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO project_books (project_id, book_id) VALUES ('P1','b1')").execute(&pool).await.unwrap();

        move_book_in_pool(&pool, "b1", Some("T2"), "user").await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P1' AND book_id='b1'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id='T2'").await, 1);
    }
}

// ── 大纲 2.0 / 阶段 2b：ChangeSet 跨表原子写（apply_outline_change_op）测试 ─────
#[cfg(test)]
mod outline_change_op_tests {
    use super::*;
    use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
    use sqlx::Row;

    // 命令触及的全部表的最小子集（列名与迁移一致，多余列省略）
    const SCHEMA: &str = r#"
        CREATE TABLE canvas_clusters (id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT,
            source_message_id TEXT, title TEXT, cluster_source TEXT, archetype TEXT,
            parent_cluster_id TEXT, island_id TEXT, sort_key REAL, node_kind TEXT,
            position_x REAL DEFAULT 0, position_y REAL DEFAULT 0, position_locked INTEGER DEFAULT 0,
            is_deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
        CREATE TABLE canvas_nodes (id TEXT PRIMARY KEY, book_id TEXT, project_id TEXT,
            cluster_id TEXT, birth_batch_id TEXT, label TEXT NOT NULL, detail_json TEXT,
            node_source TEXT, position_x REAL DEFAULT 0, position_y REAL DEFAULT 0,
            position_locked INTEGER DEFAULT 0, is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL);
        CREATE TABLE canvas_edges (id TEXT PRIMARY KEY, source_node_id TEXT, target_node_id TEXT,
            source_kind TEXT NOT NULL DEFAULT 'node', target_kind TEXT NOT NULL DEFAULT 'node');
        CREATE TABLE canvas_materials (id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL,
            content TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE cluster_embeddings (cluster_id TEXT PRIMARY KEY);
        CREATE TABLE cluster_merged_sources (cluster_id TEXT NOT NULL, message_id TEXT NOT NULL,
            created_at INTEGER NOT NULL, PRIMARY KEY (cluster_id, message_id));
    "#;

    async fn setup() -> SqlitePool {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        sqlx::query(SCHEMA).execute(&pool).await.unwrap();
        pool
    }

    async fn count(pool: &SqlitePool, sql: &str) -> i64 {
        sqlx::query(sql).fetch_one(pool).await.unwrap().get::<i64, _>("n")
    }

    fn create_input(cluster: &str, node: &str, text: &str) -> OutlineChangeOpInput {
        OutlineChangeOpInput::CreateNode(OutlineCreateNodeInput {
            topic_id: "P1".into(),
            cluster_id: cluster.into(),
            node_id: node.into(),
            text: text.into(),
            node_kind: "claim".into(),
            island_id: Some("isl-1".into()),
            parent_cluster_id: None,
            sort_key: Some(1000.0),
            source_message_id: Some("m1".into()),
            extra_source_message_ids: vec!["m2".into()],
            created_at: 100,
        })
    }

    // 新增观点 = 1 簇 + 1 节点 + 来源记账，陈述句同时落簇标题与节点标签
    #[tokio::test]
    async fn create_node_writes_cluster_node_and_sources() {
        let pool = setup().await;
        apply_outline_change_op_in_pool(&pool, &create_input("c1", "n1", "睡眠不足会降低决策质量")).await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='c1' AND project_id='P1' AND title='睡眠不足会降低决策质量' AND node_kind='claim' AND island_id='isl-1' AND sort_key=1000").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='n1' AND cluster_id='c1' AND label='睡眠不足会降低决策质量' AND birth_batch_id='c1'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM cluster_merged_sources WHERE cluster_id='c1' AND message_id='m2'").await, 1);
    }

    // 崩溃续跑：同一条操作用同一批预分配 id 重放，不产生第二份数据
    #[tokio::test]
    async fn create_node_replay_is_idempotent() {
        let pool = setup().await;
        apply_outline_change_op_in_pool(&pool, &create_input("c1", "n1", "第一版")).await.unwrap();
        apply_outline_change_op_in_pool(&pool, &create_input("c1", "n1", "第一版")).await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM cluster_merged_sources").await, 1);
    }

    // 改写陈述：一簇一节点时镜像写节点标签
    #[tokio::test]
    async fn rewrite_node_mirrors_label_for_single_node_cluster() {
        let pool = setup().await;
        apply_outline_change_op_in_pool(&pool, &create_input("c1", "n1", "旧陈述")).await.unwrap();

        apply_outline_change_op_in_pool(&pool, &OutlineChangeOpInput::RewriteNode(OutlineRewriteNodeInput {
            cluster_id: "c1".into(),
            title: Some("新陈述".into()),
            label: Some("新陈述".into()),
        })).await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='c1' AND title='新陈述'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='n1' AND label='新陈述'").await, 1);
    }

    // 存量多节点旧卡：只改簇标题，板块文字一个不动
    #[tokio::test]
    async fn rewrite_node_keeps_legacy_multi_node_labels() {
        let pool = setup().await;
        apply_outline_change_op_in_pool(&pool, &create_input("c1", "n1", "旧陈述")).await.unwrap();
        sqlx::query("INSERT INTO canvas_nodes (id, cluster_id, label, created_at) VALUES ('n2','c1','要点二',100)")
            .execute(&pool).await.unwrap();

        apply_outline_change_op_in_pool(&pool, &OutlineChangeOpInput::RewriteNode(OutlineRewriteNodeInput {
            cluster_id: "c1".into(),
            title: Some("新陈述".into()),
            label: Some("新陈述".into()),
        })).await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='c1' AND title='新陈述'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE label='旧陈述'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE label='要点二'").await, 1);
    }

    // 删节点：簇 + 节点 + 材料 + 两类边 + 附属记账一起走，别的簇一行不动
    #[tokio::test]
    async fn delete_node_clears_all_dependents() {
        let pool = setup().await;
        apply_outline_change_op_in_pool(&pool, &create_input("c1", "n1", "待删")).await.unwrap();
        apply_outline_change_op_in_pool(&pool, &create_input("c2", "n2", "留下")).await.unwrap();
        sqlx::query("INSERT INTO canvas_materials (id, cluster_id, content, created_at) VALUES ('mat1','c1','材料',100)")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_materials (id, cluster_id, content, created_at) VALUES ('mat2','c2','材料',100)")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_edges (id, source_node_id, target_node_id) VALUES ('e1','n1','n2')")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO canvas_edges (id, source_node_id, target_node_id, source_kind, target_kind) VALUES ('e2','c1','c2','cluster','cluster')")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO cluster_embeddings (cluster_id) VALUES ('c1')").execute(&pool).await.unwrap();

        apply_outline_change_op_in_pool(&pool, &OutlineChangeOpInput::DeleteNode(OutlineDeleteNodeInput {
            cluster_id: "c1".into(),
        })).await.unwrap();

        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='c1'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE cluster_id='c1'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_materials WHERE cluster_id='c1'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_edges").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM cluster_embeddings WHERE cluster_id='c1'").await, 0);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM cluster_merged_sources WHERE cluster_id='c1'").await, 0);
        // 邻居完好
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='c2'").await, 1);
        assert_eq!(count(&pool, "SELECT COUNT(*) AS n FROM canvas_materials WHERE cluster_id='c2'").await, 1);
    }
}
