//! BEV-377 第二步：BM25 通路的中英混排分词。
//!
//! 写入（write_chapter_phase1 落 chunk_fts）与查询（search_chunks_fts）共用
//! `fts_tokenize`，保证 token 口径一致——否则查询词分出的 token 与库里存的
//! token 对不上，MATCH 永远落空。
//!
//! jieba 的 `cut_for_search`（搜索引擎模式，开 HMM）在长词基础上再细分出短词，
//! 适合检索场景召回率优先；英文/数字串 jieba 不切分，原样作为一个 token 保留
//! （转小写后与查询侧归一）。

use jieba_rs::Jieba;
use std::sync::OnceLock;

static JIEBA: OnceLock<Jieba> = OnceLock::new();

fn jieba() -> &'static Jieba {
    JIEBA.get_or_init(Jieba::new)
}

/// 对文本做搜索模式分词，token 转小写、过滤纯空白 token，空格连接返回。
/// 空串/纯空白输入返回空串。
pub fn fts_tokenize(text: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }
    let j = jieba();
    j.cut_for_search(text, true)
        .into_iter()
        .map(|t| t.word.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_cn_en_splits_correctly() {
        let out = fts_tokenize("人工智能的CUDA生态");
        let parts: Vec<&str> = out.split(' ').collect();
        assert!(parts.contains(&"人工智能"), "tokens={parts:?}");
        assert!(parts.contains(&"cuda"), "tokens={parts:?}");
    }

    #[test]
    fn numeric_code_stays_whole_token() {
        let out = fts_tokenize("300136 是股票代码");
        let parts: Vec<&str> = out.split(' ').collect();
        assert!(parts.contains(&"300136"), "tokens={parts:?}");
    }

    #[test]
    fn upper_case_normalized_to_lower() {
        let out = fts_tokenize("CUDA");
        assert!(out.contains("cuda"), "tokens={out:?}");
        assert!(!out.contains("CUDA"), "tokens={out:?}");
    }

    #[test]
    fn empty_text_returns_empty() {
        assert_eq!(fts_tokenize(""), "");
        assert_eq!(fts_tokenize("   "), "");
    }

    // 建 fts5 虚表 + 插入 + MATCH + bm25 排序——同时验证链接的 SQLite 编译了 FTS5 模块。
    #[tokio::test]
    async fn fts5_virtual_table_works_in_memory_sqlite() {
        use sqlx::sqlite::SqlitePool;
        use sqlx::Row;

        let pool = SqlitePool::connect("sqlite::memory:")
            .await
            .expect("open in-memory sqlite");

        sqlx::raw_sql(
            "CREATE VIRTUAL TABLE chunk_fts USING fts5(tokens, chunk_id UNINDEXED, book_id UNINDEXED)",
        )
        .execute(&pool)
        .await
        .expect("FTS5 module 不可用：检查 sqlx sqlite feature 是否 bundled 含 FTS5");

        sqlx::query("INSERT INTO chunk_fts(tokens, chunk_id, book_id) VALUES (?, ?, ?)")
            .bind(fts_tokenize("英伟达的CUDA生态很强"))
            .bind("p1")
            .bind("b1")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO chunk_fts(tokens, chunk_id, book_id) VALUES (?, ?, ?)")
            .bind(fts_tokenize("今天天气不错"))
            .bind("p2")
            .bind("b1")
            .execute(&pool)
            .await
            .unwrap();

        let rows = sqlx::query(
            "SELECT chunk_id, bm25(chunk_fts) AS rank FROM chunk_fts WHERE chunk_fts MATCH ? ORDER BY rank",
        )
        .bind("cuda")
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(rows.len(), 1, "只应命中含 cuda 的那条");
        let chunk_id: String = rows[0].get("chunk_id");
        assert_eq!(chunk_id, "p1");
    }
}
