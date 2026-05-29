use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

mod vector;

const KEYRING_SERVICE: &str = "reading-sby";
const DB_KEY: &str = "sqlite:reading-sby.db";

/// 硅基流动 embedding（BAAI/bge-m3）API key，硬编码于后端（BEV-40）。
/// 不走 Keychain：embedding 是后台基建，统一用此内置 key。
const SILICONFLOW_API_KEY: &str = "sk-qxeojmmpujhqdyjzmlbgbpuqdcmuxsekutvbdjqtxcwygcvq";


#[tauri::command]
fn get_api_key(provider: String) -> Result<String, String> {
    if provider == "siliconflow" {
        return Ok(SILICONFLOW_API_KEY.to_string());
    }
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MmNodeInput {
    id: String,
    book_id: String,
    parent_id: Option<String>,
    label: String,
    detail: Option<String>,
    node_type: String,
    node_source: String,
    chapter_ref: Option<String>,
    sort_order: i64,
    is_locked: bool,
    created_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeSentenceInput {
    node_id: String,
    sentence_id: String,
    seq: i64,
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


/// 原子写入一章的论点节点 + 句子关联 + 更新阶段二进度
/// chapter_ref 用于在写入新节点前软删该章的旧 AI 节点（幂等重跑）
#[tauri::command]
async fn write_mm_analysis_result(
    db_instances: State<'_, DbInstances>,
    book_id: String,
    chapter_ref: Option<String>,  // 该章 href，用于软删旧节点
    nodes: Vec<MmNodeInput>,
    node_sentences: Vec<NodeSentenceInput>,
    phase2_progress: String,  // JSON: {"done":n,"total":n}
    phase2_done: bool,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let now = chrono_millis();

    // 软删该章节未锁定的旧 AI 节点（支持幂等重跑，不影响用户锁定节点）
    if let Some(ref chapter) = chapter_ref {
        sqlx::query(
            r#"
            UPDATE mm_nodes
            SET is_deleted = 1, updated_at = ?
            WHERE book_id = ? AND chapter_ref = ? AND node_source = 'ai' AND is_locked = 0
            "#,
        )
        .bind(now)
        .bind(&book_id)
        .bind(chapter)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    for node in nodes {
        sqlx::query(
            r#"
            INSERT INTO mm_nodes
              (id, book_id, parent_id, label, detail, node_type, node_source,
               chapter_ref, sort_order, is_locked, is_deleted, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              label       = excluded.label,
              detail      = excluded.detail,
              sort_order  = excluded.sort_order,
              updated_at  = excluded.updated_at
            WHERE mm_nodes.is_locked = 0
            "#,
        )
        .bind(node.id)
        .bind(node.book_id)
        .bind(node.parent_id)
        .bind(node.label)
        .bind(node.detail)
        .bind(node.node_type)
        .bind(node.node_source)
        .bind(node.chapter_ref)
        .bind(node.sort_order)
        .bind(node.is_locked)
        .bind(node.created_at)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    for ns in node_sentences {
        sqlx::query(
            r#"
            INSERT OR IGNORE INTO node_sentences (node_id, sentence_id, seq)
            VALUES (?, ?, ?)
            "#,
        )
        .bind(ns.node_id)
        .bind(ns.sentence_id)
        .bind(ns.seq)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    sqlx::query(
        r#"
        UPDATE mm_book_status
        SET phase2_progress = ?,
            phase2_done     = ?,
            updated_at      = ?
        WHERE book_id = ?
        "#,
    )
    .bind(phase2_progress)
    .bind(phase2_done)
    .bind(now)
    .bind(book_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())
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

    // 1. 删除该章旧数据（幂等，支持重跑）
    //    先删 sentences（引用 paragraph_chunks），再删 paragraph_chunks，再删 chapter_chunks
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
              (id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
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
async fn search_similar_in_pool(
    pool: &sqlx::SqlitePool,
    book_id: &str,
    query_embedding: &[f32],
    top_k: i64,
) -> Result<SearchResult, String> {
    if query_embedding.is_empty() {
        return Err("query_embedding 为空".to_string());
    }
    if top_k <= 0 {
        return Ok(SearchResult { results: Vec::new(), skipped: 0 });
    }

    let rows = sqlx::query("SELECT chunk_id, embedding, dim FROM chunk_embeddings WHERE book_id = ?")
        .bind(book_id)
        .fetch_all(pool)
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
) -> Result<SearchResult, String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    search_similar_in_pool(pool, &book_id, &query_embedding, top_k).await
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
        .plugin(tauri_plugin_http::init())
        .setup(|_app| {
            #[cfg(debug_assertions)]
            {
                use tauri::Manager;
                if let Some(window) = _app.get_webview_window("main") {
                    window.open_devtools();
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_api_key,
            set_api_key,
            write_mm_analysis_result,
            write_chapter_phase1,
            write_chunk_embeddings_batch,
            search_similar_chunks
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
