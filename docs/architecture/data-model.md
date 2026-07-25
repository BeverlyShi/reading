# 数据库结构与 Rust 命令

> 最后核实：2026-07-25 · 依据：**v50 Agent V2 上下文与持久化基础**（BEV-362：10 张 `agent_` 前缀表构成上下文层——会话/消息/滚动摘要/任务/幂等操作日志/挂起决策/研究会话/研究状态/证据账本/终态；与 V1 `ai_conversations`+`chat_evidence` 完全隔离并存，不迁移不双写，退役交 BEV-366。**删会话显式按子→父顺序删除、不依赖 FK 级联**，四张无 conversation 外键的 task 侧表靠 task_id 子查询清理）。前序：**v48 画布公民统一迁移**（BEV-333：存量游离概念节点〔cluster_id IS NULL、非 content、未软删〕原位包壳为单卡簇 archetype='card' + 隐形单簇岛；坐标转移到岛行、project 镜头坐标优先取 canvas_layout；节点 position 归零、order_index=0；id 用 lower(hex(randomblob(16)))）+ **v49 岛归属铁律治愈**（island_id 只有顶层簇〔parent_cluster_id IS NULL〕持有——拖拽落子旧实现造成的「既有父又有岛」双重身份行一次洗净 island_id=NULL，空壳岛由 loadScope 的 deleteEmptyIslands 自愈；计划生成侧同步修正见 canvas.md ③）。**数据不变量新增**：canvas_clusters 满足 `island_id IS NOT NULL ⟹ parent_cluster_id IS NULL`（写侧由 canvasDragApplyPlan/formIslandFromNotes/createNoteIsland/createEmptyCluster 共同维护）。前序：空岛回收（deleteCluster 级联清空岛 + deleteEmptyIslands 加载自愈）；证据账本 session 级持久化迁移（v47）+ 树折叠态迁移（v46）

## 迁移

`src/services/db.ts` 中 `MIGRATIONS` 数组，**当前 v50**。只追加新条目，禁止改已有版本。WAL 模式 + 忙重试。

- **v43**：`cluster_merged_sources` 表（简单消息→簇关联，v35 来源聚类）
- **v44**：清理孤儿行（canvas_node_sources 悬空书册记录、cluster_merged_sources 悬空簇记录）；同步迁移 runner 事务化（BEGIN IMMEDIATE/COMMIT 包装无事务版本，防半迁移态）
- **v45**：`books.title` 污染修复（BEV-300 problem 4、BEV-303）——X/推文导入时正文整体被塞进 title（存量 2 本 title 长 1 万字），取首行 trim；超过 120 字截断。幂等。
- **v46**：`canvas_clusters.collapsed` 列（BEV-305 树形干支脉络）——折叠态 INTEGER NOT NULL DEFAULT 0，支撑岛内多级簇树形布局的展开/折叠交互；回填策略：**按 island_id 分组**（后代归其顶层祖先的岛；勿按 book/project 分组——那是画布镜头，一画布多岛）统计簇总数（含全部后代、排除软删），总数 >4 的岛把「有子簇的顶层簇」置 collapsed=1。
- **v47**：证据账本 session 级持久化（BEV-324 S6-①）——`chat_evidence`、`chat_evidence_conflicts` 两表，evidence 跨提问累积，session 边界 = 单书会话（以 book_id 为 key）；App 重启后从 DB 恢复，旧 E 编号可继续引用；questions 保持 per-query 重建不入库；clearConversation 清空即会话终结。
- **v48 / v49**：画布公民统一 + 岛归属铁律治愈（见本文件头部「最后核实」依据段）。
- **v50**：Agent V2 上下文与持久化基础（BEV-362）——10 张 `agent_` 前缀新表，全部纯 `CREATE TABLE`（migrate() 自动包单条事务，无需手写 BEGIN）。**与 V1 完全隔离并存**：`ai_conversations`（bookId 界）与 `chat_evidence` 继续服务 Agent V1，本迁移不迁移、不双写、不读取 V1 数据，旧表退役统一由 BEV-366 决定。设计要点：会话用独立 `conversationId`（不再拿 bookId 当会话边界）；每次研究用独立 `researchSessionId`（Q ID 不跨研究复用）；原始数据（messages/evidence）与模型派生数据（rolling_summaries）分表；指代索引内嵌 `agent_rolling_summaries.state` JSON，本阶段不单独建表。

  **删会话纪律（重要）**：`conversationStore.deleteConversation` **显式按「子 → 父」顺序删除，不依赖 FK 级联**——与 `canvasService` 同款理由（tauri-plugin-sql 池化连接下 `PRAGMA foreign_keys` 未必生效）。且 `agent_tasks`/`agent_operations`/`agent_pending_decisions`/`agent_terminal_states` 四表无 conversation 外键，只能靠 `task_id` 子查询定位清理，否则删会话后永久留孤儿。

## 现存表（按主题）

| 主题 | 表 |
|---|---|
| 书与阅读 | `books`、`reading_progress`（渐被取代）、`chapter_read_status`、`content_raw`、`translations`、`daily_reading_stats` |
| 语义分块/向量 | `sentences`、`chapter_chunks`、`paragraph_chunks`、`chunk_embeddings`（1024 维 float32 BLOB）、`cluster_embeddings` |
| 对话/账本（V1） | `ai_conversations`（对话历史，bookId 为会话界）、`chat_evidence`（会话账本证据，v47）、`chat_evidence_conflicts`（会话账本冲突，v47） |
| Agent V2 上下文层（v50，与 V1 隔离并存） | `agent_conversations`（会话，独立 conversationId）、`agent_messages`（原始消息）、`agent_rolling_summaries`（滚动摘要，state JSON 内嵌 referents 指代索引）、`agent_tasks`（FrozenTask）、`agent_operations`（幂等 operation log，recovery 依赖）、`agent_pending_decisions`、`agent_research_sessions`（独立 researchSessionId）、`agent_research_state`（per-question 过程态）、`agent_evidence`（Evidence Ledger）、`agent_terminal_states` |
| 画布 | `canvas_clusters`、`canvas_nodes`、`canvas_edges`（端点多态 node/cluster）、`canvas_islands`、`canvas_node_sources`、`canvas_layout` |
| 项目 | `projects`、`project_books`、`project_node_overrides`、`project_included_books`、`project_node_inclusions`、`synthesis_sources` |
| 其他 | `topics`、`transcript_segments`（转写）、`mm_book_status`（处理状态）、`settings` |

**已删除**（不要再引用）：V1/V2 脑图表（mind_map_*、mm_nodes、node_sentences）、全部 KG 表（kg_*、book_kg_*，BEV-265/v35 删）。

**废弃字段（BEV-297，停写不删列）**：`canvas_clusters.headline`/`loop_note`（结论改存 node.label、回环改存积木 loop）与 `canvas_nodes.slot`/`order_index`（AI 落卡不再写；整合重写仍用 order_index 排保留板块）。`canvas_clusters.archetype` 新增哨兵值 `'card'` = 统一卡片模型簇（零迁移，复用现有列）；`canvas_nodes.detail_json` 的 sections 每块带写入层分配的 `id`。

## Rust 命令（src-tauri/src/lib.rs，共 18 个）

| 类别 | 命令 |
|---|---|
| Keychain | `get_api_key` / `set_api_key`（provider: deepseek / siliconflow-proxy / dashscope） |
| 批量写 | `write_chapter_phase1`（3 表原子）、`write_chunk_embeddings_batch`、`write_cluster_embeddings_batch` |
| 向量检索 | `search_similar_chunks`、`search_similar_clusters`（cosine，Rust 侧计算） |
| 画布派生 | `fork_canvas_node` / `unfork_canvas_node` |
| 级联删除 | `delete_book_with_degrade`（书锚软删、project 锚产出存活）、`delete_topic_with_degrade`（硬删研究层，书回未分类） |
| 原子移动 | `move_book_to_topic`（BEV-298：books 更新 + 新旧项目成员同步，单事务；前端 `bookService.moveBookToTopic` 仅 invoke） |
| 抓取/转写 | `zhihu_fetch_run` / `zhihu_fetch_close`、`transcribe_media` / `transcribe_remote` / `write_transcript_cleanup` / `allow_media_file` |

## 前端 SQL vs Rust 的分界

前端（tauri-plugin-sql）：单表读写、简单聚合。走 Rust 的判据：**多表事务、向量/BLOB 编解码、Keychain/WebView 跨进程、破坏性级联、异步后台任务**。注意：tauri-plugin-sql 走连接池，前端手动 BEGIN/COMMIT 不可靠（见 canvasService 注记）——**新的跨表多步写一律做成 Rust 命令**（BEV-298 教训，先例 `move_book_to_topic`）。

## 设计原则

- 双锚多态（book_id XOR project_id，CHECK 约束）。
- 删除哲学：「内容随来源走，思考永远留下」——删书软删书锚画布行，项目锚研究产出不动。
- **无外键表维护**（BEV-244/v32）：`canvas_node_sources` 遵循画布层惯例不加 FK，由应用层级联清理孤儿行。`cluster_merged_sources`（v43）同样无 FK，删簇时前端 `canvasService` + 后端 Rust 命令均需显式清理（v44 一次性修复存量孤儿）。
- **空岛回收**（2026-07-07）：`canvas_islands` 无 FK 到簇，删簇不会自动清岛。`deleteCluster` 删簇后按 `island_id` 回查，该岛再无存活成员（`COUNT(island_id=? AND is_deleted=0)=0`）即连岛硬删——否则删掉岛里最后一张卡会剩「0 簇」空壳岛（重新提炼覆盖 / 手动删卡 / same_as 并入删候选皆走 deleteCluster）。存量老图 / 早期竞态遗留的空壳由 `deleteEmptyIslands(scope)` 在 `loadScope` 加载时自愈（落位判定中让路）。**注意口径**：岛↔簇从属只由 `cluster.island_id` 定义、与簇锚点无关（项目镜头下簇恒 book 锚、`project_id` 为 NULL），故 `deleteEmptyIslands` 子查询按 `island_id` 找成员、**不得**再按镜头列过滤簇。
