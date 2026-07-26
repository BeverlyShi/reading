/**
 * v13_v20 — schema 迁移分段（从 db.ts 拆出，仅数据，无运行时逻辑）。
 * 迁移为 append-only 历史记录，顺序即版本推进顺序；由 db/migrations.ts 汇总。
 */
export const SCHEMA_V13_V20: Array<{ version: number; sql: string }> = [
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
];
