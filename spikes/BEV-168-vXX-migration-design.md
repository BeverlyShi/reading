# BEV-168 · A-0 决策门交付物：vXX（=v20）迁移 DDL 设计稿

> 日期：2026-06-09 ｜ 分支：`feat/BEV-157-data-foundation` ｜ 性质：**纯设计文档，无生产代码产出**
> 上游依据：技术评审 R1–R5 + A-1 spike（[BEV-169](https://linear.app/beverlyshi/issue/BEV-169)）结论 + A-0 复盘 G1–G7（[BEV-168](https://linear.app/beverlyshi/issue/BEV-168)）
> 下游施工：A-2（[BEV-170](https://linear.app/beverlyshi/issue/BEV-170)，建表/改表）、A-3/A-4/A-5（读写与降级语义）
> 当前库版本：`v19`（db.ts 最新迁移），故本稿落为 **`v20`**。A-2 落地前再核 main 是否已占用 v20。

本稿是 A-0 验收标准 AC2（完整 DDL 设计稿）与 AC3（向后兼容）的签字附件。把 R1–R5 + G1–G7 全部摊成可施工的建表 / 改表 / 索引 / 数据搬运 / 事务回退。

---

## 〇、决策 → schema 映射总览

| 决策 | schema 落点 |
| -- | -- |
| R1 book 粒度成员 + override | `project_books`（成员）+ `project_node_overrides`（G1） |
| R2 坐标范围化 | `canvas_layout`（G4：M1 仅 project 镜头用） |
| R3 删书软删降级 | 三表加 `is_deleted`、**去 `book_id→books CASCADE`**（G2）、grounding 推导（A-5） |
| R4 锚点多态（含 edge） | 三表 `book_id` 放松可空 + `project_id` + CHECK（G2 含 edge） |
| R5 AI 覆盖保护 | 复用 v19 `node_source` / `cluster_source` / `position_locked`，**不新造列** |
| G1 override 二义 | `project_node_overrides(kind∈{exclude,derive})` + `canvas_nodes.derived_from_node_id` |
| G3 簇/节点锚一致 | 迁移末 `foreign_key_check` 之外另跑一致性校验（见 §五） |
| G5 迁移原子性 | 显式事务 + FK 开关在事务外（见 §四） |
| G6 索引 | 见 §三 |
| G7 全列搬运 | 见 §二·重建表（全列、含 position） |
| 归纳来源 / 降级 | `synthesis_sources`（A-5 据此推导接地态） |

---

## 一、新增表（5 张）

```sql
-- 1) 项目本体
CREATE TABLE projects (
  id              TEXT    PRIMARY KEY,
  name            TEXT    NOT NULL,
  source_topic_id TEXT,                       -- 来源主题（可空）
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- 2) 成员层：项目 ↔ 书的 live 引用（R1 book 粒度）。移除=删行，可逆（见 §六）
CREATE TABLE project_books (
  project_id TEXT    NOT NULL,
  book_id    TEXT    NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (project_id, book_id)
);

-- 3) 范围化坐标（R2 / G4）。M1 仅 project 镜头写入；book 镜头继续用老 position 列。存绝对坐标
CREATE TABLE canvas_layout (
  scope_kind  TEXT    NOT NULL,               -- 'book' | 'project'
  scope_id    TEXT    NOT NULL,
  target_kind TEXT    NOT NULL,               -- 'node' | 'cluster'
  target_id   TEXT    NOT NULL,
  x           REAL    NOT NULL,
  y           REAL    NOT NULL,
  locked      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope_kind, scope_id, target_kind, target_id)
);

-- 4) 项目内对引用节点的覆写（G1）。exclude=隐藏无替身；derive=隐藏并指向派生副本
CREATE TABLE project_node_overrides (
  project_id          TEXT    NOT NULL,
  original_node_id    TEXT    NOT NULL,        -- 被覆写的引用节点（book 锚原节点）
  kind                TEXT    NOT NULL,        -- 'exclude' | 'derive'
  replacement_node_id TEXT,                    -- derive 时=副本 id（project 锚）；exclude 为 NULL
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, original_node_id)   -- 同一项目内每个原节点至多一条覆写
);

-- 5) 归纳节点来源（A-5 降级判定）。接地态由「与当前成员的交集」推导，非存储（见 §六）
CREATE TABLE synthesis_sources (
  synth_node_id TEXT NOT NULL,                 -- project 锚的归纳节点 id
  book_id       TEXT NOT NULL,                 -- 该归纳综合自哪本书
  PRIMARY KEY (synth_node_id, book_id)
);
```

---

## 二、重建表（3 张，G7 全列搬运）

三表统一动作：`book_id` 放松可空、加 `project_id`、加多态 CHECK、加 `is_deleted`、**去掉 `book_id REFERENCES books ON DELETE CASCADE`**（R3：book_id 降为普通列，引用完整性交 app 层；不能用 `SET NULL`——会违反 CHECK）。
`canvas_nodes` 另加 `derived_from_node_id`（G1 派生溯源），并**保留** `cluster_id → canvas_clusters ON DELETE CASCADE`（簇内结构关系，与删书无关）。

```sql
-- 2.1 canvas_clusters（含综合区实体簇：D-综合区）
CREATE TABLE canvas_clusters (
  id                TEXT    PRIMARY KEY,
  book_id           TEXT,                       -- 放松可空
  project_id        TEXT,                       -- 新增：project 锚（综合区）
  source_message_id TEXT,
  source_quote      TEXT,
  title             TEXT,                        -- v19
  cluster_source    TEXT    NOT NULL DEFAULT 'ai', -- v19
  position_x        REAL    NOT NULL DEFAULT 0,  -- 老坐标列保留（G4 book 镜头继续用）
  position_y        REAL    NOT NULL DEFAULT 0,
  position_locked   INTEGER NOT NULL DEFAULT 0,
  is_deleted        INTEGER NOT NULL DEFAULT 0,  -- 新增：软删
  created_at        INTEGER NOT NULL,
  CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
);
INSERT INTO canvas_clusters
  (id, book_id, source_message_id, source_quote, title, cluster_source,
   position_x, position_y, position_locked, created_at)
  SELECT id, book_id, source_message_id, source_quote, title, cluster_source,
         position_x, position_y, position_locked, created_at
  FROM canvas_clusters_old;            -- project_id/is_deleted 取列默认（NULL / 0）

-- 2.2 canvas_nodes
CREATE TABLE canvas_nodes (
  id                   TEXT    PRIMARY KEY,
  book_id              TEXT,                     -- 放松可空
  project_id           TEXT,                     -- 新增
  cluster_id           TEXT    REFERENCES canvas_clusters(id) ON DELETE CASCADE, -- 保留（簇内）
  label                TEXT    NOT NULL,
  detail_json          TEXT,                      -- v17
  node_source          TEXT    NOT NULL DEFAULT 'ai', -- v19
  position_x           REAL    NOT NULL DEFAULT 0, -- 老坐标列保留（相对簇）
  position_y           REAL    NOT NULL DEFAULT 0,
  position_locked      INTEGER NOT NULL DEFAULT 0,
  is_deleted           INTEGER NOT NULL DEFAULT 0, -- 新增
  derived_from_node_id TEXT,                       -- 新增：派生副本溯源（G1 derive）
  created_at           INTEGER NOT NULL,
  CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
);
INSERT INTO canvas_nodes
  (id, book_id, cluster_id, label, detail_json, node_source,
   position_x, position_y, position_locked, created_at)
  SELECT id, book_id, cluster_id, label, detail_json, node_source,
         position_x, position_y, position_locked, created_at
  FROM canvas_nodes_old;               -- ⚠️ G7：position 三列必须在列表里（spike 的有损 INSERT 禁止照抄）

-- 2.3 canvas_edges（端点多态已在 v19 完成；本次加锚点多态 + is_deleted + 去 books CASCADE）
CREATE TABLE canvas_edges (
  id                 TEXT    PRIMARY KEY,
  book_id            TEXT,                       -- 放松可空（去 books FK）
  project_id         TEXT,                       -- 新增：跨范围边锚 project（R4）
  source_node_id     TEXT    NOT NULL,           -- 端点 id（看 source_kind）
  target_node_id     TEXT    NOT NULL,
  source_kind        TEXT    NOT NULL DEFAULT 'node',   -- v19
  target_kind        TEXT    NOT NULL DEFAULT 'node',   -- v19
  relationship_label TEXT,
  relationship_type  TEXT,
  evidence_quote     TEXT,
  edge_source        TEXT    NOT NULL DEFAULT 'batch',
  is_deleted         INTEGER NOT NULL DEFAULT 0, -- 新增：仅记「用户主动删边」（G2）
  created_at         INTEGER NOT NULL,
  CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )
);
INSERT INTO canvas_edges
  (id, book_id, source_node_id, target_node_id, source_kind, target_kind,
   relationship_label, relationship_type, evidence_quote, edge_source, created_at)
  SELECT id, book_id, source_node_id, target_node_id, source_kind, target_kind,
         relationship_label, relationship_type, evidence_quote, edge_source, created_at
  FROM canvas_edges_old;
```

> **全列核对（G7 强制）**：A-2 重建前先 `PRAGMA table_info(canvas_nodes/clusters/edges)` 截下旧列清单，重建后逐列比对，确保除「主动放松/新增」外无列丢失。重点盯 `position_x/position_y/position_locked`——这正是 spike 有损 INSERT 丢掉的三列。

---

## 三、索引（G6，已据 PK 去冗余）

```sql
-- canvas_nodes：重建后重做 + 范围/软删
CREATE INDEX idx_canvas_nodes_book_live ON canvas_nodes(book_id, is_deleted);
CREATE INDEX idx_canvas_nodes_project   ON canvas_nodes(project_id);
CREATE INDEX idx_canvas_nodes_cluster   ON canvas_nodes(cluster_id);
-- canvas_clusters
CREATE INDEX idx_canvas_clusters_book    ON canvas_clusters(book_id);
CREATE INDEX idx_canvas_clusters_project ON canvas_clusters(project_id);
-- canvas_edges
CREATE INDEX idx_canvas_edges_book    ON canvas_edges(book_id);
CREATE INDEX idx_canvas_edges_project ON canvas_edges(project_id);
-- 成员反查（删书时「这本书被哪些项目引用」）
CREATE INDEX idx_project_books_book ON project_books(book_id);
-- 归纳来源反查（删书时「这本书喂了哪些归纳节点」）
CREATE INDEX idx_synthesis_sources_book ON synthesis_sources(book_id);
```

> **G6 自我修正**：复盘清单里曾列 `project_node_overrides(project_id)` 与 `canvas_layout(scope_*)` 索引——二者均被各自 **PK 前缀覆盖**，属冗余，本稿删除。`project_books(project_id)` 同理由 PK 覆盖，只补反向的 `(book_id)`。

---

## 四、迁移执行骨架（G5 · 原子性 + 回退义①）

SQLite 的 `PRAGMA foreign_keys` **在事务内是 no-op**，故 FK 开关必须在事务外；破坏性重建包在一个事务里，一把成功或一把回滚到迁移前。

```sql
PRAGMA foreign_keys = OFF;          -- 事务外
BEGIN;
  ALTER TABLE canvas_clusters RENAME TO canvas_clusters_old;
  ALTER TABLE canvas_nodes    RENAME TO canvas_nodes_old;
  ALTER TABLE canvas_edges    RENAME TO canvas_edges_old;
  -- §二 建三张新表 + INSERT...SELECT（全列）
  -- §一 建 projects / project_books / canvas_layout / project_node_overrides / synthesis_sources
  -- §三 建索引
  DROP TABLE canvas_clusters_old;
  DROP TABLE canvas_nodes_old;
  DROP TABLE canvas_edges_old;
  -- §五 一致性校验（违例则在此 RAISE 触发回滚）
  -- 版本推进（见下方「与 migrate() 的集成」）
COMMIT;
PRAGMA foreign_key_check;            -- 事务外：确认无残留 FK 违例
PRAGMA foreign_keys = ON;
```

**重建顺序**：`canvas_clusters` 先建（因 `canvas_nodes.cluster_id` FK 指向它），再 `canvas_nodes`，再 `canvas_edges`。`foreign_keys=OFF` 下顺序非强制，但按此序最稳。

**与 `migrate()` 的集成（A-2 必须先解决的一点）**：现 `migrate()`（db.ts:614-620）是 `await db.execute(m.sql)` 成功后**另起一句** `UPDATE schema_version`。若把 `BEGIN/COMMIT` 放进 `m.sql`，则版本推进落在事务外，仍有「迁移已 COMMIT 但版本没 bump → 重跑撞已改名表」的窗口。**目标形态**：版本推进进同一事务（COMMIT 前 `UPDATE schema_version=20`）。落地二选一，由 G5 实测定：
- (a) 仅本迁移特例：把 `UPDATE schema_version` 写进 `m.sql` 的 COMMIT 之前，并让 `migrate()` 对本版跳过外层 bump；
- (b) 小重构 `migrate()`：每条迁移整体 `BEGIN; <sql>; UPDATE schema_version; COMMIT;`——但需先确认 plugin-sql 不会对 `m.sql` 自动再包一层事务（否则 PRAGMA 失效）。

**G5 开工第一步（实测，钉死推断）**：写最小用例——一条多语句 `db.execute('CREATE t1; CREATE t2; <故意失败>;')`，看 t1 是否回滚 → 判定 plugin-sql 多语句是否自带事务，据此选 (a)/(b)。

---

## 五、一致性校验（G3，迁移末尾）

SQLite 的 CHECK 不能跨表表达「节点锚点 == 所属簇锚点」，故在迁移末跑一次性校验，违例数应为 0（存量数据全 book 锚、必然成立；本校验是防御性兜底 + 为 A-3 写入约束立基线）：

```sql
-- 期望返回 0 行。非 0 则迁移内 RAISE，触发 §四 事务回滚
SELECT n.id
FROM canvas_nodes n
JOIN canvas_clusters c ON c.id = n.cluster_id
WHERE n.cluster_id IS NOT NULL          -- 游离节点豁免
  AND ( (n.book_id IS NOT NULL) <> (c.book_id IS NOT NULL) );  -- 锚类型不一致
```

A-3 写入路径据此立不变量：写节点/簇时拒绝「book 锚节点挂 project 锚簇」或反之。

---

## 六、关键语义说明（给 A-3/A-4/A-5 的实现基线）

1. **全景查询（A-3）**——项目镜头 = 成员书 live 节点 ∪ project 锚节点，减去本项目 override 的原节点：
   ```sql
   SELECT * FROM canvas_nodes
   WHERE is_deleted = 0
     AND (
       project_id = :pid
       OR book_id IN (SELECT book_id FROM project_books WHERE project_id = :pid)
     )
     AND id NOT IN (
       SELECT original_node_id FROM project_node_overrides WHERE project_id = :pid
     );
   ```
   派生副本（project 锚）经 `project_id = :pid` 自然纳入，无需额外 join。

2. **接地态推导（A-5，非存储）**——归纳节点是否「已接地」= 其来源书是否仍有**在册成员**：
   ```sql
   -- 某归纳节点的存活来源数；=0 → 未接地，<总来源数 → 部分缺失
   SELECT COUNT(*) FROM synthesis_sources s
   JOIN project_books pb ON pb.book_id = s.book_id AND pb.project_id = :pid
   WHERE s.synth_node_id = :nid;
   ```
   **故不设 `grounded` 列**——避免与成员变化产生漂移；移除/重加书、删/恢复书都由此式自动反映，天然可逆。

3. **移除书可逆（A-5）**——「从项目移除书」= `DELETE FROM project_books`。**不**级联清 `canvas_layout` / `project_node_overrides` / `synthesis_sources` → 重加书即恢复（引用节点回到全景、归纳节点重新接地、项目内坐标与覆写仍在）。

4. **边降级（A-5/A-3，G2）**——端点节点 `is_deleted=1` 时边**渲染层隐藏、不落库**；端点恢复边自动回显。仅用户主动删边写 `canvas_edges.is_deleted=1`。

---

## 七、向后兼容策略（AC3）

| 维度 | 兼容性 |
| -- | -- |
| 单书读路径 | book 锚节点/簇/边**保留 `book_id` 列**，现有 `WHERE book_id=?` 查询不变（仅需追加 `AND is_deleted=0`） |
| 坐标 | G4 分期：book 镜头继续读写老 `position_x/y/position_locked`，**单书画布零改、零搬运** |
| 新列默认 | `project_id NULL`、`is_deleted 0`、`derived_from_node_id NULL`——存量行升级后行为不变 |
| 删书行为变更 | `book_id→books CASCADE` 摘除 → 删书不再物理级联删画布；改由 A-5 app 层软删降级（**这是有意的行为变更**，须在 A-5 接管删书路径前后衔接好，避免出现「既不 CASCADE 又无 app 层接管」的空窗） |
| App 降级（回退义②） | schema_version 单调，**不支持降级到 v20 之前的 App 版本**；旧版仍可读 book 锚数据、project 功能不可见——可接受，写入 release note |

---

## 八、A-0 验收对照

- **AC1**（R1–R4 结论入库）✅ 见 BEV-168 正文。
- **AC2**（完整 vXX DDL 设计稿：建表/改表/索引/数据搬运/回退）✅ 本稿 §一~§五。
- **AC3**（向后兼容）✅ §七。

**A-2 开工顺序建议**：G5 事务实测（§四末）→ 三表重建（§二，全列核对）→ 新表+索引（§一/§三）→ 一致性校验（§五）→ 旧库/新库升级回归测试。

> 签字后 A-0 可置 Done，解锁 A-2。本稿为设计依据，A-2 落 db.ts 生产迁移时以此为准。
