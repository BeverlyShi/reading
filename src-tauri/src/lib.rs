use keyring::{Entry, Error as KeyringError};
use serde::Deserialize;
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

const KEYRING_SERVICE: &str = "reading-sby";
const DB_KEY: &str = "sqlite:reading-sby.db";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MindmapNodeInput {
    id: String,
    book_id: String,
    parent_id: Option<String>,
    label: String,
    detail: Option<String>,
    source_quote: Option<String>,
    cfi_hint: Option<String>,
    node_type: String,
    node_source: String,
    chapter_ref: Option<String>,
    sort_order: i64,
    position_x: Option<f64>,
    position_y: Option<f64>,
    created_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MindmapMetaPatchInput {
    book_id: String,
    book_type: Option<String>,
    root_locked: Option<bool>,
    last_generated_at: Option<i64>,
    generated_chapters: Option<Vec<String>>,
    update_interval_pages: Option<i64>,
}

fn generated_chapters_json(chapters: &Option<Vec<String>>) -> Result<Option<String>, String> {
    chapters
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())
}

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

#[tauri::command]
async fn write_mindmap_batch_with_nodes(
    db_instances: State<'_, DbInstances>,
    batch_id: String,
    nodes: Vec<MindmapNodeInput>,
    meta: MindmapMetaPatchInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let now = chrono_millis();

    for node in nodes {
        sqlx::query(
            r#"
            INSERT INTO mind_map_nodes
              (id, book_id, parent_id, label, detail, source_quote, cfi_hint,
               node_type, node_source, chapter_ref, is_locked, is_deleted,
               sort_order, position_x, position_y, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              label        = excluded.label,
              detail       = excluded.detail,
              source_quote = excluded.source_quote,
              cfi_hint     = excluded.cfi_hint,
              sort_order   = excluded.sort_order,
              updated_at   = excluded.updated_at
            WHERE mind_map_nodes.is_locked = 0
            "#,
        )
        .bind(node.id)
        .bind(node.book_id)
        .bind(node.parent_id)
        .bind(node.label)
        .bind(node.detail)
        .bind(node.source_quote)
        .bind(node.cfi_hint)
        .bind(node.node_type)
        .bind(node.node_source)
        .bind(node.chapter_ref)
        .bind(node.sort_order)
        .bind(node.position_x)
        .bind(node.position_y)
        .bind(node.created_at)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    sqlx::query("UPDATE mind_map_pending_batches SET status = 'done', updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(batch_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    patch_mindmap_meta(&mut tx, meta, now).await?;
    tx.commit().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn rewrite_mindmap_nodes(
    db_instances: State<'_, DbInstances>,
    book_id: String,
    nodes: Vec<MindmapNodeInput>,
    meta: MindmapMetaPatchInput,
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {DB_KEY}"))?;

    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let now = chrono_millis();

    sqlx::query(
        r#"
        UPDATE mind_map_nodes SET is_deleted = 1, updated_at = ?
        WHERE book_id = ? AND node_source = 'ai' AND is_deleted = 0 AND is_locked = 0
        "#,
    )
    .bind(now)
    .bind(book_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    for node in nodes {
        sqlx::query(
            r#"
            INSERT INTO mind_map_nodes
              (id, book_id, parent_id, label, detail, source_quote, cfi_hint,
               node_type, node_source, chapter_ref, is_locked, is_deleted,
               sort_order, position_x, position_y, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              is_deleted   = 0,
              label        = excluded.label,
              detail       = excluded.detail,
              source_quote = excluded.source_quote,
              cfi_hint     = excluded.cfi_hint,
              sort_order   = excluded.sort_order,
              updated_at   = excluded.updated_at
            "#,
        )
        .bind(node.id)
        .bind(node.book_id)
        .bind(node.parent_id)
        .bind(node.label)
        .bind(node.detail)
        .bind(node.source_quote)
        .bind(node.cfi_hint)
        .bind(node.node_type)
        .bind(node.node_source)
        .bind(node.chapter_ref)
        .bind(node.sort_order)
        .bind(node.position_x)
        .bind(node.position_y)
        .bind(node.created_at)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    patch_mindmap_meta(&mut tx, meta, now).await?;
    tx.commit().await.map_err(|e| e.to_string())
}

async fn patch_mindmap_meta(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    meta: MindmapMetaPatchInput,
    now: i64,
) -> Result<(), String> {
    let generated_chapters = generated_chapters_json(&meta.generated_chapters)?;
    let has_book_type = meta.book_type.is_some();
    let has_root_locked = meta.root_locked.is_some();
    let has_last_generated_at = meta.last_generated_at.is_some();
    let has_generated_chapters = meta.generated_chapters.is_some();
    let has_update_interval_pages = meta.update_interval_pages.is_some();

    sqlx::query(
        r#"
        INSERT INTO mind_map_meta
          (book_id, book_type, root_locked, last_generated_at, generated_chapters, update_interval_pages, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(book_id) DO UPDATE SET
          book_type = CASE WHEN ? THEN excluded.book_type ELSE mind_map_meta.book_type END,
          root_locked = CASE WHEN ? THEN excluded.root_locked ELSE mind_map_meta.root_locked END,
          last_generated_at = CASE WHEN ? THEN excluded.last_generated_at ELSE mind_map_meta.last_generated_at END,
          generated_chapters = CASE WHEN ? THEN excluded.generated_chapters ELSE mind_map_meta.generated_chapters END,
          update_interval_pages = CASE WHEN ? THEN excluded.update_interval_pages ELSE mind_map_meta.update_interval_pages END
        "#,
    )
    .bind(meta.book_id)
    .bind(meta.book_type)
    .bind(meta.root_locked.unwrap_or(false))
    .bind(meta.last_generated_at)
    .bind(generated_chapters)
    .bind(meta.update_interval_pages.unwrap_or(5))
    .bind(now)
    .bind(has_book_type)
    .bind(has_root_locked)
    .bind(has_last_generated_at)
    .bind(has_generated_chapters)
    .bind(has_update_interval_pages)
    .execute(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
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
            write_mindmap_batch_with_nodes,
            rewrite_mindmap_nodes
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
