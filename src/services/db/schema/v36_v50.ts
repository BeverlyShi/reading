/**
 * v36_v50 — schema 迁移分段（从 db.ts 拆出，仅数据，无运行时逻辑）。
 * 迁移为 append-only 历史记录，顺序即版本推进顺序；由 db/migrations.ts 汇总。
 */
export const SCHEMA_V36_V50: Array<{ version: number; sql: string }> = [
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
    // v51: 补救 v50 版本号冲突（BEV-366）——共享开发库曾把 schema_version 跳到 50 却没真正
    //  建表，agent_ 表缺失。重放 v50 的 DDL（全 CREATE TABLE/INDEX IF NOT EXISTS，幂等）补齐；
    //  正常升级过的库跑到这里全是空操作。sql 用 getter 惰性取本段 v50，避免复制 DDL 日后漂移。
    version: 51,
    get sql(): string {
      const v50 = SCHEMA_V36_V50.find(m => m.version === 50);
      if (!v50) throw new Error('v51 需要重放 v50 的 DDL，但 SCHEMA_V36_V50 里找不到 v50');
      return v50.sql;
    },
  },
  {
    // v52: 补救 chat_evidence 表结构漂移——本地/共享开发库曾被已丢弃的
    //  Agent-V2 实验代码重建为 conversation_id+source 主键结构，而
    //  schema_version 停在 51，迁移器无从察觉。无差别 DROP + 重放 v47 DDL。
    //  代价：正常库丢失账本缓存（重启后 E 编号从头累积）——账本即缓存，可接受；
    //  漂移库丢失的本就是当前代码读不懂的实验数据。
    version: 52,
    get sql(): string {
      const v47 = SCHEMA_V36_V50.find(m => m.version === 47);
      if (!v47) throw new Error('v52 需要重放 v47 的 DDL，但找不到 v47');
      return `
        DROP TABLE IF EXISTS chat_evidence;
        DROP TABLE IF EXISTS chat_evidence_conflicts;
        ${v47.sql}
      `;
    },
  },
  {
    // v53: 证据登记簿与 Transcript 持久化地基（BEV-370）。只建地基，不接线——
    //  v1 研究环（planner/supervisor 固定阶段链实现，读写 v50 定义的 agent_research_state/
    //  agent_evidence 旧路径）全程不受影响：status 旧值 'active'/'complete' 仍可写入，
    //  agent_evidence 的 question_id/relation 仍可照旧非空写入。
    //
    //  两处重建（SQLite 不支持放松 NOT NULL / 改 CHECK / 加约束，沿用 v20/v35 套路）：
    //   1. agent_research_sessions：status CHECK 并入新枚举（'complete' 仅为 v1 兼容保留，
    //      v2 代码只写新值）；新增 contract/budget_limits/elapsed_ms/termination_reason/
    //      pending_decision_ref（均可空——v1 建的旧行留空）；新增部分唯一索引
    //      idx_agent_research_sessions_active，同 task 下 active/answer_pending 至多一行。
    //   2. agent_evidence：question_id/relation 放宽可空（v2 的 candidate_ref 落地晋升前，
    //      证据不必先绑定某个问题）；新增 candidate_ref + 部分唯一索引，是「引用即晋升」
    //      的幂等落点（晋升逻辑本身归 BEV-373，这里只占位）。
    //
    //  三张新表：
    //   - agent_research_transcript：v2 自由工具循环逐轮持久化，PK (session, turn, ordinal)
    //     天然支撑重放幂等 upsert；ordinal=0 固定是该轮 assistant 消息，1..n 是各工具结果。
    //   - agent_search_attempts：检索「认领」记录——action_id 是确定性哈希
    //     （hash(session, turn, tool, argsFingerprint, ordinal)，见 research/actionId.ts），
    //     插入本身就是预算 claim；raw_result 落大结果原文，transcript 只留 actionId 引用。
    //   - agent_search_candidates：候选证据别名登记（src_N），alias_ordinal 按会话自增，
    //     UNIQUE(session, alias_ordinal) 保证同一会话内别名不重号。
    //
    //  外键处理沿用 v20 口径：PRAGMA foreign_keys=OFF（事务外、同连接）→ BEGIN → 两处重建
    //  + 三张新建表/索引 + 版本推进 → COMMIT → PRAGMA foreign_keys=ON，防重建瞬间旧表
    //  暂不存在时误触发级联。
    version: 53,
    sql: `
      PRAGMA foreign_keys = OFF;
      BEGIN;

      -- 1) 重建 agent_research_sessions：CHECK 并入新枚举 + 新增可空列
      ALTER TABLE agent_research_sessions RENAME TO agent_research_sessions_old;

      CREATE TABLE agent_research_sessions (
        research_session_id  TEXT    PRIMARY KEY,
        task_id               TEXT    NOT NULL,
        conversation_id        TEXT    NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        status                 TEXT    NOT NULL DEFAULT 'active'
                                       CHECK(status IN ('active','complete','completed','answer_pending','partial','blocked','cancelled')),
        created_at             INTEGER NOT NULL,
        updated_at             INTEGER NOT NULL,
        contract               TEXT,
        budget_limits          TEXT,
        elapsed_ms             INTEGER,
        termination_reason     TEXT,
        pending_decision_ref   TEXT
      );

      INSERT INTO agent_research_sessions
        (research_session_id, task_id, conversation_id, status, created_at, updated_at)
        SELECT research_session_id, task_id, conversation_id, status, created_at, updated_at
          FROM agent_research_sessions_old;

      DROP TABLE agent_research_sessions_old;

      CREATE INDEX idx_agent_research_sessions_task ON agent_research_sessions(task_id);
      CREATE UNIQUE INDEX idx_agent_research_sessions_active
        ON agent_research_sessions(task_id) WHERE status IN ('active','answer_pending');

      -- 1.5) 修复 agent_research_state 的悬空 FK：SQLite 的 ALTER TABLE RENAME 会自动把
      --  「其他表指向被重命名表」的外键定义文本原地改写为新名字（这里是
      --  agent_research_sessions_old），而 agent_research_state 结构本身不在本次改动范围内，
      --  不会随之被删表重建——RENAME→DROP 之后它的 FK 文本就指向一个已经不存在的表名。
      --  结构原样重建一遍（列/约束与 v50 完全一致）即可让 FK 文本重新绑定回正确的表名。
      ALTER TABLE agent_research_state RENAME TO agent_research_state_old;

      CREATE TABLE agent_research_state (
        research_session_id TEXT    NOT NULL REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        question_id         TEXT    NOT NULL,
        status               TEXT    NOT NULL DEFAULT 'pending'
                                     CHECK(status IN ('pending','in_progress','resolved','blocked')),
        attempt_history      TEXT    NOT NULL DEFAULT '[]',
        normalized_result    TEXT,
        evidence_ids         TEXT    NOT NULL DEFAULT '[]',
        updated_at           INTEGER NOT NULL,
        PRIMARY KEY (research_session_id, question_id)
      );

      INSERT INTO agent_research_state
        (research_session_id, question_id, status, attempt_history, normalized_result, evidence_ids, updated_at)
        SELECT research_session_id, question_id, status, attempt_history, normalized_result, evidence_ids, updated_at
          FROM agent_research_state_old;

      DROP TABLE agent_research_state_old;

      -- 2) 重建 agent_evidence：question_id/relation 放宽可空 + candidate_ref
      ALTER TABLE agent_evidence RENAME TO agent_evidence_old;

      CREATE TABLE agent_evidence (
        id                   TEXT    PRIMARY KEY,
        research_session_id TEXT    REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        conversation_id      TEXT    REFERENCES agent_conversations(id) ON DELETE CASCADE,
        question_id          TEXT,
        source_type          TEXT    NOT NULL CHECK(source_type IN ('book','web')),
        relation              TEXT    CHECK(relation IS NULL OR relation IN ('supports','contradicts')),
        payload               TEXT    NOT NULL,
        created_at            INTEGER NOT NULL,
        candidate_ref         TEXT
      );

      INSERT INTO agent_evidence
        (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
        SELECT id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at
          FROM agent_evidence_old;

      DROP TABLE agent_evidence_old;

      CREATE INDEX idx_agent_evidence_session ON agent_evidence(research_session_id);
      CREATE INDEX idx_agent_evidence_question ON agent_evidence(question_id);
      CREATE UNIQUE INDEX idx_agent_evidence_candidate
        ON agent_evidence(candidate_ref) WHERE candidate_ref IS NOT NULL;

      -- 3) 新增三张表：逐轮 transcript + 检索认领 + 候选证据别名登记
      -- IF NOT EXISTS（同 v50 口径）：这三张是全新表，不像上面两处走 RENAME/DROP 重建，
      -- 版本被回退重放时（见 migration.v52.test.ts 的漂移修复场景）必须能安全重跑不报错。
      CREATE TABLE IF NOT EXISTS agent_research_transcript (
        research_session_id TEXT NOT NULL REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        turn_index          INTEGER NOT NULL,
        ordinal             INTEGER NOT NULL,
        kind                TEXT NOT NULL CHECK(kind IN ('assistant','tool_result')),
        payload             TEXT NOT NULL,
        created_at          INTEGER NOT NULL,
        PRIMARY KEY (research_session_id, turn_index, ordinal)
      );

      CREATE TABLE IF NOT EXISTS agent_search_attempts (
        action_id           TEXT PRIMARY KEY,
        research_session_id TEXT NOT NULL REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        turn_index          INTEGER NOT NULL,
        tool                TEXT NOT NULL,
        query               TEXT NOT NULL,
        query_fingerprint   TEXT NOT NULL,
        target_refs         TEXT NOT NULL DEFAULT '[]',
        status              TEXT NOT NULL CHECK(status IN ('running','completed','empty','failed','rejected')),
        error_code          TEXT,
        raw_result          TEXT,
        created_at          INTEGER NOT NULL,
        updated_at          INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_search_attempts_session ON agent_search_attempts(research_session_id, query_fingerprint);

      CREATE TABLE IF NOT EXISTS agent_search_candidates (
        candidate_ref       TEXT PRIMARY KEY,
        action_id           TEXT NOT NULL REFERENCES agent_search_attempts(action_id) ON DELETE CASCADE,
        research_session_id TEXT NOT NULL REFERENCES agent_research_sessions(research_session_id) ON DELETE CASCADE,
        source_type         TEXT NOT NULL CHECK(source_type IN ('book','web')),
        citable             INTEGER NOT NULL DEFAULT 1,
        result_id           TEXT,
        snippet             TEXT NOT NULL,
        source_facts        TEXT NOT NULL,
        alias_ordinal       INTEGER NOT NULL,
        created_at          INTEGER NOT NULL,
        UNIQUE(research_session_id, alias_ordinal)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_search_candidates_result ON agent_search_candidates(research_session_id, result_id);

      UPDATE schema_version SET version = 53;

      COMMIT;
      PRAGMA foreign_keys = ON;
    `,
  },
  {
    // v54: 统一研究会话（BEV-368）——ChatPanel 历史层与 agentV2 记忆层的会话键统一从
    //  book_id / topic:主题名 换成稳定 id：project:${projectId}（研究项目会话）/ book:${bookId}
    //  （独立阅读页兜底）。同一主题下【深入研究】与【单书卡片】两入口从此共享一份历史 + 一份记忆。
    //
    //  三处改造：
    //   a) ai_conversations：book_id 列改名 conversation_id，脱 books(id) 外键（值不再是纯
    //      book id）；按 project_books 归并回填——书属于某项目 → project:项目id（多项目成员按
    //      added_at 最早者，确定性即可）；不属于任何项目 → book:书id 兜底。同一项目下多本书的
    //      旧对话按 created_at 自然交错成一条时间线。id 全局唯一 UUID，归并不会撞主键，直接
    //      RENAME→CREATE→INSERT...SELECT→DROP 重建（沿用 v20 套路，摘掉旧 FK）。
    //   b) 账本两表（chat_evidence / chat_evidence_conflicts）：conversation_book_id 列改名
    //      conversation_id，同款归并回填。两表无外键，但主键含该列——同项目下多本书各自的
    //      e_id / 冲突对编号独立从 1 起，归并后可能撞（conversation_id, e_id）主键，
    //      INSERT OR IGNORE 丢弃后到的重号行（账本即缓存，可接受，同 v52 口径）。
    //   c) agent_* 六表（agent_conversations.id 及 agent_messages/agent_tasks/agent_evidence/
    //      agent_research_sessions/agent_rolling_summaries 的 conversation_id）：topic:主题名 →
    //      project:项目id，按项目名精确且唯一匹配时迁移；agent_conversations 同步 scope_kind=
    //      'project'/scope_id=项目id。匹配不到（项目已删/改名/重名）的旧 topic: 会话保持原键、
    //      此后读不到，不做兜底，可接受损耗。book: 前缀既有会话键格式不变，零迁移。
    //      agent_conversations.id 是其余五表 conversation_id 的外键父键：父键改名瞬间子表
    //      旧值悬空，须与 a)/b) 共享同一个 foreign_keys=OFF 事务，否则开着 FK 立刻报错。
    version: 54,
    sql: `
      PRAGMA foreign_keys = OFF;
      BEGIN;

      -- a) ai_conversations：book_id → conversation_id + 归并回填
      ALTER TABLE ai_conversations RENAME TO ai_conversations_old;

      CREATE TABLE ai_conversations (
        id              TEXT    PRIMARY KEY,
        conversation_id TEXT    NOT NULL,
        role            TEXT    NOT NULL CHECK(role IN ('user','assistant')),
        content         TEXT    NOT NULL,
        created_at      INTEGER NOT NULL,
        citations       TEXT
      );

      INSERT INTO ai_conversations (id, conversation_id, role, content, created_at, citations)
      SELECT id,
             COALESCE(
               (SELECT 'project:' || pb.project_id FROM project_books pb
                 WHERE pb.book_id = ai_conversations_old.book_id
                 ORDER BY pb.added_at ASC LIMIT 1),
               'book:' || book_id
             ),
             role, content, created_at, citations
        FROM ai_conversations_old;

      DROP TABLE ai_conversations_old;

      CREATE INDEX idx_ai_conv_conv ON ai_conversations(conversation_id, created_at);

      -- b) 账本两表：conversation_book_id → conversation_id + 归并回填（撞主键的重号行丢弃）
      ALTER TABLE chat_evidence RENAME TO chat_evidence_old;

      CREATE TABLE chat_evidence (
        conversation_id TEXT NOT NULL,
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
        PRIMARY KEY (conversation_id, e_id)
      );

      INSERT OR IGNORE INTO chat_evidence
        (conversation_id, e_id, chunk_id, source_index, quote, supports,
         evidence_book_id, book_title, chapter_title, cfi_start, cfi_end, created_at)
      SELECT
        COALESCE(
          (SELECT 'project:' || pb.project_id FROM project_books pb
            WHERE pb.book_id = chat_evidence_old.conversation_book_id
            ORDER BY pb.added_at ASC LIMIT 1),
          'book:' || conversation_book_id
        ),
        e_id, chunk_id, source_index, quote, supports,
        evidence_book_id, book_title, chapter_title, cfi_start, cfi_end, created_at
      FROM chat_evidence_old;

      DROP TABLE chat_evidence_old;

      CREATE INDEX idx_chat_evidence_conv ON chat_evidence(conversation_id, e_id);

      ALTER TABLE chat_evidence_conflicts RENAME TO chat_evidence_conflicts_old;

      CREATE TABLE chat_evidence_conflicts (
        conversation_id TEXT NOT NULL,
        a INTEGER NOT NULL,
        b INTEGER NOT NULL,
        note TEXT,
        PRIMARY KEY (conversation_id, a, b)
      );

      INSERT OR IGNORE INTO chat_evidence_conflicts (conversation_id, a, b, note)
      SELECT
        COALESCE(
          (SELECT 'project:' || pb.project_id FROM project_books pb
            WHERE pb.book_id = chat_evidence_conflicts_old.conversation_book_id
            ORDER BY pb.added_at ASC LIMIT 1),
          'book:' || conversation_book_id
        ),
        a, b, note
      FROM chat_evidence_conflicts_old;

      DROP TABLE chat_evidence_conflicts_old;

      -- c) agent_* 六表：topic:主题名 → project:项目id（按项目名唯一匹配），匹配不到不兜底
      UPDATE agent_conversations
         SET scope_kind = 'project',
             scope_id = (
               SELECT p.id FROM projects p
                WHERE 'topic:' || p.name = agent_conversations.id
                  AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
             ),
             id = (
               SELECT 'project:' || p.id FROM projects p
                WHERE 'topic:' || p.name = agent_conversations.id
                  AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
             )
       WHERE id IN (
         SELECT 'topic:' || p.name FROM projects p GROUP BY p.name HAVING COUNT(*) = 1
       );

      UPDATE agent_messages SET conversation_id = (
        SELECT 'project:' || p.id FROM projects p
         WHERE 'topic:' || p.name = agent_messages.conversation_id
           AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
      ) WHERE conversation_id IN (
        SELECT 'topic:' || p.name FROM projects p GROUP BY p.name HAVING COUNT(*) = 1
      );

      UPDATE agent_tasks SET conversation_id = (
        SELECT 'project:' || p.id FROM projects p
         WHERE 'topic:' || p.name = agent_tasks.conversation_id
           AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
      ) WHERE conversation_id IN (
        SELECT 'topic:' || p.name FROM projects p GROUP BY p.name HAVING COUNT(*) = 1
      );

      UPDATE agent_evidence SET conversation_id = (
        SELECT 'project:' || p.id FROM projects p
         WHERE 'topic:' || p.name = agent_evidence.conversation_id
           AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
      ) WHERE conversation_id IN (
        SELECT 'topic:' || p.name FROM projects p GROUP BY p.name HAVING COUNT(*) = 1
      );

      UPDATE agent_research_sessions SET conversation_id = (
        SELECT 'project:' || p.id FROM projects p
         WHERE 'topic:' || p.name = agent_research_sessions.conversation_id
           AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
      ) WHERE conversation_id IN (
        SELECT 'topic:' || p.name FROM projects p GROUP BY p.name HAVING COUNT(*) = 1
      );

      UPDATE agent_rolling_summaries SET conversation_id = (
        SELECT 'project:' || p.id FROM projects p
         WHERE 'topic:' || p.name = agent_rolling_summaries.conversation_id
           AND (SELECT COUNT(*) FROM projects p2 WHERE p2.name = p.name) = 1
      ) WHERE conversation_id IN (
        SELECT 'topic:' || p.name FROM projects p GROUP BY p.name HAVING COUNT(*) = 1
      );

      UPDATE schema_version SET version = 54;

      COMMIT;
      PRAGMA foreign_keys = ON;
    `,
  },
  {
    // v56: BEV-377 第二步——BM25 通路的 FTS5 虚表。tokens 为 jieba 预分词（写入/查询
    // 共用 Rust fts::fts_tokenize，空格连接，见 write_chapter_phase1 / search_chunks_fts）。
    // chunk_id/book_id 均设 UNINDEXED（只做过滤/回填键，不参与全文匹配）。
    // 行的增删由 write_chapter_phase1 事务内同步维护（先删后插，幂等）；本迁移只建表，
    // 不回填存量数据——存量补齐走 indexingService.runBackfill → backfill_chunk_fts 命令。
    // IF NOT EXISTS（同 v50/v53 口径）：版本被回退重放时（见 migration.v52.test.ts 的漂移
    // 修复场景）必须能安全重跑不报错。
    // 注：原编号 v54 与主线「统一研究会话」迁移撞号，重编号为 v56——已按旧编号跑过
    // 本迁移的库（chunk_fts 已存在）靠 IF NOT EXISTS 幂等通过。
    version: 56,
    sql: `
      CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(tokens, chunk_id UNINDEXED, book_id UNINDEXED);
    `,
  },
  {
    // v57: BEV-377 第三步——上下文注释（Contextual Retrieval）本体。paragraph_chunks
    // 追加 context_text：LLM 逐 chunk 生成的 50~100 字定位上下文（章节位置 + 指代消解），
    // embedding/FTS/rerank 三路索引一律拼 `context_text + text` 参与，展示/引用仍只用原 text。
    // 纯 ALTER ADD COLUMN（沿用 v34 口径）：存量行 context_text 为 NULL，由主题工作台入口
    // （ensureBooksIndexed → contextAnnotationService.annotateBookChunks）后台渐进补齐，
    // 不阻塞任何现有读写路径。
    // 注：原编号 v55 撞号重编号为 v57——已按旧编号加过该列的库（如版本停在 55 的混合库）
    // 靠 migrate() 的 duplicate-column 逐列验证守卫幂等通过。
    version: 57,
    sql: `
      ALTER TABLE paragraph_chunks ADD COLUMN context_text TEXT;
    `,
  },
  {
    // v58: BEV-378——拆除 web 摘要 citable 出身闸，read_page 门禁改依据候选来历。
    // agent_search_candidates 追加可空列 origin：'search'（检索摘要，默认）/'read_page'
    // （读页抽取产物）。纯 ALTER ADD COLUMN（沿用 v57 口径）：存量行 origin 为 NULL，
    // 应用层读出 undefined 按 'search' 语义处理，不需要回填。
    version: 58,
    sql: `
      ALTER TABLE agent_search_candidates ADD COLUMN origin TEXT;
    `,
  },
  {
    // v59: BEV-380——书内检索 query 语言与正文语言对齐。books.language 字段不可信
    // （多本英文正文的书标着 zh，是导入默认值不是真值），语言判定必须落到正文本身：
    // mm_book_status 追加 language_backfilled 标记（沿用 v1_v12 lightweight_ai_done/
    // kg_done 的口径），标记该书是否已跑过一次正文语言检测（indexingService.
    // backfillBookLanguage）。存量书由 ensureBooksIndexed 按此标记逐本补跑一次；
    // 新索引的书在 runPhase1 完成时即写入，不落这条存量补跑路径。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58 口径）：存量行默认 0，视为「未检测」。
    version: 59,
    sql: `
      ALTER TABLE mm_book_status ADD COLUMN language_backfilled INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // v60: 提炼框架型分支——维度簇的二级提纲清单。
    // 提纲是维度的「结构属性」而非内容，故落簇的新列而不是塞进某个节点的 detail
    //（后者会破坏「维度模式由 hasChildren 派生」的判据）。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58/v59 口径）：存量行 NULL，读出按「无提纲」处理。
    version: 60,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN outline_json TEXT;
    `,
  },
  {
    // v61：agent_research_sessions.status 的 v1 遗留值 'complete' 清洗（P2-9）。
    // v53 重建该表时把 CHECK 并入新枚举、同时为兼容尚未升级的 v1 存量行保留了旧值
    // 'complete'（v2 终态命名是 'completed'，见 protocol/registry.ts ResearchSessionStatus）。
    // 可清洗论证：72h 恢复窗口（agentV2/appResume.ts RESUME_MAX_AGE_MS）+ BEV-375（research
    // actor 只走 researcherLoop）/BEV-379（V1 整体退役）的时间线组合下，任何 v1 时代产生的
    // 'complete' 行早已超出恢复窗口；且 v2 读取该表走确定性派生的 `research:<taskId>` 会话
    // id（research/loopDriver.ts researchSessionIdFor），与 v1 的 `<taskId>:research:<attempt>`
    // 命名空间不相交，v2 代码不可能读到这些历史行——单纯 UPDATE 数据即可，CHECK 约束本身
    // 不动（保留 'complete' 字面量供旧库版本回退兼容，同 v50/v53/v56 的 IF NOT EXISTS 口径）。
    version: 61,
    sql: `
      UPDATE agent_research_sessions SET status = 'completed' WHERE status = 'complete';
    `,
  },
  {
    // v62: C1 结构感知切块——清单/表格/引用/代码块这类"切不得的整体"被切成多个 chunk 时，
    // 用 struct_group_id 把它们标成同一「家族章」，交付层（deliveryContext.ts）按组把
    // 兄弟块拼回去，而不是机械地只取前后各一段。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58/v59/v60 口径）：存量行 NULL 表示"无结构组信息"，
    // 交付层按老逻辑（前后各一段）处理；存量书的结构组标记回填是后续单独任务，本迁移不做。
    version: 62,
    sql: `
      ALTER TABLE paragraph_chunks ADD COLUMN struct_group_id TEXT;
    `,
  },
  {
    // v63: C3——注释语言跟书走（docs/C组需求-产品真实缺陷.md）。存量英文书的 context_text
    // 是用旧的「一律中文」模板生成的，与正文语言不一致，"中文注释桥"是跨语检索的隐性
    // 依赖（见 contextAnnotationService.ts 头注释）。置 NULL 触发自动重新生成：
    // ensureBookIndexed / ensureBooksIndexed 的现成入口按「context_text IS NULL」补齐，
    // annotateOneChapter 会用新的英文模板重新跑一遍，不需要新代码。
    // 中文书不动：书名底噪由 v64（索引侧剥离）解决，不值得为它重花一遍 LLM 调用的钱。
    // 副作用（预期成本）：用户下次进主题工作台会对全部英文书触发一轮 LLM 调用（全量
    // 重注释 + 重嵌入），这是 C3 换取语言对齐的必要代价。
    version: 63,
    sql: `
      UPDATE paragraph_chunks SET context_text = NULL
       WHERE book_id IN (SELECT id FROM books WHERE language = 'en');
    `,
  },
  {
    // v63: C4——FTS 分词源清空重建（docs/C组需求-产品真实缺陷.md）。src-tauri/src/fts.rs
    // 新增前缀剥离函数，lib.rs 的 backfill_chunk_fts / update_chunk_contexts_batch 两处
    // 分词源改为先剥掉 context_text 开头的旧版「本段出自《书名》」前缀（章题保留）。
    // 存量 chunk_fts 行是按旧分词逻辑（含书名 token）建的，清空后由幂等的
    // backfillChunkFts → backfill_chunk_fts（缺行就补）在下次进主题工作台时按新剥离
    // 逻辑全量重建——纯本地计算，零 AI 成本，不依赖 v63 的 LLM 重注释。
    version: 64,
    sql: `
      DELETE FROM chunk_fts;
    `,
  },
  {
    // v65: P0-4a（BEV-368 §8.5/§8.6）——收口事实持久化前置。agent_research_sessions 追加
    // 两个正交的可空列：closure_reason（为什么停止搜索：predicate/研究/序号维度，见
    // protocol/registry.ts closureReasonForGuardDimension）、submission_origin（最后由谁
    // 提交：researcher/system_fallback，见 loopLand.ts landSubmitAnswer）。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58/v59/v60/v62 口径）：存量行两列皆 NULL，应用层读出
    // undefined，不需要回填——老会话「强制收口是否发生」仍只能靠既有 termination_reason
    // 的 forced_closure: 前缀判定，这两列只服务新会话。
    version: 65,
    sql: `
      ALTER TABLE agent_research_sessions ADD COLUMN closure_reason TEXT;
      ALTER TABLE agent_research_sessions ADD COLUMN submission_origin TEXT;
    `,
  },
  {
    // v66: P0-3B（BEV-368 §8.4）——contextNote 与 evidenceText 分栏交付。agent_search_candidates
    // 追加可空列 context_note：候选首次登记时保存当时用于交付的「AI 生成上下文注释」
    // （paragraph_chunks.context_text，见 contextAnnotationService.ts）。恢复/重放只读这一列，
    // 不临时回查 paragraph_chunks——否则注释重建或策略升级后，同一历史 tool result 会发生
    // 变化，破坏 transcript 前缀稳定性（同 v57 raw snippet 落库的取舍）。
    // 刻意不塞进 source_facts JSON：那会把「可引用来源事实」和「不可引用导航注释」混在一起，
    // 验真语料（quoteVerification.verificationCorpusOf）与晋升链路都只信 source_facts.text，
    // 独立列才能让这条边界在类型和存储层面都立住。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58/v59/v60/v62/v65 口径）：存量行 NULL，应用层读出
    // undefined，不需要回填——旧候选没有注释，交付行为不变。
    version: 66,
    sql: `
      ALTER TABLE agent_search_candidates ADD COLUMN context_note TEXT;
    `,
  },
  {
    // v67: P1-1（BEV-368 §8.7）——evidence-gap ID 去重。agent_search_attempts 追加可空列
    // gap_fingerprint：本次调用若携带非空 gapId，落 research/queryFingerprint.ts
    // gapFingerprint(gapId, tool, targetRefs) 算出的完整组合指纹串（与既有 query_fingerprint
    // 同一存储口径——研究层算好再落库，持久层只存取不重算，避免持久层反向依赖 research/）。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58/v59/v60/v62/v65/v66 口径）：存量行为 NULL，等价于
    // 「该次尝试未携带 gapId」，不需要回填——老会话继续只受 duplicate_query 字符串指纹约束。
    version: 67,
    sql: `
      ALTER TABLE agent_search_attempts ADD COLUMN gap_fingerprint TEXT;
    `,
  },
  {
    // v68: 跨主题连续时间线（B 块）——会话键从 project:/book: 分片收敛成全局唯一
    //  'global:main'（见 conversationKey.ts）。助手已是全局浮层单例，按主题分片的历史让
    //  「切一下主题就整体换掉一份历史与一份记忆」，与用户眼里的「同一个助手」相悖；改造后
    //  全部历史与 agent 记忆挂在同一条时间线上，环境切换只在 UI 上留一条分隔线。
    //
    //  存量归并（沿用 v54 的组织方式：外键关掉 + 单事务，父键改名瞬间子表旧值必然悬空）：
    //   a) ai_conversations：新增 env（发问时的浏览环境，此后由应用层写入；存量行为 NULL，
    //      不回填——旧消息不知道当时在读什么，猜一个反而会冒出假的分隔线）与
    //      legacy_conversation_id（迁移留证，旧键原样备份，日后要拆分/审计时有据可依），
    //      再把所有行统一挂到 'global:main'。id 是全局唯一 UUID，归并不撞主键。
    //   b) agent_conversations：先建 'global:main' 父行（scope 两列可空，全局会话没有 scope
    //      锚点，给 NULL），再把 agent_messages（同样先备份 legacy_conversation_id）/
    //      agent_tasks / agent_evidence / agent_research_sessions 统一重挂过去。
    //   c) agent_rolling_summaries 清空：主键是 conversation_id 一列，N 条旧摘要归并到一个键
    //      必撞主键；而「把两份长期记忆合并成一份」在语义上没有定义（摘要是模型派生的状态
    //      索引，不是可拼接的文本）。这是设计决定：交给摘要维护链路（summary/maintenance.ts）
    //      按新会话的原文自然重建，代价是老会话的远距离指代要重跑一次摘要才恢复。
    //   d) 旧父行清理：子表已全部重挂，'global:main' 之外的 agent_conversations 行不再有任何
    //      子行引用（引用它的子表就是 b) 列出的四张 + c) 清空的摘要表），直接删掉。
    //
    //  配套代码改动：迁移前留下的未终态任务，其 FrozenTask.request 里冻结的是旧会话键，
    //  续跑会把回答写回一条读不到的会话——appResume.ts 对非 'global:main' 的旧任务直接跳过。
    version: 68,
    sql: `
      PRAGMA foreign_keys = OFF;
      BEGIN;

      -- a) ai_conversations：留痕两列 + 统一重挂
      ALTER TABLE ai_conversations ADD COLUMN env TEXT;
      ALTER TABLE ai_conversations ADD COLUMN legacy_conversation_id TEXT;
      UPDATE ai_conversations SET legacy_conversation_id = conversation_id;
      UPDATE ai_conversations SET conversation_id = 'global:main';

      -- b) agent_* 重挂到唯一父行
      INSERT OR IGNORE INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at)
      SELECT 'global:main', NULL, NULL,
             CAST(strftime('%s','now') AS INTEGER) * 1000,
             CAST(strftime('%s','now') AS INTEGER) * 1000;

      ALTER TABLE agent_messages ADD COLUMN legacy_conversation_id TEXT;
      UPDATE agent_messages SET legacy_conversation_id = conversation_id;
      UPDATE agent_messages SET conversation_id = 'global:main';

      UPDATE agent_tasks SET conversation_id = 'global:main';
      UPDATE agent_research_sessions SET conversation_id = 'global:main';
      -- agent_evidence.conversation_id 可空：NULL 表示「未挂会话」，保持原样不造关系
      UPDATE agent_evidence SET conversation_id = 'global:main' WHERE conversation_id IS NOT NULL;

      -- c) 滚动摘要清空（见上：归并必撞主键 + 合并语义无定义），由维护链路重建
      DELETE FROM agent_rolling_summaries;

      -- d) 旧父行清理（子表已全部重挂，无悬空）
      DELETE FROM agent_conversations WHERE id <> 'global:main';

      UPDATE schema_version SET version = 68;

      COMMIT;
      PRAGMA foreign_keys = ON;
    `,
  },
  {
    // v69: 主题切换留痕（agent 记忆侧）——agent_messages 追加可空列 env，与 v68 给
    // ai_conversations 加的同名列同义：发问时用户所在的浏览环境（`topic:主题名` /
    // `book:书名` / `shelf`，见 agentV2/conversationEnv.ts）。会话键全局唯一之后，回灌最近
    // 20 轮时模型看不到任何「换了主题」的信号，只能拿旧主题的书继续作答；这一列是回灌层
    // 插入切换标注的唯一依据。
    // 纯 ALTER ADD COLUMN（沿用 v57/v58/v59/v60/v62/v65/v66/v67 口径）：存量行为 NULL，
    // 读出 undefined 即「不知道当时在哪」，回灌层据此不插标注（宁可不提，不造假分界）。
    version: 69,
    sql: `
      ALTER TABLE agent_messages ADD COLUMN env TEXT;
    `,
  },
];
