use keyring::{Entry, Error as KeyringError};
use serde::Deserialize;
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

const KEYRING_SERVICE: &str = "reading-sby";
const DB_KEY: &str = "sqlite:reading-sby.db";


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
            write_chapter_phase1
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
