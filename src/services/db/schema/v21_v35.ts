/**
 * v21_v35 — schema 迁移分段（从 db.ts 拆出，仅数据，无运行时逻辑）。
 * 迁移为 append-only 历史记录，顺序即版本推进顺序；由 db/migrations.ts 汇总。
 */
export const SCHEMA_V21_V35: Array<{ version: number; sql: string }> = [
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
];
