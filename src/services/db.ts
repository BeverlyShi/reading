import Database from '@tauri-apps/plugin-sql';

let initPromise: Promise<Database> | null = null;

// Versioned migrations — append new entries to add future schema changes
// 导出供迁移回归测试分步驱动（先升到某版 → seed → 再升）；生产逻辑不依赖此导出。
export const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS books (
        id           TEXT    PRIMARY KEY,
        file_path    TEXT    NOT NULL UNIQUE,
        title        TEXT    NOT NULL,
        author       TEXT    NOT NULL DEFAULT '',
        language     TEXT    NOT NULL DEFAULT 'en',
        cover_data   TEXT,
        format       TEXT    NOT NULL DEFAULT 'epub',
        total_chars  INTEGER,
        toc          TEXT,
        created_at   INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reading_progress (
        book_id          TEXT    PRIMARY KEY,
        cfi_position     TEXT,
        progress_percent REAL    NOT NULL DEFAULT 0,
        current_chapter  TEXT,
        last_read_at     INTEGER,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS translations (
        id               TEXT    PRIMARY KEY,
        book_id          TEXT    NOT NULL,
        source_text      TEXT    NOT NULL,
        target_text      TEXT    NOT NULL,
        context_sentence TEXT,
        cfi_position     TEXT,
        highlight_type   TEXT    NOT NULL DEFAULT 'translated',
        provider         TEXT,
        created_at       INTEGER NOT NULL,
        is_flashcard     INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS mind_map_nodes (
        id           TEXT    PRIMARY KEY,
        book_id      TEXT    NOT NULL,
        parent_id    TEXT,
        label        TEXT    NOT NULL,
        detail       TEXT,
        source_quote TEXT,
        cfi_hint     TEXT,
        node_type    TEXT    NOT NULL,
        node_source  TEXT    NOT NULL DEFAULT 'ai',
        chapter_ref  TEXT,
        is_locked    INTEGER NOT NULL DEFAULT 0,
        is_deleted   INTEGER NOT NULL DEFAULT 0,
        sort_order   INTEGER NOT NULL DEFAULT 0,
        position_x   REAL,
        position_y   REAL,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS mind_map_meta (
        book_id               TEXT    PRIMARY KEY,
        book_type             TEXT,
        root_locked           INTEGER NOT NULL DEFAULT 0,
        last_generated_at     INTEGER,
        generated_chapters    TEXT,
        update_interval_pages INTEGER NOT NULL DEFAULT 5,
        created_at            INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS mind_map_pending_batches (
        id           TEXT    PRIMARY KEY,
        book_id      TEXT    NOT NULL,
        chapter_href TEXT    NOT NULL,
        text_content TEXT    NOT NULL,
        cfi_start    TEXT,
        cfi_end      TEXT,
        status       TEXT    NOT NULL DEFAULT 'pending',
        retry_count  INTEGER NOT NULL DEFAULT 0,
        error_msg    TEXT,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 3,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_mmn_book_deleted_sort
        ON mind_map_nodes(book_id, is_deleted, sort_order);
      CREATE INDEX IF NOT EXISTS idx_mmpb_book_status_created
        ON mind_map_pending_batches(book_id, status, created_at);
    `,
  },
  {
    version: 4,
    sql: `DELETE FROM settings WHERE key = 'deepseek_api_key';`,
  },
  {
    // v5: 新脑图系统（句子预标注 + 论点节点 + 已读追踪）
    // 旧 mind_map_* 表软废弃：不删除，停止写入
    version: 5,
    sql: `
      -- 句子预标注表（阶段一产出）
      CREATE TABLE IF NOT EXISTS sentences (
        id           TEXT    PRIMARY KEY,
        book_id      TEXT    NOT NULL,
        chapter_href TEXT    NOT NULL,
        ordinal      INTEGER NOT NULL,
        text         TEXT    NOT NULL,
        cfi_range    TEXT    NOT NULL,
        created_at   INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_sentences_book_chapter
        ON sentences(book_id, chapter_href, ordinal);

      -- 新论点节点表
      CREATE TABLE IF NOT EXISTS mm_nodes (
        id          TEXT    PRIMARY KEY,
        book_id     TEXT    NOT NULL,
        parent_id   TEXT,
        label       TEXT    NOT NULL,
        detail      TEXT,
        node_type   TEXT    NOT NULL,
        node_source TEXT    NOT NULL DEFAULT 'ai',
        chapter_ref TEXT,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        is_locked   INTEGER NOT NULL DEFAULT 0,
        is_deleted  INTEGER NOT NULL DEFAULT 0,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_mm_nodes_book_deleted
        ON mm_nodes(book_id, is_deleted, sort_order);
      CREATE INDEX IF NOT EXISTS idx_mm_nodes_chapter
        ON mm_nodes(book_id, chapter_ref);

      -- 节点与句子多对多关联
      CREATE TABLE IF NOT EXISTS node_sentences (
        node_id     TEXT    NOT NULL,
        sentence_id TEXT    NOT NULL,
        seq         INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (node_id, sentence_id),
        FOREIGN KEY (node_id)     REFERENCES mm_nodes(id) ON DELETE CASCADE,
        FOREIGN KEY (sentence_id) REFERENCES sentences(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_node_sentences_node
        ON node_sentences(node_id, seq);

      -- 已读章节状态（防剧透）
      CREATE TABLE IF NOT EXISTS chapter_read_status (
        book_id       TEXT    NOT NULL,
        chapter_href  TEXT    NOT NULL,
        read_seconds  INTEGER NOT NULL DEFAULT 0,
        is_read       INTEGER NOT NULL DEFAULT 0,
        last_active_at INTEGER NOT NULL,
        PRIMARY KEY (book_id, chapter_href),
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_chapter_read_status_book
        ON chapter_read_status(book_id, is_read);

      -- 全书处理状态（记录两阶段进度，支持断点续跑）
      CREATE TABLE IF NOT EXISTS mm_book_status (
        book_id         TEXT    PRIMARY KEY,
        phase1_done     INTEGER NOT NULL DEFAULT 0,
        phase2_done     INTEGER NOT NULL DEFAULT 0,
        phase2_progress TEXT,
        last_error      TEXT,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
    `,
  },
  {
    // v6: 语义分块层（chapter_chunks + paragraph_chunks）
    // sentences 表新增 chunk 关联字段，支持 chunk-level 定位
    version: 6,
    sql: `
      -- 章节块（每章一条，超大章节 >20000 字时内部拆分为多条）
      CREATE TABLE IF NOT EXISTS chapter_chunks (
        id                TEXT    PRIMARY KEY,
        book_id           TEXT    NOT NULL,
        chapter_href      TEXT    NOT NULL,
        chapter_title     TEXT,
        char_count        INTEGER NOT NULL DEFAULT 0,
        cfi_start         TEXT,
        cfi_end           TEXT,
        summary_order     INTEGER NOT NULL DEFAULT 0,
        extraction_status TEXT    NOT NULL DEFAULT 'pending',
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_chapter_chunks_book
        ON chapter_chunks(book_id, chapter_href);
      CREATE INDEX IF NOT EXISTS idx_chapter_chunks_status
        ON chapter_chunks(book_id, extraction_status);

      -- 段落组块（章节内按 h2/h3 硬边界 + 1500 字长度边界分割）
      CREATE TABLE IF NOT EXISTS paragraph_chunks (
        id               TEXT    PRIMARY KEY,
        book_id          TEXT    NOT NULL,
        chapter_chunk_id TEXT    NOT NULL,
        text             TEXT    NOT NULL,
        char_count       INTEGER NOT NULL DEFAULT 0,
        cfi_start        TEXT,
        cfi_end          TEXT,
        seq              INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
        FOREIGN KEY (chapter_chunk_id) REFERENCES chapter_chunks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_paragraph_chunks_chapter
        ON paragraph_chunks(chapter_chunk_id, seq);

      -- sentences 表追加 chunk 关联字段（nullable，向后兼容旧数据）
      ALTER TABLE sentences ADD COLUMN chunk_id TEXT;
      ALTER TABLE sentences ADD COLUMN seq_in_chunk INTEGER;
      CREATE INDEX IF NOT EXISTS idx_sentences_chunk
        ON sentences(chunk_id, seq_in_chunk);
    `,
  },
  {
    // v7: 清理 V1 脑图残留表（mind_map_nodes / mind_map_meta / mind_map_pending_batches）
    // 这三张表自 v5 起已停止写入，现在彻底删除，释放存储空间
    version: 7,
    sql: `
      DROP INDEX IF EXISTS idx_mmn_book_deleted_sort;
      DROP INDEX IF EXISTS idx_mmpb_book_status_created;
      DROP TABLE IF EXISTS mind_map_pending_batches;
      DROP TABLE IF EXISTS mind_map_nodes;
      DROP TABLE IF EXISTS mind_map_meta;
    `,
  },
  {
    // v8: 向量存储层（chunk_embeddings）
    // 每个 paragraph_chunk 一条向量，embedding 存小端 float32 BLOB（读写/cosine 全在 Rust）
    version: 8,
    sql: `
      CREATE TABLE IF NOT EXISTS chunk_embeddings (
        chunk_id   TEXT    PRIMARY KEY,   -- 1:1 关联 paragraph_chunks.id
        book_id    TEXT    NOT NULL,      -- 反范式，检索时只扫一本书的向量
        embedding  BLOB    NOT NULL,      -- 小端 float32，1024 维 = 4096 字节
        dim        INTEGER NOT NULL,      -- 1024，校验 + 未来换模型
        model      TEXT    NOT NULL,      -- 'BAAI/bge-m3'
        created_at INTEGER NOT NULL,
        FOREIGN KEY (chunk_id) REFERENCES paragraph_chunks(id) ON DELETE CASCADE,
        FOREIGN KEY (book_id)  REFERENCES books(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_book
        ON chunk_embeddings(book_id);
    `,
  },
  {
    // v9: embedding 完成状态（用于区分完成、部分失败、无 key 跳过）
    version: 9,
    sql: `
      ALTER TABLE mm_book_status ADD COLUMN embedding_status TEXT DEFAULT 'pending';
      ALTER TABLE mm_book_status ADD COLUMN embedding_model TEXT;
    `,
  },
  {
    // v10: 内容统一层 + 主题系统
    // 新建 topics / content_raw；扩展 books / mm_book_status（全部 ALTER TABLE，零迁移成本）
    version: 10,
    sql: `
      CREATE TABLE IF NOT EXISTS topics (
        id         TEXT    PRIMARY KEY,
        name       TEXT    NOT NULL UNIQUE,
        summary    TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS content_raw (
        book_id  TEXT PRIMARY KEY,
        raw_text TEXT NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      ALTER TABLE books ADD COLUMN source_url  TEXT;
      ALTER TABLE books ADD COLUMN tags        TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE books ADD COLUMN topic_id    TEXT REFERENCES topics(id);
      ALTER TABLE books ADD COLUMN ai_summary  TEXT;

      ALTER TABLE mm_book_status ADD COLUMN lightweight_ai_done INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE mm_book_status ADD COLUMN kg_done             INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE mm_book_status ADD COLUMN kg_progress         TEXT    NOT NULL DEFAULT '{}';

      CREATE INDEX IF NOT EXISTS idx_books_format   ON books(format);
      CREATE INDEX IF NOT EXISTS idx_books_topic_id ON books(topic_id);
      CREATE INDEX IF NOT EXISTS idx_topics_name    ON topics(name);
    `,
  },
  {
    // v11: 知识图谱层
    // 新建 kg_nodes / kg_node_sources / kg_relations / kg_relation_sources
    version: 11,
    sql: `
      CREATE TABLE IF NOT EXISTS kg_nodes (
        id           TEXT    PRIMARY KEY,
        topic_id     TEXT    NOT NULL REFERENCES topics(id),
        name         TEXT    NOT NULL,
        type         TEXT    NOT NULL CHECK(type IN ('concept','claim','evidence','action','theme')),
        summary      TEXT    NOT NULL DEFAULT '',
        confidence   REAL    NOT NULL DEFAULT 1.0,
        created_by   TEXT    NOT NULL DEFAULT 'ai',
        is_confirmed INTEGER NOT NULL DEFAULT 0,
        is_deleted   INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kg_node_sources (
        node_id  TEXT NOT NULL REFERENCES kg_nodes(id)         ON DELETE CASCADE,
        book_id  TEXT NOT NULL REFERENCES books(id)            ON DELETE CASCADE,
        chunk_id TEXT          REFERENCES paragraph_chunks(id) ON DELETE SET NULL,
        excerpt  TEXT,
        PRIMARY KEY (node_id, book_id)
      );

      CREATE TABLE IF NOT EXISTS kg_relations (
        id           TEXT    PRIMARY KEY,
        topic_id     TEXT    NOT NULL REFERENCES topics(id),
        from_node_id TEXT    NOT NULL REFERENCES kg_nodes(id),
        to_node_id   TEXT    NOT NULL REFERENCES kg_nodes(id),
        type         TEXT    NOT NULL CHECK(type IN ('contains','supports','similar','tension','applies_to')),
        explanation  TEXT    NOT NULL DEFAULT '',
        confidence   REAL    NOT NULL DEFAULT 1.0,
        created_by   TEXT    NOT NULL DEFAULT 'ai',
        is_confirmed INTEGER NOT NULL DEFAULT 0,
        is_deleted   INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kg_relation_sources (
        relation_id TEXT NOT NULL REFERENCES kg_relations(id) ON DELETE CASCADE,
        book_id     TEXT NOT NULL REFERENCES books(id)        ON DELETE CASCADE,
        PRIMARY KEY (relation_id, book_id)
      );

      CREATE INDEX IF NOT EXISTS idx_kg_nodes_topic    ON kg_nodes(topic_id, type)   WHERE is_deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_kg_relations_from ON kg_relations(from_node_id) WHERE is_deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_kg_relations_to   ON kg_relations(to_node_id)   WHERE is_deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_kg_node_src_book  ON kg_node_sources(book_id);
    `,
  },
  {
    // v12: KG 节点向量（格式与 chunk_embeddings 一致，用于 Layer 2 跨书去重）
    version: 12,
    sql: `
      CREATE TABLE IF NOT EXISTS kg_node_embeddings (
        node_id    TEXT    PRIMARY KEY,
        embedding  BLOB    NOT NULL,
        dim        INTEGER NOT NULL,
        model      TEXT    NOT NULL DEFAULT 'BAAI/bge-m3',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (node_id) REFERENCES kg_nodes(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_kg_node_emb_node ON kg_node_embeddings(node_id);
    `,
  },
  {
    // v13: 单书知识图谱层（book_kg_nodes / book_kg_edges / book_kg_meta）
    // 与 v11 跨书主题图谱（kg_nodes / kg_relations）完全隔离，前缀 book_kg_ 区分
    version: 13,
    sql: `
      CREATE TABLE IF NOT EXISTS book_kg_nodes (
        id                   TEXT    PRIMARY KEY,
        book_id              TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        name                 TEXT    NOT NULL,
        type                 TEXT    NOT NULL CHECK(type IN ('entity','concept','event','claim')),
        description          TEXT,
        chapter_ref          TEXT,
        confidence           REAL    NOT NULL DEFAULT 0.5,
        cross_para_potential TEXT    NOT NULL DEFAULT 'low'
                                     CHECK(cross_para_potential IN ('high','low')),
        occurrence_count     INTEGER NOT NULL DEFAULT 1,
        argument_strength    REAL    NOT NULL DEFAULT 0,
        is_deleted           INTEGER NOT NULL DEFAULT 0,
        created_at           INTEGER NOT NULL,
        updated_at           INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_book_kg_nodes_book
        ON book_kg_nodes(book_id, is_deleted);
      CREATE INDEX IF NOT EXISTS idx_book_kg_nodes_type
        ON book_kg_nodes(book_id, type) WHERE is_deleted = 0;

      CREATE TABLE IF NOT EXISTS book_kg_edges (
        id                TEXT    PRIMARY KEY,
        book_id           TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        source_node_id    TEXT    NOT NULL REFERENCES book_kg_nodes(id) ON DELETE CASCADE,
        target_node_id    TEXT    NOT NULL REFERENCES book_kg_nodes(id) ON DELETE CASCADE,
        rel_type          TEXT    NOT NULL
                                  CHECK(rel_type IN ('属于','支撑','论述','导致','对立')),
        confidence        REAL    NOT NULL DEFAULT 0.5,
        segment_id        TEXT,
        chapter_href      TEXT,
        char_offset_start INTEGER,
        char_offset_end   INTEGER,
        text_excerpt      TEXT,
        cfi               TEXT,
        created_at        INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_book_kg_edges_book
        ON book_kg_edges(book_id);
      CREATE INDEX IF NOT EXISTS idx_book_kg_edges_source
        ON book_kg_edges(source_node_id);
      CREATE INDEX IF NOT EXISTS idx_book_kg_edges_target
        ON book_kg_edges(target_node_id);

      CREATE TABLE IF NOT EXISTS book_kg_meta (
        book_id            TEXT    PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        status             TEXT    NOT NULL DEFAULT 'pending'
                                   CHECK(status IN ('pending','processing','done','error')),
        phase1_done        INTEGER NOT NULL DEFAULT 0,
        phase2_done        INTEGER NOT NULL DEFAULT 0,
        total_segments     INTEGER NOT NULL DEFAULT 0,
        processed_segments INTEGER NOT NULL DEFAULT 0,
        layout_type        TEXT,
        root_node_id       TEXT,
        layout_json        TEXT,
        error_msg          TEXT,
        started_at         INTEGER,
        completed_at       INTEGER,
        created_at         INTEGER NOT NULL,
        updated_at         INTEGER NOT NULL
      );
    `,
  },
  {
    version: 14,
    sql: `
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id          TEXT    PRIMARY KEY,
        book_id     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        role        TEXT    NOT NULL CHECK(role IN ('user','assistant')),
        content     TEXT    NOT NULL,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_conv_book
        ON ai_conversations(book_id, created_at);
    `,
  },
  {
    // v15: 对话驱动画布（BEV-113 / C1 BEV-118）
    // 用户在 AI 对话中提炼的逻辑图块，独立于书本自动生成的 KG（kg_* / book_kg_*）
    version: 15,
    sql: `
      -- 聚合簇：每条 AI 回复提炼出一个簇
      CREATE TABLE IF NOT EXISTS canvas_clusters (
        id                TEXT    PRIMARY KEY,
        book_id           TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        source_message_id TEXT,                       -- 来源 AI 消息 ID = ai_conversations.id
        source_quote      TEXT,                       -- 来源 AI 回复完整文本（截断至 500 字）
        position_x        REAL    NOT NULL DEFAULT 0, -- 簇整体位置
        position_y        REAL    NOT NULL DEFAULT 0,
        position_locked   INTEGER NOT NULL DEFAULT 0,
        created_at        INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_clusters_book ON canvas_clusters(book_id);

      -- 节点：簇内的核心命题
      CREATE TABLE IF NOT EXISTS canvas_nodes (
        id              TEXT    PRIMARY KEY,
        book_id         TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        cluster_id      TEXT    REFERENCES canvas_clusters(id) ON DELETE CASCADE,
        label           TEXT    NOT NULL,
        position_x      REAL    NOT NULL DEFAULT 0,   -- 相对于簇的偏移
        position_y      REAL    NOT NULL DEFAULT 0,
        position_locked INTEGER NOT NULL DEFAULT 0,
        created_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_nodes_book    ON canvas_nodes(book_id);
      CREATE INDEX IF NOT EXISTS idx_canvas_nodes_cluster ON canvas_nodes(cluster_id);

      -- 边：簇内关系（batch）+ 跨簇手动关系（user，C3）
      CREATE TABLE IF NOT EXISTS canvas_edges (
        id                 TEXT    PRIMARY KEY,
        book_id            TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        source_node_id     TEXT    NOT NULL REFERENCES canvas_nodes(id) ON DELETE CASCADE,
        target_node_id     TEXT    NOT NULL REFERENCES canvas_nodes(id) ON DELETE CASCADE,
        relationship_label TEXT,                      -- 中文短描述：导致/组成/对比/支撑
        relationship_type  TEXT,                      -- caused_by | composed_of | contrasts_with | supports
        evidence_quote     TEXT,                      -- 书中原文证据（仅 C3 手动连线 RAG 找到时填）
        edge_source        TEXT    NOT NULL DEFAULT 'batch', -- 'batch'(簇内) | 'user'(手动，C3)
        created_at         INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_edges_book ON canvas_edges(book_id);
    `,
  },
  {
    version: 16,
    sql: `
      -- 每日阅读时长统计（跨所有书聚合，一天一行）
      CREATE TABLE IF NOT EXISTS daily_reading_stats (
        day            TEXT PRIMARY KEY,        -- 本地日期 'YYYY-MM-DD'
        active_seconds INTEGER NOT NULL DEFAULT 0,
        updated_at     INTEGER NOT NULL
      );
    `,
  },
  {
    // C 方案富节点（BEV-128 / S1）：节点结构化分区 { role, summary, sections[] } 存为 JSON。
    // ADD COLUMN 为 O(1) 元数据操作、不重写表；旧行自动 NULL → 渲染层回退小标签（向后兼容）。
    version: 17,
    sql: `
      ALTER TABLE canvas_nodes ADD COLUMN detail_json TEXT;
    `,
  },
  {
    // BEV-155 回答原文引用与跳转：AI 回复携带的引用来源（[段落 N] → cfi + 原文）存为 JSON。
    // ADD COLUMN 为 O(1) 元数据操作；旧行 NULL → 无引用 UI（向后兼容）。
    version: 18,
    sql: `
      ALTER TABLE ai_conversations ADD COLUMN citations TEXT;
    `,
  },
  {
    // 画布可编辑能力地基（BEV-145 / B-2-1 BEV-152）。三件事：
    //  1. 节点/簇加来源标记（ai/user）——支撑「重新提炼覆盖前若有用户节点先确认」。
    //  2. 簇加 title（主题）——AI 提炼填 / 用户手填同一字段。
    //  3. 连线端点扩容到可接「簇」：重建 canvas_edges，去掉指向 canvas_nodes 的列级外键
    //     （pool 连接下 PRAGMA foreign_keys 未必生效，一旦生效，端点存簇 id 会违反该 FK），
    //     新增 source_kind/target_kind（node|cluster）。列名沿用 source_node_id/target_node_id
    //     以最小化上层改动；kind 列负责消歧。旧数据 kind 全默认 'node'，零丢失。
    //  注：原为 v18，与 main 已发布的 BEV-155 v18(citations) 撞号；合并 main 时按规矩顺延为 v19
    //     （已发布迁移不改号，未发布的本迁移排到其后）。
    version: 19,
    sql: `
      ALTER TABLE canvas_nodes    ADD COLUMN node_source    TEXT NOT NULL DEFAULT 'ai';
      ALTER TABLE canvas_clusters ADD COLUMN title          TEXT;
      ALTER TABLE canvas_clusters ADD COLUMN cluster_source TEXT NOT NULL DEFAULT 'ai';

      ALTER TABLE canvas_edges RENAME TO canvas_edges_old;
      CREATE TABLE canvas_edges (
        id                 TEXT    PRIMARY KEY,
        book_id            TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        source_node_id     TEXT    NOT NULL,                  -- 端点 id：节点 id 或簇 id（看 source_kind）
        target_node_id     TEXT    NOT NULL,                  -- 端点 id：节点 id 或簇 id（看 target_kind）
        source_kind        TEXT    NOT NULL DEFAULT 'node',   -- 'node' | 'cluster'
        target_kind        TEXT    NOT NULL DEFAULT 'node',   -- 'node' | 'cluster'
        relationship_label TEXT,
        relationship_type  TEXT,
        evidence_quote     TEXT,
        edge_source        TEXT    NOT NULL DEFAULT 'batch',
        created_at         INTEGER NOT NULL
      );
      INSERT INTO canvas_edges
        (id, book_id, source_node_id, target_node_id, relationship_label, relationship_type, evidence_quote, edge_source, created_at)
        SELECT id, book_id, source_node_id, target_node_id, relationship_label, relationship_type, evidence_quote, edge_source, created_at
        FROM canvas_edges_old;
      DROP TABLE canvas_edges_old;
      CREATE INDEX IF NOT EXISTS idx_canvas_edges_book ON canvas_edges(book_id);
    `,
  },
  {
    // v20: 学习项目管理数据地基（BEV-133 / A-2 BEV-170）。把画布从「单书」升级为「可锚书 / 可锚项目」。
    // 设计依据：A-0 设计稿 spikes/BEV-168-vXX-migration-design.md（R1–R5 + G1–G7）+ A-1 spike(BEV-169)。
    //
    // 三件结构性改造：
    //  1. projects + project_books（book 粒度 live 成员层）+ canvas_layout（范围化坐标）
    //     + project_node_overrides（项目内覆写）+ synthesis_sources（归纳来源）。
    //  2. canvas_clusters/nodes/edges 三表「锚点多态化」：book_id 放松可空 + 新增 project_id
    //     + CHECK(恰好一个锚点) + is_deleted 软删 + 摘掉 book_id→books ON DELETE CASCADE（R3 改 app 层软删降级）。
    //     SQLite 不支持放松 NOT NULL / 改 CHECK，故三表 RENAME→CREATE→INSERT(全列)→DROP 重建（沿用 v19 套路）。
    //  3. 全列搬运（G7）：INSERT...SELECT 列出全部存量列，含 position_x/y/position_locked/detail_json/
    //     node_source/title/cluster_source —— 严禁丢列清空画布坐标与锁定态。
    //
    // 原子性（G5，已据 tauri-plugin-sql 2.4.0 源码确认）：plugin-sql 的 execute 把整条多语句串放在
    //  单条池连接上执行、不自动包事务。故本迁移整体包显式事务：PRAGMA foreign_keys=OFF（事务外、同连接）
    //  → BEGIN → 重建+建表+索引+版本推进 → COMMIT → PRAGMA foreign_keys=ON。半路失败整体回滚到迁移前
    //  （重跑从干净状态开始）。schema_version 在 COMMIT 前一并 bump 进同一事务，消除「已提交但版本没推进」窗口；
    //  migrate() 随后那句外层 UPDATE 此时是 20→20 的幂等空操作，故 migrate() 主体零改动。
    //  foreign_keys=OFF 必要性：RENAME canvas_clusters 会改写 canvas_nodes.cluster_id 的 FK 指向，
    //  重建期间须关 FK 以免误触发。
    version: 20,
    sql: `
      PRAGMA foreign_keys = OFF;
      BEGIN;

      ALTER TABLE canvas_clusters RENAME TO canvas_clusters_old;
      ALTER TABLE canvas_nodes    RENAME TO canvas_nodes_old;
      ALTER TABLE canvas_edges    RENAME TO canvas_edges_old;

      -- 2.1 canvas_clusters（领地/综合区=实体簇：book 锚=领地，project 锚=综合区）
      CREATE TABLE canvas_clusters (
        id                TEXT    PRIMARY KEY,
        book_id           TEXT,
        project_id        TEXT,
        source_message_id TEXT,
        source_quote      TEXT,
        title             TEXT,
        cluster_source    TEXT    NOT NULL DEFAULT 'ai',
        position_x        REAL    NOT NULL DEFAULT 0,
        position_y        REAL    NOT NULL DEFAULT 0,
        position_locked   INTEGER NOT NULL DEFAULT 0,
        is_deleted        INTEGER NOT NULL DEFAULT 0,
        created_at        INTEGER NOT NULL,
        CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
      );
      INSERT INTO canvas_clusters
        (id, book_id, source_message_id, source_quote, title, cluster_source,
         position_x, position_y, position_locked, created_at)
        SELECT id, book_id, source_message_id, source_quote, title, cluster_source,
               position_x, position_y, position_locked, created_at
        FROM canvas_clusters_old;

      -- 2.2 canvas_nodes（保留 cluster_id→canvas_clusters CASCADE：簇内结构，与删书无关）
      CREATE TABLE canvas_nodes (
        id                   TEXT    PRIMARY KEY,
        book_id              TEXT,
        project_id           TEXT,
        cluster_id           TEXT    REFERENCES canvas_clusters(id) ON DELETE CASCADE,
        label                TEXT    NOT NULL,
        detail_json          TEXT,
        node_source          TEXT    NOT NULL DEFAULT 'ai',
        position_x           REAL    NOT NULL DEFAULT 0,
        position_y           REAL    NOT NULL DEFAULT 0,
        position_locked      INTEGER NOT NULL DEFAULT 0,
        is_deleted           INTEGER NOT NULL DEFAULT 0,
        derived_from_node_id TEXT,
        created_at           INTEGER NOT NULL,
        CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
      );
      INSERT INTO canvas_nodes
        (id, book_id, cluster_id, label, detail_json, node_source,
         position_x, position_y, position_locked, created_at)
        SELECT id, book_id, cluster_id, label, detail_json, node_source,
               position_x, position_y, position_locked, created_at
        FROM canvas_nodes_old;

      -- 2.3 canvas_edges（端点多态已在 v19；本次加锚点多态 + is_deleted + 去 books CASCADE）
      CREATE TABLE canvas_edges (
        id                 TEXT    PRIMARY KEY,
        book_id            TEXT,
        project_id         TEXT,
        source_node_id     TEXT    NOT NULL,
        target_node_id     TEXT    NOT NULL,
        source_kind        TEXT    NOT NULL DEFAULT 'node',
        target_kind        TEXT    NOT NULL DEFAULT 'node',
        relationship_label TEXT,
        relationship_type  TEXT,
        evidence_quote     TEXT,
        edge_source        TEXT    NOT NULL DEFAULT 'batch',
        is_deleted         INTEGER NOT NULL DEFAULT 0,
        created_at         INTEGER NOT NULL,
        CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
      );
      INSERT INTO canvas_edges
        (id, book_id, source_node_id, target_node_id, source_kind, target_kind,
         relationship_label, relationship_type, evidence_quote, edge_source, created_at)
        SELECT id, book_id, source_node_id, target_node_id, source_kind, target_kind,
               relationship_label, relationship_type, evidence_quote, edge_source, created_at
        FROM canvas_edges_old;

      DROP TABLE canvas_clusters_old;
      DROP TABLE canvas_nodes_old;
      DROP TABLE canvas_edges_old;

      -- 新增 5 张表（设计稿 §一）
      CREATE TABLE projects (
        id              TEXT    PRIMARY KEY,
        name            TEXT    NOT NULL,
        source_topic_id TEXT,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );

      CREATE TABLE project_books (
        project_id TEXT    NOT NULL,
        book_id    TEXT    NOT NULL,
        added_at   INTEGER NOT NULL,
        PRIMARY KEY (project_id, book_id)
      );

      CREATE TABLE canvas_layout (
        scope_kind  TEXT    NOT NULL,
        scope_id    TEXT    NOT NULL,
        target_kind TEXT    NOT NULL,
        target_id   TEXT    NOT NULL,
        x           REAL    NOT NULL,
        y           REAL    NOT NULL,
        locked      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (scope_kind, scope_id, target_kind, target_id)
      );

      CREATE TABLE project_node_overrides (
        project_id          TEXT    NOT NULL,
        original_node_id    TEXT    NOT NULL,
        kind                TEXT    NOT NULL,
        replacement_node_id TEXT,
        created_at          INTEGER NOT NULL,
        PRIMARY KEY (project_id, original_node_id)
      );

      CREATE TABLE synthesis_sources (
        synth_node_id TEXT NOT NULL,
        book_id       TEXT NOT NULL,
        PRIMARY KEY (synth_node_id, book_id)
      );

      -- 索引（设计稿 §三，已据 PK 去冗余）
      CREATE INDEX idx_canvas_nodes_book_live ON canvas_nodes(book_id, is_deleted);
      CREATE INDEX idx_canvas_nodes_project   ON canvas_nodes(project_id);
      CREATE INDEX idx_canvas_nodes_cluster   ON canvas_nodes(cluster_id);
      CREATE INDEX idx_canvas_clusters_book    ON canvas_clusters(book_id);
      CREATE INDEX idx_canvas_clusters_project ON canvas_clusters(project_id);
      CREATE INDEX idx_canvas_edges_book    ON canvas_edges(book_id);
      CREATE INDEX idx_canvas_edges_project ON canvas_edges(project_id);
      CREATE INDEX idx_project_books_book ON project_books(book_id);
      CREATE INDEX idx_synthesis_sources_book ON synthesis_sources(book_id);

      -- 版本推进进同一事务（COMMIT 前），消除「已提交但版本没 bump」窗口
      UPDATE schema_version SET version = 20;

      COMMIT;
      PRAGMA foreign_keys = ON;
    `,
  },
  {
    // v21: 学习项目「解散」闭环地基（BEV-176 / B-2）。两件事，皆追加式，不重建表：
    //  1. projects 加 is_deleted 软删列 —— 解散项目走软删（与 A 画布三表的 is_deleted 同机制），
    //     3 秒撤销 = 翻回 0；3 秒后不物理清理，保留软删足迹。所有项目列表/全景查询按 is_deleted=0 过滤。
    //  2. 部分唯一索引 idx_projects_topic_live：约束「一主题一项目」——仅对「活着的」研究项目生效
    //     （source_topic_id 非空 + is_deleted=0）。解散后项目 is_deleted=1 不占名额，同主题可再次升级。
    //  ALTER ADD COLUMN + CREATE INDEX 均为追加式 DDL，无需重建表 / 显式事务（migrate() 逐条 execute 即可）。
    version: 21,
    sql: `
      ALTER TABLE projects ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX idx_projects_topic_live
        ON projects(source_topic_id)
        WHERE source_topic_id IS NOT NULL AND is_deleted = 0;
    `,
  },
  {
    // v22: 主题来源标识 + 迁移冻结保护（BEV-159 / C · 议题 10/11）。全部 ALTER 追加，零迁移成本：
    //  1. topics.source / books.topic_source ('ai' | 'user')——'user' = 手动管理，AI 永不覆盖：
    //     source=user 的主题不解散/不改名；topic_source=user 的书不挪；AI 只动未归类书
    //     （topic_source='ai' 或 topic_id 为空）。
    //  2. 冻结保护：存量主题全部标 'user' 冻结、已归类的存量书全部钉住——升级后首次打开
    //     零意外、用户原有分组完整保留；AI 此后只对 topic_id 为空的书聚类长新主题。
    version: 22,
    sql: `
      ALTER TABLE topics ADD COLUMN source       TEXT NOT NULL DEFAULT 'ai';
      ALTER TABLE books  ADD COLUMN topic_source TEXT NOT NULL DEFAULT 'ai';
      UPDATE topics SET source = 'user';
      UPDATE books  SET topic_source = 'user' WHERE topic_id IS NOT NULL;
    `,
  },
  {
    // v23: 全景「策展纳入」集（BEV-160 / D · 决策2）。把项目全景从「成员书全量倒入」改为「用户策展」：
    //   成员书的节点/簇只有被显式「纳入」才进全景（project 锚的归纳/手建节点恒纳入，不入此表）。
    //   - 种子书（展开研究那本）建项目时整张纳入；后加的书只纳入用户框选的节点/簇。
    //   - 存量项目按旧「全量」语义回填：成员书当前所有 live 节点/簇全部纳入，升级后行为零变化。
    version: 23,
    sql: `
      CREATE TABLE IF NOT EXISTS project_node_inclusions (
        project_id  TEXT    NOT NULL,
        book_id     TEXT    NOT NULL,
        target_kind TEXT    NOT NULL,   -- 'node' | 'cluster'
        target_id   TEXT    NOT NULL,
        added_at    INTEGER NOT NULL,
        PRIMARY KEY (project_id, target_kind, target_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pni_project ON project_node_inclusions(project_id);

      INSERT OR IGNORE INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at)
        SELECT pb.project_id, n.book_id, 'node', n.id, CAST(strftime('%s','now') AS INTEGER) * 1000
        FROM project_books pb
        JOIN canvas_nodes n ON n.book_id = pb.book_id AND n.is_deleted = 0;

      INSERT OR IGNORE INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at)
        SELECT pb.project_id, c.book_id, 'cluster', c.id, CAST(strftime('%s','now') AS INTEGER) * 1000
        FROM project_books pb
        JOIN canvas_clusters c ON c.book_id = pb.book_id AND c.is_deleted = 0;
    `,
  },
  {
    // v24: 画布「内容节点」（BEV-190 / 阶段一）。主题画布上每本成员书一个可双击打开阅读的内容节点：
    //  - node_type：'concept'（现有概念/知识节点，默认）| 'content'（新增内容节点）
    //  - content_book_id：仅 node_type='content' 时有值，指向 books.id（节点锚 project_id，
    //    与「book_id XOR project_id」CHECK 不冲突——内容节点是项目层对象，书只是它指向的内容）
    //  追加式 ALTER，零迁移成本；现有插入语句均显式列名，新列走 DEFAULT，不受影响。
    version: 24,
    sql: `
      ALTER TABLE canvas_nodes ADD COLUMN node_type TEXT NOT NULL DEFAULT 'concept';
      ALTER TABLE canvas_nodes ADD COLUMN content_book_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_canvas_nodes_content_book ON canvas_nodes(content_book_id);
    `,
  },
  {
    // v25: 脑图功能整体下线（BEV-193）。画布是唯一的知识可视化载体，
    // 脑图节点数据按产品决策不迁移、一并废弃：删除 V2 节点表与节点-句子关联表。
    // 保留：sentences / chapter_chunks / paragraph_chunks / chunk_embeddings（RAG 语义检索依赖）、
    //       mm_book_status（分块/向量化处理状态）、chapter_read_status（阅读统计）。
    version: 25,
    sql: `
      DROP INDEX IF EXISTS idx_node_sentences_node;
      DROP TABLE IF EXISTS node_sentences;
      DROP INDEX IF EXISTS idx_mm_nodes_book_deleted;
      DROP INDEX IF EXISTS idx_mm_nodes_chapter;
      DROP TABLE IF EXISTS mm_nodes;
    `,
  },
  {
    // v26: 节点去重·数据层地基（BEV-200 / 去重① BEV-202）。全部追加式 DDL
    //（ALTER ADD COLUMN = O(1) 元数据操作，不重建表、不删任何数据），对现有画布零破坏。
    // 限定数据层：簇表 / 画布渲染 / 删除整簇 / 重新提炼覆盖 本迁移一律不动（簇盒子的退场留给 BEV-198）。
    //  1. canvas_nodes.birth_batch_id —— 节点「出生批次」：哪次提炼出生 = 所属簇 id。
    //     迁移时直接回填 = cluster_id（一次提炼 = 一个簇 = 一个批次，语义天然对齐）。
    //     让「出生批次」身份从簇容器独立出来，删除/覆盖据此切分；将来 BEV-198 移除簇容器后此身份仍在。
    //     非提炼节点（如 content 内容节点 cluster_id 为空）→ 批次留空，正确。
    //  2. canvas_nodes.merge_group_id —— 软合并组：同组节点渲染为一张卡，NULL = 独立未合并。
    //     底层节点不销毁（软合并），解散组 = 清空本字段 → 随时可拆。
    //  3. canvas_nodes.merge_is_primary —— 合并组「代表（主）」标记：组内恰一张为 1，可改主 = 翻转标记。
    //     ×N 不单独存，读时 = 组内 live 成员数（删一个自动减一）。
    version: 26,
    sql: `
      ALTER TABLE canvas_nodes ADD COLUMN birth_batch_id   TEXT;
      ALTER TABLE canvas_nodes ADD COLUMN merge_group_id   TEXT;
      ALTER TABLE canvas_nodes ADD COLUMN merge_is_primary INTEGER NOT NULL DEFAULT 0;
      UPDATE canvas_nodes SET birth_batch_id = cluster_id;
      CREATE INDEX IF NOT EXISTS idx_canvas_nodes_merge_group ON canvas_nodes(merge_group_id);
      CREATE INDEX IF NOT EXISTS idx_canvas_nodes_birth_batch ON canvas_nodes(birth_batch_id);
    `,
  },
  {
    // v27: 节点去重·建议产出口（BEV-200 / 去重② BEV-203-A）。去重引擎判定结果落此表，
    // 作为 BEV-203（写）→ BEV-204（读+渲染确认面/角标/可撤销提示）的数据契约。追加式建表，零迁移成本。
    //  - action：'auto_merged'（静默已合，记录供撤销）| 'confirm_merge'（待确认合并，别名）| 'mark'（待标记侧面）
    //  - status：'pending'（待用户处理）| 'applied'（已应用，含静默）| 'dismissed'（用户否决）
    //  - dup_blocks：JSON 数组，副卡中与主重复的积木下标，供 204 积木融合「重复收起」
    //  - 锚点多态（与画布三表同纪律）：恰好一个 book_id / project_id；203-A 只产 book 锚。
    version: 27,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_merge_suggestions (
        id               TEXT    PRIMARY KEY,
        book_id          TEXT,
        project_id       TEXT,
        existing_node_id TEXT    NOT NULL,
        new_node_id      TEXT    NOT NULL,
        verdict          TEXT    NOT NULL,
        action           TEXT    NOT NULL,
        status           TEXT    NOT NULL DEFAULT 'pending',
        merge_group_id   TEXT,
        dup_blocks       TEXT,
        created_at       INTEGER NOT NULL,
        CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_merge_sugg_book ON canvas_merge_suggestions(book_id, status);
    `,
  },
  {
    // v28: 主题去重·来源固化（BEV-207 / 子任务① BEV-219）。簇记住「这次提炼来自哪本书」。
    // 与锚点（book_id/project_id 多态）正交：project 锚簇 book_id 为空，但 source_book_id 仍指向
    // 产出它的那本书 —— 跨书合并卡的副卡才能显示「来自《书名》」(BEV-221) + 去重溯源。
    // 存量回填：source_message_id → ai_conversations.book_id；源对话已随书删除则追不到、留空（容忍）。
    version: 28,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN source_book_id TEXT;
      UPDATE canvas_clusters
         SET source_book_id = (
           SELECT book_id FROM ai_conversations WHERE ai_conversations.id = canvas_clusters.source_message_id
         )
       WHERE source_book_id IS NULL AND source_message_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_canvas_clusters_source_book ON canvas_clusters(source_book_id);
    `,
  },
  {
    // v29: 视频/音频转写·数据底座（BEV-209 / 子1 BEV-214）。让「转写」成为一等内容类型。追加式 DDL，零破坏。
    //  迁移号 28 已被并行分支 BEV-207（canvas_clusters.source_book_id）占用，本迁移顺延取 29（升序：先 28 后 29，两者均落地 main）。
    //  - books.media_path —— 原媒体文件绝对路径（仅引用，不复制进 App；移走文件不影响库内文本读取）。
    //  - transcript_segments —— 逐句转写表，是「点段跳播」的最小单位（idx 句序 + start/end 毫秒时间戳）。
    //    clean_text（DeepSeek 清洗后文本）/ paragraph（时间块序号）留空，由 BEV-215/217 回填。
    //    FK CASCADE 与 sentences/*_chunks 同纪律：删书时本表随 `delete_book_with_degrade` 的 DELETE books 级联清空。
    version: 29,
    sql: `
      ALTER TABLE books ADD COLUMN media_path TEXT;

      CREATE TABLE IF NOT EXISTS transcript_segments (
        book_id    TEXT    NOT NULL,
        idx        INTEGER NOT NULL,
        start_ms   INTEGER NOT NULL,
        end_ms     INTEGER NOT NULL,
        text       TEXT    NOT NULL,
        clean_text TEXT,
        paragraph  INTEGER,
        PRIMARY KEY (book_id, idx),
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_transcript_segments_book ON transcript_segments(book_id);
    `,
  },
  {
    // v30: 书/主题节点分离·数据地基（BEV-228 / 子任务① BEV-229）。让「概念节点属于书」坐实。
    //  现状：项目镜头下 AI 提炼的概念簇/节点锚 project、只用 cluster.source_book_id 记来源 → 节点归主题、不归书，
    //  移动书留孤儿、单书视图只能靠打光。本迁移把「单一来源」的提炼簇/节点/簇内边从 project 锚改回 book 锚，
    //  并新增书粒度「并入」表；坐标从 project 范围搬到 book 范围。配套写路径改为提炼恒锚来源书（见 ChatPanel/landing.ts landGraph）。
    //  判定与边界（已在真机库 dry-run 核对，15 簇 / 47 节点 / 32 边迁移，5 框选节点 + 7 书卡 + 0 归纳保持 project）：
    //   - 待迁移簇 = project 锚 + source_book_id 指向「仍存在的书」；source_book_id 为空（用户框选自建簇）/ 源书已删 → 不迁。
    //   - 待迁移节点 = node_type='concept' 且属于待迁移簇；content 书卡 / synthesis 归纳节点 / 框选簇成员 → 保持 project。
    //   - 待迁移边 = 两端节点都迁到「同一本书」；跨书关系边 → 保持 project。
    //  向后兼容（PM 定「自动并入老成员书」）：回填 project_included_books = 当前 project_books，使存量主题在 BEV-230
    //   新读取语义下「节点照旧都在」、画布第一眼不变空。新加入的书 / 新主题才走「默认干净」。
    //  锚点改写用「同一 UPDATE 同时改 book_id/project_id」满足 book XOR project CHECK；不重建表。
    version: 30,
    sql: `
      BEGIN;

      CREATE TABLE IF NOT EXISTS project_included_books (
        project_id TEXT    NOT NULL,
        book_id    TEXT    NOT NULL,
        added_at   INTEGER NOT NULL,
        PRIMARY KEY (project_id, book_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pib_project ON project_included_books(project_id);

      -- 捕获迁移集到临时表（记下原 project_id 供坐标搬迁）
      CREATE TEMP TABLE _mig_cluster AS
        SELECT c.id AS cluster_id, c.project_id AS old_project_id, c.source_book_id AS book_id
        FROM canvas_clusters c
        WHERE c.is_deleted = 0 AND c.project_id IS NOT NULL AND c.source_book_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM books b WHERE b.id = c.source_book_id);

      CREATE TEMP TABLE _mig_node AS
        SELECT n.id AS node_id, mc.book_id AS book_id, mc.old_project_id AS old_project_id
        FROM canvas_nodes n JOIN _mig_cluster mc ON mc.cluster_id = n.cluster_id
        WHERE n.is_deleted = 0 AND n.project_id IS NOT NULL AND n.node_type = 'concept';

      CREATE TEMP TABLE _mig_edge AS
        SELECT e.id AS edge_id, sn.book_id AS book_id
        FROM canvas_edges e
        JOIN _mig_node sn ON sn.node_id = e.source_node_id
        JOIN _mig_node tn ON tn.node_id = e.target_node_id AND tn.book_id = sn.book_id
        WHERE e.is_deleted = 0 AND e.project_id IS NOT NULL;

      -- 坐标复制：project 范围 → book 范围（簇 + 节点）。**保留** project 范围行不删——
      -- 一节点两套坐标（书画布 / 主题画布各一套）。回填的老成员书在主题画布(BEV-230)仍按 project
      -- 坐标渲染、第一眼不变；book 画布(loadBookScope)用 book 坐标。初始两套相同，之后各自拖动分化。
      INSERT OR REPLACE INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y, locked)
        SELECT 'book', mc.book_id, 'cluster', l.target_id, l.x, l.y, l.locked
        FROM canvas_layout l JOIN _mig_cluster mc
          ON l.scope_kind = 'project' AND l.scope_id = mc.old_project_id
         AND l.target_kind = 'cluster' AND l.target_id = mc.cluster_id;
      INSERT OR REPLACE INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y, locked)
        SELECT 'book', mn.book_id, 'node', l.target_id, l.x, l.y, l.locked
        FROM canvas_layout l JOIN _mig_node mn
          ON l.scope_kind = 'project' AND l.scope_id = mn.old_project_id
         AND l.target_kind = 'node' AND l.target_id = mn.node_id;

      -- 改锚点：project → book（同一 UPDATE 改两列，满足 CHECK）
      UPDATE canvas_clusters
         SET book_id = (SELECT book_id FROM _mig_cluster WHERE cluster_id = canvas_clusters.id),
             project_id = NULL
       WHERE id IN (SELECT cluster_id FROM _mig_cluster);
      UPDATE canvas_nodes
         SET book_id = (SELECT book_id FROM _mig_node WHERE node_id = canvas_nodes.id),
             project_id = NULL
       WHERE id IN (SELECT node_id FROM _mig_node);
      UPDATE canvas_edges
         SET book_id = (SELECT book_id FROM _mig_edge WHERE edge_id = canvas_edges.id),
             project_id = NULL
       WHERE id IN (SELECT edge_id FROM _mig_edge);

      -- 向后兼容：回填 included_books = 当前成员书（存量主题节点照旧可见）
      INSERT OR IGNORE INTO project_included_books (project_id, book_id, added_at)
        SELECT project_id, book_id, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM project_books;

      DROP TABLE _mig_cluster;
      DROP TABLE _mig_node;
      DROP TABLE _mig_edge;

      COMMIT;
    `,
  },
  {
    // v31: 连线锚定「拉出边 / 落下边」（BEV-213）。给 canvas_edges 记两端贴在节点的哪条边
    //  （'top'|'right'|'bottom'|'left'），让 A→B 与 B→A 表现不同、随节点移动稳定保留。
    //  存量老边两列 NULL → 渲染回退 React Flow 默认（自动接最近把手），不破坏现有连线。
    version: 31,
    sql: `
      ALTER TABLE canvas_edges ADD COLUMN source_handle TEXT;
      ALTER TABLE canvas_edges ADD COLUMN target_handle TEXT;
    `,
  },
  {
    // v32: 节点来源出处（BEV-244 · 深读召回 provenance）。新增 canvas_node_sources：
    //  记录画布节点 → 来源句的引文 + EPUB CFI（转写来源 CFI 留空、跳转走时间码）。
    //  纯追加表、零迁移、零数据复制；供「看原文·引文卡 + 进原书这一处」与 D（BEV-248）消费。
    //  遵循画布层惯例不加 FK（软删 + 代码维护完整性；删书清理走既有降级流程）。
    version: 32,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_node_sources (
        node_id    TEXT    NOT NULL,
        book_id    TEXT    NOT NULL,
        quote      TEXT    NOT NULL DEFAULT '',
        cfi        TEXT,
        seq        INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (node_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_cns_node ON canvas_node_sources(node_id, seq);
      CREATE INDEX IF NOT EXISTS idx_cns_book ON canvas_node_sources(book_id);
    `,
  },
  {
    // v33: 说话人分离（BEV-250 · 播客访谈转写）。给 transcript_segments 加 speaker_id。
    //  播客走 paraformer-v2 录音文件识别异步 API（diarization_enabled=true），逐句带说话人标签；
    //  阅读视图据此按说话人分段。存量本地文件转写（BEV-209 realtime 链路无 diarization）该列为 NULL，
    //  groupIntoBlocks 退回原「按 paragraph 分块」逻辑，不受影响。
    version: 33,
    sql: `
      ALTER TABLE transcript_segments ADD COLUMN speaker_id INTEGER;
    `,
  },
  {
    // v34: 多级簇层级地基（BEV-259 / BEV-260）。canvas_clusters 自引用父簇，支撑「主题 → 多级簇」树。
    //  parent_cluster_id NULL = 一级簇；存量簇默认 NULL（拍平为一级），即 BEV-260 的迁移口径。
    //  采用 plain TEXT（不加 FK）：与「pool 连接下 FK 未必生效」一致；父簇删除时子簇重挂由应用层兜底，
    //  canvasTree 对悬空 parent 容错（指向已删簇按一级处理）。追加式 DDL，零破坏。
    version: 34,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN parent_cluster_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_canvas_clusters_parent ON canvas_clusters(parent_cluster_id);
    `,
  },
  {
    // v35: 清理脑图（BEV-193）下线后的死表（BEV-265）。8 张表零生产引用：
    //  kg_*（跨书主题图谱：kg_nodes/kg_relations/*_sources/kg_node_embeddings）
    //  + book_kg_*（单书知识图谱：nodes/edges/meta）。索引随表自动删。
    //  Rust dissolve_project 里对 kg_nodes/kg_relations 的 DELETE 同步移除（见 lib.rs）。
    //  FK 敏感（表间互相引用）：沿用 v20 套路——foreign_keys=OFF（事务外、同连接）+ 显式事务，
    //  DROP 按子→父序双保险。schema_version 在 COMMIT 前 bump，migrate() 外层 UPDATE 幂等空操作。
    version: 35,
    sql: `
      PRAGMA foreign_keys = OFF;
      BEGIN;

      DROP TABLE IF EXISTS kg_node_embeddings;
      DROP TABLE IF EXISTS kg_node_sources;
      DROP TABLE IF EXISTS kg_relation_sources;
      DROP TABLE IF EXISTS kg_relations;
      DROP TABLE IF EXISTS kg_nodes;
      DROP TABLE IF EXISTS book_kg_edges;
      DROP TABLE IF EXISTS book_kg_nodes;
      DROP TABLE IF EXISTS book_kg_meta;

      UPDATE schema_version SET version = 35;

      COMMIT;
      PRAGMA foreign_keys = ON;
    `,
  },
  {
    // v36: 群岛模型地基（BEV-271 / BEV-272 · P1）。岛 = 主题簇之上的分组层（单层、不嵌套）。
    //  新建 canvas_islands：双锚 book_id/project_id（与 canvas_clusters 同口径，CHECK 恰一个非空），
    //  复用 position_x/y/position_locked（拖岛 / pin 落库由 P4 用）。
    //  canvas_clusters 追加 island_id TEXT（可空：未分组簇为 NULL；自动分配、可拖改）+ 索引。
    //  plain TEXT 不加 FK（沿用 v34 口径：pool 连接下 FK 未必生效；岛删除后簇悬空 island_id 由应用层兜底）。
    //  追加式 DDL（CREATE TABLE/INDEX + ALTER ADD COLUMN），零破坏，无需重建表 / 显式事务。
    version: 36,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_islands (
        id              TEXT    PRIMARY KEY,
        book_id         TEXT,
        project_id      TEXT,
        title           TEXT    NOT NULL DEFAULT '',
        position_x      REAL    NOT NULL DEFAULT 0,
        position_y      REAL    NOT NULL DEFAULT 0,
        position_locked INTEGER NOT NULL DEFAULT 0,
        created_at      INTEGER NOT NULL,
        CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_islands_book    ON canvas_islands(book_id);
      CREATE INDEX IF NOT EXISTS idx_canvas_islands_project ON canvas_islands(project_id);

      ALTER TABLE canvas_clusters ADD COLUMN island_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_canvas_clusters_island ON canvas_clusters(island_id);
    `,
  },
  {
    // v37: 群岛落岛重构地基（BEV-277 / T1 · BEV-278）。给 canvas_islands 追加 title_locked：
    //  0 = 自动名（单簇兜底名 / 并列加入时可被自动升级为上位主题）；1 = 用户手改名，自动逻辑永不覆盖。
    //  纯 ALTER ADD COLUMN（沿用 v34 口径）：零重建/回填，存量岛默认 0（都还是自动名）。
    version: 37,
    sql: `
      ALTER TABLE canvas_islands ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // BEV-285 阶段0：结论卡数据字段。纯追加式 ALTER —— 旧行新列为 null，不改变任何现有行为。
    //  canvas_clusters：headline（一句话结论）、archetype（版式；null = 旧图簇，渲染层据此分流）
    //  canvas_nodes：slot（要点在版式中的槽位）、order_index（卡内阅读顺序）
    version: 38,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN headline TEXT;
      ALTER TABLE canvas_clusters ADD COLUMN archetype TEXT;
      ALTER TABLE canvas_nodes ADD COLUMN slot TEXT;
      ALTER TABLE canvas_nodes ADD COLUMN order_index INTEGER;
    `,
  },
  {
    // 岛模式结论卡折叠态：card_expanded（0=折叠，仅显示结论；1=展开，铺开全部要点）。
    // 纯追加式 ALTER，默认 0 → 新簇及所有旧簇落地即折叠，由用户原地展开。
    version: 39,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN card_expanded INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // BEV-294：结论卡 Node 树契约。loop_note = 整卡 chain 版式的回环说明（循环因果），
    // 仅 archetype='chain' 的卡可能非空。纯追加式 ALTER，旧行为 null 不受影响。
    // 注意：跳过 40 直接用 41——BEV-293 曾把 schema_version 推到 40 后回滚表结构而未回退版本号，
    // 开发库里 version=40 已被占用，复用会被迁移器跳过（发生过一次线下事故，2026-07-01）。
    version: 41,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN loop_note TEXT;
    `,
  },
  {
    // BEV-295：落位两阶段「召回 → 精判」+ same_as 整合重写 的数据层前置。
    //  cluster_embeddings：簇向量表（仿 chunk_embeddings/kg_node_embeddings 口径，小端 float32 BLOB），
    //    cluster_id 1:1 canvas_clusters，簇删除级联清理；无锚定过滤列——检索按调用方给定的簇 id 池过滤。
    //  canvas_clusters.user_edited：headline/title 被用户编辑过（节点级已有 node_source/origin，这里补簇级）；
    //    same_as 整合重写据此保护用户改动。
    //  canvas_clusters.sort_key：岛内显式排序（parallel 插目标簇下方用）；null = 回退 created_at 旧序。
    version: 42,
    sql: `
      CREATE TABLE IF NOT EXISTS cluster_embeddings (
        cluster_id TEXT PRIMARY KEY,
        embedding  BLOB    NOT NULL,
        dim        INTEGER NOT NULL,
        model      TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (cluster_id) REFERENCES canvas_clusters(id) ON DELETE CASCADE
      );

      ALTER TABLE canvas_clusters ADD COLUMN user_edited INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE canvas_clusters ADD COLUMN sort_key REAL;
    `,
  },
  {
    // BEV-295：same_as 整合重写的「总结边界」保护。候选簇被并入目标簇后随即删壳，
    // 其 source_message_id 会从 canvas_clusters 消失 → since_last 边界回退、同段讨论被重复总结。
    // 本表把被合并候选的来源消息转记到目标簇名下；loadSummarizedMessageIds 联合两处查询。
    version: 43,
    sql: `
      CREATE TABLE IF NOT EXISTS cluster_merged_sources (
        cluster_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (cluster_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_cluster_merged_sources_msg ON cluster_merged_sources(message_id);
    `,
  },
  {
    // v44: 历史孤儿清理——存量数据可能含：
    //  1. canvas_node_sources 关联已删除书籍的行（book_id 外键无约束，软删维护）
    //  2. cluster_merged_sources 关联已删除簇的行（无 FK，需手工清理）
    //  一次性修复，后续靠迁移 runner 的事务化 + 应用层级联清理防新孤儿。
    version: 44,
    sql: `
      DELETE FROM canvas_node_sources WHERE book_id IS NOT NULL AND book_id NOT IN (SELECT id FROM books);
      DELETE FROM cluster_merged_sources WHERE cluster_id NOT IN (SELECT id FROM canvas_clusters);
    `,
  },
  {
    // v45: title 污染修复（BEV-300 problem 4、BEV-303）
    //  X/推文导入时正文被塞进 title（存量 2 本 title 长 1 万字）。
    //  修解析后，清存量：title 含换行或超长的书，title 取首行 trim。幂等。
    version: 45,
    sql: `
      UPDATE books
         SET title = TRIM(CASE WHEN instr(title, char(10)) > 0
                               THEN substr(title, 1, instr(title, char(10)) - 1)
                               ELSE title END)
       WHERE instr(title, char(10)) > 0 OR length(title) > 120;
    `,
  },
  {
    // v46: 树折叠态（BEV-305）：canvas_clusters 加 collapsed 列，支撑岛内簇树形干支脉络的展开/折叠。
    //  collapsed=1 时子树隐藏；持久化到库。
    //  回填策略：对每个岛统计簇总数（含全部后代），总数 >4 的岛把「有子簇的顶层簇」置 collapsed=1。
    version: 46,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 0;

      -- 按「岛」（island_id，仅顶层簇持有；后代归属其顶层祖先的岛）统计簇总数（含后代）；
      -- 岛内总数 >4 → 该岛「有子簇的顶层簇」置 collapsed=1（拍板：>4 簇的岛默认收纳到一级）。
      -- 注意不能按 book_id/project_id 分组——那是整个画布镜头，一个画布可有多个岛。
      WITH RECURSIVE cluster_descendants AS (
        SELECT id, island_id FROM canvas_clusters
        WHERE parent_cluster_id IS NULL AND is_deleted = 0 AND island_id IS NOT NULL
        UNION ALL
        SELECT c.id, cd.island_id
        FROM canvas_clusters c
        INNER JOIN cluster_descendants cd ON c.parent_cluster_id = cd.id
        WHERE c.is_deleted = 0
      ),
      big_islands AS (
        SELECT island_id FROM cluster_descendants GROUP BY island_id HAVING COUNT(*) > 4
      )
      UPDATE canvas_clusters
      SET collapsed = 1
      WHERE parent_cluster_id IS NULL
        AND is_deleted = 0
        AND island_id IN (SELECT island_id FROM big_islands)
        AND EXISTS(
          SELECT 1 FROM canvas_clusters c2
          WHERE c2.parent_cluster_id = canvas_clusters.id AND c2.is_deleted = 0
        );
    `,
  },
  {
    // v47: 证据账本 session 级持久化（BEV-324 S6-①）：evidence/conflicts/nextEvidenceId 跨提问累积。
    // session 边界 = 单书会话（以 book_id 为 key），clearConversation 清空即会话终结。
    // App 重启后账本从 DB 恢复，旧 E 编号可继续引用与复用。
    // questions 保持 per-query 重建，不入库。
    version: 47,
    sql: `
      CREATE TABLE chat_evidence (
        conversation_book_id TEXT NOT NULL,
        e_id INTEGER NOT NULL,
        chunk_id TEXT NOT NULL,
        source_index INTEGER NOT NULL,
        quote TEXT NOT NULL,
        supports TEXT NOT NULL,
        evidence_book_id TEXT,
        book_title TEXT,
        chapter_title TEXT,
        cfi_start TEXT NOT NULL DEFAULT '',
        cfi_end TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (conversation_book_id, e_id)
      );

      CREATE TABLE chat_evidence_conflicts (
        conversation_book_id TEXT NOT NULL,
        a INTEGER NOT NULL,
        b INTEGER NOT NULL,
        note TEXT,
        PRIMARY KEY (conversation_book_id, a, b)
      );

      CREATE INDEX idx_chat_evidence_conv ON chat_evidence(conversation_book_id, e_id);
    `,
  },
  {
    // v48: 画布公民统一（BEV-333）：游离节点退役——存量「无簇概念节点」原位包一层
    //  单卡簇（archetype='card'）+ 隐形单簇岛（位置=节点原坐标，未锁定、整理可收编）。
    //  从此画布只有一种结构公民：岛 > 簇 > 卡；「节点」只是单卡簇的观感（隐形底板）。
    //  排除：content 内容节点（设计上不属簇、画布不渲染）；已软删节点。
    //  project 镜头下游离节点的真实坐标在 canvas_layout（难点2），岛坐标优先取该表。
    //  id 用 randomblob hex（无连字符），与 uuid 同为唯一 TEXT 主键，不影响任何引用。
    version: 48,
    sql: `
      CREATE TEMP TABLE _free_wrap AS
      SELECT n.id AS node_id, n.book_id, n.project_id, n.label, n.created_at,
             COALESCE((SELECT l.x FROM canvas_layout l WHERE l.target_kind = 'node' AND l.target_id = n.id LIMIT 1), n.position_x) AS pos_x,
             COALESCE((SELECT l.y FROM canvas_layout l WHERE l.target_kind = 'node' AND l.target_id = n.id LIMIT 1), n.position_y) AS pos_y,
             lower(hex(randomblob(16))) AS cid,
             lower(hex(randomblob(16))) AS iid
        FROM canvas_nodes n
       WHERE n.cluster_id IS NULL AND n.is_deleted = 0 AND n.node_type != 'content';

      INSERT INTO canvas_islands (id, book_id, project_id, title, position_x, position_y, position_locked, created_at, title_locked)
      SELECT iid, book_id, project_id, COALESCE(NULLIF(TRIM(label), ''), '未命名'), pos_x, pos_y, 0, created_at, 0
        FROM _free_wrap;

      INSERT INTO canvas_clusters (id, book_id, project_id, source_book_id, source_message_id, source_quote,
                                   title, headline, archetype, cluster_source, parent_cluster_id, island_id,
                                   position_x, position_y, position_locked, created_at)
      SELECT cid, book_id, project_id, NULL, NULL, NULL,
             NULLIF(TRIM(label), ''), NULL, 'card', 'user', NULL, iid,
             0, 0, 0, created_at
        FROM _free_wrap;

      UPDATE canvas_nodes
         SET cluster_id = (SELECT cid FROM _free_wrap w WHERE w.node_id = canvas_nodes.id),
             order_index = 0, position_x = 0, position_y = 0, position_locked = 0
       WHERE id IN (SELECT node_id FROM _free_wrap);

      DROP TABLE _free_wrap;
    `,
  },
  {
    // v49: 岛归属铁律治愈（BEV-333）：island_id 只有顶层簇（parent_cluster_id IS NULL）持有。
    //  拖拽落子旧实现在「成为子级/同岛插入」时不清 island_id，造成「既是子簇又是某岛顶层」的
    //  双重身份行 → 渲染层画出幽灵跨岛树枝边。计划生成已修（canvasDragApplyPlan 三分支），
    //  本迁移一次性洗净存量；随之出现的 0 簇空壳岛由 loadScope 的 deleteEmptyIslands 自愈。
    version: 49,
    sql: `
      UPDATE canvas_clusters
         SET island_id = NULL
       WHERE parent_cluster_id IS NOT NULL AND island_id IS NOT NULL;
    `,
  },
  {
    // v50: Agent V2 上下文与持久化基础（BEV-362）。10 张 agent_ 前缀新表，构成上下文层持久化。
    //  与 V1（ai_conversations 以 bookId 为界 + chat_evidence）完全隔离并存：本迁移不迁移、
    //  不双写、不读取 V1 数据；V1 退役由 BEV-366 决定。设计原则见 Linear BEV-362：
    //   - 会话用独立 conversationId（agent_conversations），不再用 bookId 当会话边界；
    //   - 每次研究用独立 researchSessionId（agent_research_sessions），Q ID 不跨研究复用；
    //   - 原始数据（messages/evidence）与派生数据（rolling_summaries）分表；
    //   - 指代索引内嵌 rolling_summaries.state(JSON)，本阶段不单独建表。
    //  全部纯 CREATE TABLE（无 ALTER 重建），migrate() 自动包单条事务，无需手写 BEGIN。
    //  删会话级联：agent_messages / agent_rolling_summaries / agent_research_sessions 等
    //  经 FK ON DELETE CASCADE 随 agent_conversations 清空；画布提炼产物（canvas_*）不在此表、不受影响。
    version: 50,
    sql: `
      -- 会话边界（独立 conversationId；scope 锚 book/topic/project 可空，仅记录来源，非会话主键）
      CREATE TABLE IF NOT EXISTS agent_conversations (
        id         TEXT    PRIMARY KEY,
        scope_kind TEXT,                      -- 'book' | 'topic' | 'project' | NULL
        scope_id   TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- 原始会话消息（键 conversation_id，非 bookId）
      CREATE TABLE IF NOT EXISTS agent_messages (
        id              TEXT    PRIMARY KEY,
        conversation_id TEXT    NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        role            TEXT    NOT NULL CHECK(role IN ('user','assistant')),
        content         TEXT    NOT NULL,
        created_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_messages_conv
        ON agent_messages(conversation_id, created_at);

      -- 滚动摘要与指代索引（模型派生；state 含 referents，一行原子更新）
      CREATE TABLE IF NOT EXISTS agent_rolling_summaries (
        conversation_id           TEXT    PRIMARY KEY REFERENCES agent_conversations(id) ON DELETE CASCADE,
        version                   INTEGER NOT NULL DEFAULT 0,
        summary_schema_version    INTEGER NOT NULL,
        summarizer_version        TEXT    NOT NULL,
        status                    TEXT    NOT NULL DEFAULT 'current'
                                          CHECK(status IN ('current','stale','rebuilding','failed')),
        covered_through_message_id TEXT   NOT NULL DEFAULT '',
        source_hash               TEXT    NOT NULL DEFAULT '',
        state                     TEXT    NOT NULL DEFAULT '{}',   -- JSON RollingSummaryState
        updated_at                INTEGER NOT NULL
      );

      -- 当前任务（FrozenTask：request/contract 存 JSON）
      CREATE TABLE IF NOT EXISTS agent_tasks (
        task_id         TEXT    PRIMARY KEY,
        run_id          TEXT    NOT NULL,
        conversation_id TEXT    NOT NULL,
        request         TEXT    NOT NULL,     -- JSON AgentRequest
        contract        TEXT    NOT NULL,     -- JSON TaskContract
        created_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tasks_conv ON agent_tasks(conversation_id);

      -- 幂等 operation log（recovery.ts 靠此重放；result 存 JSON）
      CREATE TABLE IF NOT EXISTS agent_operations (
        operation_id    TEXT    PRIMARY KEY,
        idempotency_key TEXT    NOT NULL,
        task_id         TEXT    NOT NULL,
        run_id          TEXT    NOT NULL,
        phase           TEXT    NOT NULL,
        status          TEXT    NOT NULL CHECK(status IN ('running','completed')),
        attempt         INTEGER NOT NULL DEFAULT 0,
        result          TEXT,                 -- JSON，completed 时有值
        updated_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_operations_task ON agent_operations(task_id);

      -- 挂起决策（clarify / restricted）
      CREATE TABLE IF NOT EXISTS agent_pending_decisions (
        id          TEXT    PRIMARY KEY,
        task_id     TEXT    NOT NULL,
        payload     TEXT    NOT NULL,          -- JSON PendingDecision
        resolved_at INTEGER,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_pending_task ON agent_pending_decisions(task_id, created_at);

      -- 研究会话（独立 researchSessionId）
      CREATE TABLE IF NOT EXISTS agent_research_sessions (
        research_session_id TEXT    PRIMARY KEY,
        task_id             TEXT    NOT NULL,
        conversation_id     TEXT    NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        status              TEXT    NOT NULL DEFAULT 'active'
                                    CHECK(status IN ('active','complete','blocked','cancelled')),
        created_at          INTEGER NOT NULL,
        updated_at          INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_research_sessions_task
        ON agent_research_sessions(task_id);

      -- 研究状态与工具结果（per-question；attempt_history / normalized_result 存 JSON）
      CREATE TABLE IF NOT EXISTS agent_research_state (
        research_session_id TEXT    NOT NULL REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        question_id         TEXT    NOT NULL,
        status              TEXT    NOT NULL DEFAULT 'pending'
                                    CHECK(status IN ('pending','in_progress','resolved','blocked')),
        attempt_history     TEXT    NOT NULL DEFAULT '[]',
        normalized_result   TEXT,
        evidence_ids        TEXT    NOT NULL DEFAULT '[]',
        updated_at          INTEGER NOT NULL,
        PRIMARY KEY (research_session_id, question_id)
      );

      -- Evidence Ledger（研究已接受并登记的证据；book/web 两型，payload 存 JSON）
      CREATE TABLE IF NOT EXISTS agent_evidence (
        id                  TEXT    PRIMARY KEY,
        research_session_id TEXT    REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        conversation_id     TEXT    REFERENCES agent_conversations(id) ON DELETE CASCADE,
        question_id         TEXT    NOT NULL,
        source_type         TEXT    NOT NULL CHECK(source_type IN ('book','web')),
        relation            TEXT    NOT NULL CHECK(relation IN ('supports','contradicts')),
        payload             TEXT    NOT NULL,   -- JSON Evidence
        created_at          INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_evidence_session ON agent_evidence(research_session_id);
      CREATE INDEX IF NOT EXISTS idx_agent_evidence_question ON agent_evidence(question_id);

      -- 冻结终态
      CREATE TABLE IF NOT EXISTS agent_terminal_states (
        task_id      TEXT    PRIMARY KEY,
        payload      TEXT    NOT NULL,          -- JSON AgentTerminalState
        completed_at INTEGER NOT NULL
      );
    `,
  },
  {
    // v51: v50 版本号冲突补救（BEV-366）。历史上存在两个 v50：BEV-344 的 chat_evidence_v2
    // 重建（dc4d517）先把共享开发库推到 50，BEV-362 的 agent_ 十表（dd6746b）同样编号 50，
    // 在跑过旧 v50 的库上被跳过——version=50 却一张 agent_ 表都没有。
    // v50 的 DDL 全部 IF NOT EXISTS，原样重放即幂等：跑过新 v50 的库无操作，
    // 跑过旧 v50 的库补齐 agent_ 表。禁止再复用已发布的版本号。
    version: 51,
    get sql() {
      const v50 = MIGRATIONS.find(m => m.version === 50);
      if (!v50) throw new Error('v51 需要重放 v50 的 DDL，但 MIGRATIONS 里找不到 v50');
      return v50.sql;
    },
  },
];

export function getDb(): Promise<Database> {
  if (!initPromise) {
    initPromise = Database.load('sqlite:reading-sby.db')
      .then(async db => {
        await db.execute('PRAGMA foreign_keys = ON');
        // WAL：写不阻塞读、读不阻塞写，大幅减少后台密集写入下的 "database is locked"
        await db.execute('PRAGMA journal_mode = WAL');
        // 锁忙时等待重试而非立即报错（SQLITE_BUSY）
        await db.execute('PRAGMA busy_timeout = 5000');
        await migrate(db);
        return db;
      })
      .catch(e => {
        initPromise = null; // allow retry on failure
        throw e;
      });
  }
  return initPromise;
}

export async function migrate(db: Database): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)
  `);

  const rows = await db.select<Array<{ version: number }>>(
    'SELECT version FROM schema_version LIMIT 1'
  );
  if (rows.length === 0) {
    await db.execute('INSERT INTO schema_version VALUES (0)');
  }

  let current = rows[0]?.version ?? 0;

  for (const m of MIGRATIONS) {
    if (m.version > current) {
      // 历史版本 v20/v30/v35 已内部管理事务（BEGIN/COMMIT），避免嵌套 BEGIN 报错；
      // 其他版本无事务，包装成单次执行以原子化迁移 + 版本推进
      const hasManagedTransaction = /\bBEGIN\b/i.test(m.sql);

      if (hasManagedTransaction) {
        // v20/v30/v35 内部已有 BEGIN/COMMIT，直接执行，然后更新版本号
        await db.execute(m.sql);
        await db.execute('UPDATE schema_version SET version = ?', [m.version]);
      } else {
        // 其他版本：在单次 execute 内包装事务，防半迁移态
        try {
          await db.execute(
            `BEGIN IMMEDIATE;\n${m.sql}\nUPDATE schema_version SET version = ${m.version};\nCOMMIT;`
          );
        } catch (error) {
          // 事务失败时尝试回滚（可能连接已离开事务，吞掉回滚错误）
          try {
            await db.execute('ROLLBACK;');
          } catch {
            // 忽略回滚错误
          }
          const message =
            error instanceof Error ? error.message : String(error);
          throw new Error(
            `Migration v${m.version} failed: ${message}`
          );
        }
      }
      current = m.version;
    }
  }
}
