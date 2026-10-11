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

/// C4（docs/C组需求-产品真实缺陷.md）：剥掉 context_text 开头的旧版书名前缀
/// `本段出自《书名》`，只截到第一个 `》`，其后的「章题」部分原样保留——章题是刻意
/// 进 FTS 索引的检索资产（用户实际会搜的词，如章节名），不能被误伤。
///
/// 书名在同一本书内对每个 chunk 恒定重复，对检索没有区分度，纯粹是分词后的底噪；
/// 新模板（contextAnnotationService.buildChapterSystemMessage，C4 源头修复）已不再
/// 在输出里写书名，直接以 `本段出自「章题」，` 开头，天然不匹配本函数的前缀，原样
/// 放过，无需剥离。
///
/// 保守策略：认不出的形态（英文注释、无该前缀的其他旧数据）一律原样返回，不强行处理，
/// 避免把本应保留的内容误剥掉。
pub fn strip_book_title_prefix(text: &str) -> &str {
    const PREFIX: &str = "本段出自《"; // i18n-exception: 匹配前端写进数据库的中文上下文前缀，是数据
    if let Some(rest) = text.strip_prefix(PREFIX) {
        if let Some(idx) = rest.find('》') {
            return &rest[idx + '》'.len_utf8()..];
        }
    }
    text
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

    // ── C4：strip_book_title_prefix ──────────────────────────────────────

    #[test]
    fn strip_book_title_prefix_removes_book_name_keeps_chapter_title() {
        let out = strip_book_title_prefix("本段出自《深入理解计算机系统》「第五章：链接」，讨论了静态链接与动态链接的区别");
        assert!(!out.contains("深入理解计算机系统"), "书名应被剥掉: {out:?}");
        assert!(out.contains("第五章：链接"), "章题应保留: {out:?}");
        assert_eq!(out, "「第五章：链接」，讨论了静态链接与动态链接的区别");
    }

    #[test]
    fn strip_book_title_prefix_passes_through_when_no_book_prefix() {
        // 新模板（C4 源头修复）不再写书名，直接以「本段出自「章题」」开头，不匹配旧前缀
        let text = "本段出自「第五章：链接」，讨论了静态链接与动态链接的区别";
        assert_eq!(strip_book_title_prefix(text), text);
    }

    #[test]
    fn strip_book_title_prefix_passes_through_english_annotation() {
        let text = "This passage is from \"Chapter 5: Linking\", it discusses static and dynamic linking";
        assert_eq!(strip_book_title_prefix(text), text);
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
