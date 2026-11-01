# 数据库结构文档

**数据库文件路径：**
```
/Users/shiboyang/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db
```

**数据库版本：** v52（共 52 次迁移，累加式演进，向后兼容）

> 本文档按 [src/services/db.ts](../src/services/db.ts) 的 `MIGRATIONS` 数组重新生成，反映的是**迁移全部执行完毕后的最终表结构**（而非某一次迁移单独新增的内容）。字段说明尽量结合迁移注释中的产品背景。如果本文档与 `db.ts` 不一致，以 `db.ts` 为准，并请更新本文档。

---

## 目录

- [一、系统表](#一系统表)
- [二、书籍基础模块](#二书籍基础模块)
- [三、语义分块与向量检索模块](#三语义分块与向量检索模块)
- [四、主题与内容统一层](#四主题与内容统一层)
- [五、视频音频转写模块](#五视频音频转写模块)
- [六、AI 对话 V1（书内问答）](#六ai-对话-v1书内问答)
- [七、画布核心模块](#七画布核心模块)
- [八、学习项目（多书综合）模块](#八学习项目多书综合模块)
- [九、节点去重模块](#九节点去重模块)
- [十、阅读统计](#十阅读统计)
- [十一、Agent V2 上下文与持久化](#十一agent-v2-上下文与持久化)
- [十二、已删除的历史表](#十二已删除的历史表)
- [十三、表关系总览](#十三表关系总览)
- [十四、字段说明补充](#十四字段说明补充)

---

## 一、系统表

### `schema_version`（数据库版本控制）

| 字段 | 类型 | 说明 |
|------|------|------|
| `version` | INTEGER | 当前数据库迁移版本号（唯一一行），每次结构升级后自动递增 |

**用途：** 应用每次启动（`getDb()` → `migrate()`）都会比对该值与代码里 `MIGRATIONS` 数组的最大版本号，按顺序执行尚未应用的迁移脚本。无事务标记（`BEGIN`）的迁移会被自动包一层 `BEGIN IMMEDIATE ... COMMIT`；v20/v30/v35 等历史迁移涉及表重建，内部自带事务。

---

## 二、书籍基础模块

### 1. `books`（书籍信息）

**含义：** 书架中每一本内容（书籍/文章/播客转写等）的基础信息，是全库核心主表，其余业务表基本都通过 `book_id` 关联。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID），全库主键 |
| `file_path` | TEXT | ✅ | 内容文件在本机的完整路径（同路径不可重复导入） |
| `title` | TEXT | ✅ | 标题；v45 修复过 X/推文导入时正文串入标题的历史脏数据（换行截断 + 超长截断） |
| `author` | TEXT | ✅ | 作者，默认空字符串 |
| `language` | TEXT | ✅ | 语言代码（如 `en`、`zh`），默认 `en` |
| `cover_data` | TEXT | ❌ | 封面图片数据（Base64），用于书架缩略图 |
| `format` | TEXT | ✅ | 内容格式：`epub` \| `pdf` \| `article`（网页/推文抓取）\| `transcript`（音视频转写） |
| `total_chars` | INTEGER | ❌ | 全文总字符数，后台异步统计 |
| `toc` | TEXT | ❌ | 目录结构，JSON |
| `created_at` | INTEGER | ✅ | 导入时间（毫秒时间戳） |
| `source_url` | TEXT | ❌ | v10 新增。来源页面 URL：`article` = 原文链接；`transcript`（播客）= 单集页链接，供转写重解析溯源 |
| `tags` | TEXT | ✅ | v10 新增。标签数组，JSON，默认 `'[]'` |
| `topic_id` | TEXT | ❌ | v10 新增。关联 `topics.id`，所属主题 |
| `ai_summary` | TEXT | ❌ | v10 新增。AI 生成的一句话摘要 |
| `topic_source` | TEXT | ✅ | v22 新增。归类来源：`ai`（自动归类）\| `user`（手动归类，AI 永不覆盖），默认 `ai` |
| `media_path` | TEXT | ❌ | v29 新增。原始音视频文件绝对路径（仅引用不复制进 App；移走文件不影响库内文本阅读） |
| `rel_path` | TEXT | ❌ | v109 新增（主题即文件夹）。原文文件相对 wiki 根的路径（PDF/EPUB 副本，或网页/转写稿的 `.md` 快照）；为空 = 还没落盘。v110 建了 `idx_books_rel_path` 索引 |
| `file_hash` | TEXT | ❌ | v109 新增。原文文件内容的 sha1，文件在 Finder 里被挪动时靠它认回是哪一本 |

---

### 2. `reading_progress`（阅读进度）

**含义：** 记录每本书的阅读位置，重新打开时从上次位置继续。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（主键，一书一条） |
| `cfi_position` | TEXT | ❌ | 当前阅读位置的点 CFI |
| `progress_percent` | REAL | ✅ | 阅读进度（0.0 ~ 1.0），默认 0 |
| `current_chapter` | TEXT | ❌ | 当前章节 href |
| `last_read_at` | INTEGER | ❌ | 最后阅读时间（毫秒时间戳） |

---

### 3. `translations`（翻译记录）

**含义：** 阅读时选中文字触发翻译的记录，同时支持收藏为闪卡。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `source_text` | TEXT | ✅ | 选中原文 |
| `target_text` | TEXT | ✅ | AI 翻译结果 |
| `context_sentence` | TEXT | ❌ | 选中文字所在完整句子（辅助翻译准确性） |
| `cfi_position` | TEXT | ❌ | 选中文字的 CFI 位置，用于高亮定位 |
| `highlight_type` | TEXT | ✅ | 高亮类型，默认 `translated` |
| `provider` | TEXT | ❌ | 翻译服务商 |
| `created_at` | INTEGER | ✅ | 翻译时间（毫秒时间戳） |
| `is_flashcard` | INTEGER | ✅ | 是否收藏为闪卡（0/1），默认 0 |

---

### 4. `settings`（应用设置）

**含义：** 键值对形式的全局应用设置。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `key` | TEXT | ✅ | 设置项名称（主键），如 `fontSize`、`theme`、`fontFamily` |
| `value` | TEXT | ✅ | 设置项的值（JSON） |

> **注意：** API Key 不存于此表，走 macOS Keychain。

---

## 三、语义分块与向量检索模块

用于支撑 RAG 语义检索（书内问答召回原文）。流程：全书切句 → 切块 → 向量化。

### 5. `sentences`（原文句子标注）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `chapter_href` | TEXT | ✅ | 所在章节 href |
| `ordinal` | INTEGER | ✅ | 章内顺序编号，用于排序 |
| `text` | TEXT | ✅ | 句子文本 |
| `cfi_range` | TEXT | ✅ | 该句在 EPUB 中的范围 CFI，用于精确高亮 |
| `created_at` | INTEGER | ✅ | 标注时间（毫秒时间戳） |
| `chunk_id` | TEXT | ❌ | v6 新增。关联 `chapter_chunks.id`，可为空（向后兼容旧数据） |
| `seq_in_chunk` | INTEGER | ❌ | v6 新增。句子在所属分块中的序号 |

---

### 6. `chapter_chunks`（章节块）

**含义：** 以章节为粒度的文本块；单章超过约 2 万字会拆分为多条（同 `chapter_href`，不同 `summary_order`）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `chapter_href` | TEXT | ✅ | 对应章节 href |
| `chapter_title` | TEXT | ❌ | 章节标题 |
| `char_count` | INTEGER | ✅ | 本块字符数，默认 0 |
| `cfi_start` / `cfi_end` | TEXT | ❌ | 本块起止 CFI |
| `summary_order` | INTEGER | ✅ | 同章节内多块的排序编号，默认 0 |
| `extraction_status` | TEXT | ✅ | `pending` \| `done` \| `error`，默认 `pending` |
| `created_at` / `updated_at` | INTEGER | ✅ | 创建/更新时间 |

---

### 7. `paragraph_chunks`（段落块）

**含义：** 章节块内部按 h2/h3 边界 + 1500 字长度边界细分的段落块，是 AI 分析与向量化的最小单元。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `chapter_chunk_id` | TEXT | ✅ | 关联 `chapter_chunks.id` |
| `text` | TEXT | ✅ | 段落文本 |
| `char_count` | INTEGER | ✅ | 字符数，默认 0 |
| `cfi_start` / `cfi_end` | TEXT | ❌ | 起止 CFI |
| `seq` | INTEGER | ✅ | 章节块内顺序编号，默认 0 |

---

### 8. `chunk_embeddings`（段落向量）

**含义：** v8 新增。每个 `paragraph_chunks` 对应一条向量，供检索问答召回原文。embedding 读写与余弦相似度计算全在 Rust 侧完成。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `chunk_id` | TEXT | ✅ | 主键，1:1 关联 `paragraph_chunks.id` |
| `book_id` | TEXT | ✅ | 反范式冗余，检索时只扫一本书的向量 |
| `embedding` | BLOB | ✅ | 小端 float32，1024 维 = 4096 字节 |
| `dim` | INTEGER | ✅ | 维度（1024），用于校验及未来换模型 |
| `model` | TEXT | ✅ | 向量模型名，如 `BAAI/bge-m3` |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 9. `chapter_read_status`（章节已读状态）

**含义：** 追踪各章节阅读时长，连续停留超过约 30 秒标记为「已读」，用于防剧透。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（联合主键之一） |
| `chapter_href` | TEXT | ✅ | 章节 href（联合主键之一） |
| `read_seconds` | INTEGER | ✅ | 累计阅读秒数，默认 0 |
| `is_read` | INTEGER | ✅ | 是否已读（0/1），默认 0 |
| `last_active_at` | INTEGER | ✅ | 最后活动时间（毫秒时间戳） |

---

### 10. `mm_book_status`（全书处理状态）

**含义：** 记录单本书的分块 / 向量化 / 轻量 AI 处理流水线进度，支持断点续跑。名字保留自已下线的旧脑图系统，目前承载语义分块与向量化状态。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（主键） |
| `phase1_done` | INTEGER | ✅ | 阶段一（切句）是否完成 |
| `phase2_done` | INTEGER | ✅ | 阶段二是否完成 |
| `phase2_progress` | TEXT | ❌ | 阶段二进度 JSON（如 `{"done":3,"total":12}`） |
| `last_error` | TEXT | ❌ | 最近一次处理失败信息 |
| `created_at` / `updated_at` | INTEGER | ✅ | 创建/更新时间 |
| `embedding_status` | TEXT | ❌ | v9 新增。向量化状态：完成/部分失败/无 key 跳过，默认 `pending` |
| `embedding_model` | TEXT | ❌ | v9 新增。使用的向量模型 |
| `lightweight_ai_done` | INTEGER | ✅ | v10 新增。轻量 AI 处理是否完成，默认 0 |
| `kg_done` | INTEGER | ✅ | v10 新增。知识图谱处理是否完成，默认 0（对应的 KG 功能已于 v35 整体下线，字段保留但不再消费） |
| `kg_progress` | TEXT | ✅ | v10 新增。KG 处理进度 JSON，默认 `'{}'` |

---

## 四、主题与内容统一层

v10 引入，把「书」抽象为可归入主题的内容单元。

### 11. `topics`（主题）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `name` | TEXT | ✅ | 主题名称（唯一） |
| `summary` | TEXT | ❌ | 主题摘要 |
| `created_at` / `updated_at` | INTEGER | ✅ | 创建/更新时间 |
| `source` | TEXT | ✅ | v22 新增。`ai`（自动聚类）\| `user`（手动创建），默认 `ai`。存量主题在 v22 迁移时被整体标记为 `user`（冻结保护，AI 不再挪动/解散） |

---

### 12. `content_raw`（原始全文缓存）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 主键，关联 `books.id` |
| `raw_text` | TEXT | ✅ | 全文纯文本缓存 |

---

## 五、视频音频转写模块

v29 引入，让「转写」成为一等内容类型；`books.format = 'transcript'` 的书对应本模块。

### 13. `transcript_segments`（转写分段）

**含义：** 逐句转写记录，是「点段跳播」的最小单位。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（联合主键之一） |
| `idx` | INTEGER | ✅ | 句序（联合主键之一） |
| `start_ms` / `end_ms` | INTEGER | ✅ | 起止时间戳（毫秒） |
| `text` | TEXT | ✅ | 原始转写文本 |
| `clean_text` | TEXT | ❌ | DeepSeek 清洗后的文本 |
| `paragraph` | INTEGER | ❌ | 所属时间块序号，用于按段落分组渲染 |
| `speaker_id` | INTEGER | ❌ | v33 新增。说话人编号；仅播客（阿里 paraformer-v2 异步识别，`diarization_enabled=true`）有值，本地文件实时转写链路无该信息，为 NULL |

删书时随 `books` 的 `ON DELETE CASCADE` 一并清空。

---

## 六、AI 对话 V1（书内问答）

以 `book_id` 为会话边界的旧版对话系统（与「十一、Agent V2」并存但互相独立，无迁移/双写）。

### 14. `ai_conversations`（对话消息）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id`（会话边界） |
| `role` | TEXT | ✅ | `user` \| `assistant` |
| `content` | TEXT | ✅ | 消息内容 |
| `created_at` | INTEGER | ✅ | 创建时间 |
| `citations` | TEXT | ❌ | v18 新增。AI 回复携带的引用来源 JSON（`[段落 N] → cfi + 原文`），支持原文跳转 |

---

### 15. `chat_evidence`（证据账本）/ `chat_evidence_conflicts`（证据冲突）

**含义：** v47 新增。把书内问答的 Evidence Ledger（证据/冲突/编号）落库，跨提问累积，App 重启后可恢复、旧编号可复用；会话边界 = 单书（`conversation_book_id`），清空对话即终结。

`chat_evidence`：

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `conversation_book_id` | TEXT | ✅ | 会话所属书籍 id（联合主键之一） |
| `e_id` | INTEGER | ✅ | 证据编号（联合主键之一，会话内递增） |
| `chunk_id` | TEXT | ✅ | 来源 `paragraph_chunks.id` |
| `source_index` | INTEGER | ✅ | 引用来源序号 |
| `quote` | TEXT | ✅ | 引文原文 |
| `supports` | TEXT | ✅ | 该证据支持的论断文本 |
| `evidence_book_id` | TEXT | ❌ | 证据实际所属书（跨书问答场景可能不同于会话书） |
| `book_title` / `chapter_title` | TEXT | ❌ | 冗余展示字段 |
| `cfi_start` / `cfi_end` | TEXT | ✅ | 引文范围 CFI，默认空字符串 |
| `created_at` | INTEGER | ✅ | 创建时间 |

`chat_evidence_conflicts`：

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `conversation_book_id` | TEXT | ✅ | 会话所属书籍 id（联合主键之一） |
| `a` / `b` | INTEGER | ✅ | 互相冲突的两条证据编号（联合主键） |
| `note` | TEXT | ❌ | 冲突说明 |

---

## 七、画布核心模块

v15 引入「对话驱动画布」：用户在 AI 对话中提炼的逻辑图块，独立于已下线的自动知识图谱（KG，见十二）。v20 起画布锚点从「仅书」扩展为「书或项目」多态锚定（`book_id` / `project_id` 二选一，`CHECK` 约束恰好一个非空）。v48 起画布统一为「岛 > 簇 > 卡」三层结构公民，游离节点也被包装为隐形单簇岛。

### 16. `canvas_islands`（岛）

**含义：** v36 新增。簇之上的单层分组（不嵌套），用于把画布上的多个簇归纳为一组可视区域。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `book_id` / `project_id` | TEXT | ❌ | 二选一锚点（`CHECK` 恰好一个非空） |
| `title` | TEXT | ✅ | 岛标题，默认空字符串 |
| `position_x` / `position_y` | REAL | ✅ | 岛在画布上的坐标，默认 0 |
| `position_locked` | INTEGER | ✅ | 位置是否锁定，默认 0 |
| `created_at` | INTEGER | ✅ | 创建时间 |
| `title_locked` | INTEGER | ✅ | v37 新增。0 = 自动名（可被自动逻辑覆盖）；1 = 用户改过名，自动逻辑永不覆盖 |

---

### 17. `canvas_clusters`（簇 / 结论卡容器）

**含义：** 每次 AI 回复提炼出一个簇（原型叫「聚合簇」），现已发展为「结论卡」的容器，可挂在岛下、可自我嵌套（多级簇树）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `book_id` / `project_id` | TEXT | ❌ | 二选一锚点（`CHECK` 恰好一个非空），v20 引入多态锚定 |
| `source_message_id` | TEXT | ❌ | 来源 AI 消息 id（= `ai_conversations.id`） |
| `source_quote` | TEXT | ❌ | 来源 AI 回复原文（截断至 500 字） |
| `title` | TEXT | ❌ | 簇标题/主题（v19 新增，AI 提炼填或用户手填） |
| `cluster_source` | TEXT | ✅ | `ai` \| `user`，默认 `ai`（v19 新增） |
| `position_x` / `position_y` | REAL | ✅ | 簇坐标，默认 0 |
| `position_locked` | INTEGER | ✅ | 位置是否锁定，默认 0 |
| `is_deleted` | INTEGER | ✅ | 软删除标记，默认 0（v20 新增） |
| `created_at` | INTEGER | ✅ | 创建时间 |
| `source_book_id` | TEXT | ❌ | v28 新增。记录「这次提炼来自哪本书」，与锚点正交（即使锚为 project，跨书合并卡副卡也能显示来源书） |
| `parent_cluster_id` | TEXT | ❌ | v34 新增。自引用父簇 id，构成多级簇树；NULL = 一级簇（不加 FK，父簇被删时子簇由应用层兜底重挂） |
| `island_id` | TEXT | ❌ | v36 新增。所属岛；仅顶层簇（`parent_cluster_id IS NULL`）持有该值，v49 修复过「子簇误持有 island_id」的历史脏数据 |
| `headline` | TEXT | ❌ | v38 新增。结论卡一句话结论 |
| `archetype` | TEXT | ❌ | v38 新增。结论卡版式类型：`card`（v48 起统一哨兵，画布只走单一卡片渲染，具体内容结构见 `detail_json`）/ 历史上还出现过 `chain`、`points`、`contrast`、`metric`、`unit`、`hierarchy`、`problem_solution` 等版式值；NULL = 旧图簇（无结论卡） |
| `card_expanded` | INTEGER | ✅ | v39 新增。岛模式下卡片折叠态：0 = 折叠仅显结论，1 = 展开；默认 0 |
| `loop_note` | TEXT | ❌ | v41 新增。`chain` 版式卡片的回环说明（循环因果） |
| `user_edited` | INTEGER | ✅ | v42 新增。`headline`/`title` 是否被用户编辑过，默认 0；`same_as` 整合重写据此保护用户改动 |
| `sort_key` | REAL | ❌ | v42 新增。岛内显式排序权重；NULL 时回退按 `created_at` 排序 |
| `collapsed` | INTEGER | ✅ | v46 新增。簇树折叠态，1 = 隐藏子树，默认 0 |

---

### 18. `canvas_nodes`（节点 / 结论卡要点）

**含义：** 簇内的核心命题/要点节点；`node_type = 'content'` 时表示「内容节点」（双击可打开对应书）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `book_id` / `project_id` | TEXT | ❌ | 二选一锚点（`CHECK` 恰好一个非空） |
| `cluster_id` | TEXT | ❌ | 关联 `canvas_clusters.id`，`ON DELETE CASCADE` |
| `label` | TEXT | ✅ | 节点显示文字 |
| `detail_json` | TEXT | ❌ | v17 新增。结构化分区 `{ role, summary, sections[] }`，JSON；旧行为 NULL 时渲染层回退小标签 |
| `node_source` | TEXT | ✅ | `ai` \| `user`，默认 `ai`（v19 新增） |
| `position_x` / `position_y` | REAL | ✅ | 节点相对于簇的坐标偏移，默认 0 |
| `position_locked` | INTEGER | ✅ | 位置是否锁定，默认 0 |
| `is_deleted` | INTEGER | ✅ | 软删除标记，默认 0（v20 新增） |
| `derived_from_node_id` | TEXT | ❌ | v20 新增。若本节点是另一节点的派生副本（如跨书归纳/迁移产生），记录源节点 id；用户/AI 原生新建节点为 NULL |
| `created_at` | INTEGER | ✅ | 创建时间 |
| `node_type` | TEXT | ✅ | v24 新增。`concept`（默认，概念/知识节点）\| `content`（内容节点，指向一本书） |
| `content_book_id` | TEXT | ❌ | v24 新增。仅 `node_type='content'` 时有值，指向 `books.id` |
| `birth_batch_id` | TEXT | ❌ | v26 新增。节点「出生批次」= 所属簇 id（回填自 `cluster_id`），独立于簇容器记录提炼批次身份 |
| `merge_group_id` | TEXT | ❌ | v26 新增。软合并组 id；同组节点渲染为一张卡，NULL = 独立未合并 |
| `merge_is_primary` | INTEGER | ✅ | v26 新增。合并组内的「代表」标记（组内恰一张为 1），默认 0 |
| `slot` | TEXT | ❌ | v38 新增。要点在结论卡版式中的槽位 |
| `order_index` | INTEGER | ❌ | v38 新增。卡内阅读顺序 |

---

### 19. `canvas_edges`（连线）

**含义：** 簇内关系（`edge_source='batch'`）或跨簇手动连线（`edge_source='user'`）；端点可指向节点或簇（`source_kind`/`target_kind` 多态）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `book_id` / `project_id` | TEXT | ❌ | 二选一锚点（`CHECK` 恰好一个非空） |
| `source_node_id` / `target_node_id` | TEXT | ✅ | 端点 id（节点或簇，视 `*_kind`） |
| `source_kind` / `target_kind` | TEXT | ✅ | `node` \| `cluster`，默认 `node` |
| `relationship_label` | TEXT | ❌ | 关系中文短描述（如「导致」「组成」「对比」「支撑」） |
| `relationship_type` | TEXT | ❌ | 关系类型：`caused_by` \| `composed_of` \| `contrasts_with` \| `supports` |
| `evidence_quote` | TEXT | ❌ | 书中原文证据（仅手动连线经 RAG 找到证据时填） |
| `edge_source` | TEXT | ✅ | `batch`（簇内自动生成）\| `user`（手动连线），默认 `batch` |
| `is_deleted` | INTEGER | ✅ | 软删除标记，默认 0（v20 新增） |
| `created_at` | INTEGER | ✅ | 创建时间 |
| `source_handle` / `target_handle` | TEXT | ❌ | v31 新增。两端贴合节点的具体边（`top`/`right`/`bottom`/`left`），使 A→B 与 B→A 表现不同、随节点移动稳定保留；NULL 时渲染层回退 React Flow 默认把手 |

---

### 20. `canvas_node_sources`（节点来源出处）

**含义：** v32 新增。记录画布节点回溯到的原文来源（引文 + CFI），支撑「看原文」卡片与跳转原书。转写来源无 CFI，跳转走时间码。不加外键（软删 + 应用层维护完整性）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `node_id` | TEXT | ✅ | 关联 `canvas_nodes.id`（联合主键之一） |
| `book_id` | TEXT | ✅ | 来源书籍 id |
| `quote` | TEXT | ✅ | 引文原文，默认空字符串 |
| `cfi` | TEXT | ❌ | EPUB CFI（转写来源为空） |
| `seq` | INTEGER | ✅ | 同一节点多条来源的排序（联合主键之一），默认 0 |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 21. `cluster_embeddings`（簇向量）

**含义：** v42 新增，支撑落位「召回 → 精判」两阶段与 `same_as` 相似簇整合重写。格式沿用 `chunk_embeddings`/已下线的 `kg_node_embeddings` 口径。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `cluster_id` | TEXT | ✅ | 主键，1:1 关联 `canvas_clusters.id`，`ON DELETE CASCADE` |
| `embedding` | BLOB | ✅ | 小端 float32 向量 |
| `dim` | INTEGER | ✅ | 向量维度 |
| `model` | TEXT | ✅ | 向量模型名 |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 22. `cluster_merged_sources`（簇合并来源追溯）

**含义：** v42 新增。`same_as` 整合重写把候选簇并入目标簇后会删除候选簇壳，本表把候选簇的来源消息转记到目标簇名下，避免「总结边界」（`since_last`）因候选簇消失而回退、导致重复总结。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `cluster_id` | TEXT | ✅ | 目标簇 id（联合主键之一） |
| `message_id` | TEXT | ✅ | 被合并候选簇的来源消息 id（联合主键之一） |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

## 八、学习项目（多书综合）模块

v20 引入「学习项目」概念：把画布从「单书」升级为可跨多本书综合的项目视图。

### 23. `projects`（学习项目）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `name` | TEXT | ✅ | 项目名称 |
| `source_topic_id` | TEXT | ❌ | 若由某个主题升级而来，记录源主题 id |
| `created_at` / `updated_at` | INTEGER | ✅ | 创建/更新时间 |
| `is_deleted` | INTEGER | ✅ | v21 新增。软删除标记（解散项目），默认 0；`idx_projects_topic_live` 部分唯一索引仅约束「活着」的项目，解散后同主题可再次升级 |

---

### 24. `project_books`（项目成员书）

**含义：** 记录哪些书是项目的「live 成员」。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `project_id` | TEXT | ✅ | 关联 `projects.id`（联合主键之一） |
| `book_id` | TEXT | ✅ | 关联 `books.id`（联合主键之一） |
| `added_at` | INTEGER | ✅ | 加入时间 |

---

### 25. `project_included_books`（项目「已并入」成员书，向后兼容层）

**含义：** v30 新增。书/主题节点分离改造后，成员书的提炼节点默认锚定回该书本身，本表用于向后兼容存量项目——被记录的成员书，其节点在项目全景视图下仍按旧「project 坐标」渲染（不出现空画布）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `project_id` | TEXT | ✅ | 关联 `projects.id`（联合主键之一） |
| `book_id` | TEXT | ✅ | 关联 `books.id`（联合主键之一） |
| `added_at` | INTEGER | ✅ | 加入时间 |

---

### 26. `project_node_inclusions`（全景「策展纳入」集）

**含义：** v23 新增。项目全景视图从「成员书全量倒入」改为「用户策展」：成员书的节点/簇只有被显式纳入本表才进全景（项目锚的归纳/手建节点不受此限制，恒显示）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `project_id` | TEXT | ✅ | 关联 `projects.id`（联合主键之一） |
| `book_id` | TEXT | ✅ | 目标所属书籍 |
| `target_kind` | TEXT | ✅ | `node` \| `cluster`（联合主键之一） |
| `target_id` | TEXT | ✅ | 目标节点/簇 id（联合主键之一） |
| `added_at` | INTEGER | ✅ | 纳入时间 |

---

### 27. `project_node_overrides`（项目内节点覆写）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `project_id` | TEXT | ✅ | 关联 `projects.id`（联合主键之一） |
| `original_node_id` | TEXT | ✅ | 被覆写的原节点 id（联合主键之一） |
| `kind` | TEXT | ✅ | 覆写类型 |
| `replacement_node_id` | TEXT | ❌ | 替换后的节点 id |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 28. `synthesis_sources`（归纳来源）

**含义：** 记录一个「归纳节点」（跨书综合提炼出的节点）由哪些书的内容归纳而来。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `synth_node_id` | TEXT | ✅ | 归纳节点 id（联合主键之一） |
| `book_id` | TEXT | ✅ | 来源书籍 id（联合主键之一） |

---

### 29. `canvas_layout`（范围化坐标）

**含义：** 同一个节点/簇在不同「镜头」（单书画布 / 项目全景画布）下可以有不同坐标，本表按 `scope` 存储。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `scope_kind` | TEXT | ✅ | `book` \| `project`（联合主键之一） |
| `scope_id` | TEXT | ✅ | 对应书/项目 id（联合主键之一） |
| `target_kind` | TEXT | ✅ | `node` \| `cluster`（联合主键之一） |
| `target_id` | TEXT | ✅ | 目标节点/簇 id（联合主键之一） |
| `x` / `y` | REAL | ✅ | 该镜头下的坐标 |
| `locked` | INTEGER | ✅ | 位置是否锁定，默认 0 |

---

## 九、节点去重模块

v26/v27 引入的节点去重数据地基（BEV-200 系列）；对应画布三表的 `birth_batch_id`/`merge_group_id`/`merge_is_primary` 字段（见七、画布核心模块）。

### 30. `canvas_merge_suggestions`（去重建议）

**含义：** 去重引擎判定结果落此表，作为「写入建议」→「读取+渲染确认面/角标/可撤销提示」的数据契约。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `book_id` / `project_id` | TEXT | ❌ | 二选一锚点（`CHECK` 恰好一个非空） |
| `existing_node_id` | TEXT | ✅ | 已存在的（主）节点 id |
| `new_node_id` | TEXT | ✅ | 新提炼出、疑似重复的节点 id |
| `verdict` | TEXT | ✅ | 判定结果：`duplicate`（重复）\| `facet`（同主题不同侧面） |
| `action` | TEXT | ✅ | `auto_merged`（静默已合，记录供撤销）\| `confirm_merge`（待确认合并，别名）\| `mark`（待标记侧面） |
| `status` | TEXT | ✅ | `pending`（待处理）\| `applied`（已应用）\| `dismissed`（用户否决），默认 `pending` |
| `merge_group_id` | TEXT | ❌ | 应用后对应的合并组 id |
| `dup_blocks` | TEXT | ❌ | JSON 数组：副卡中与主卡重复的积木下标，供「重复收起」 |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

## 十、阅读统计

### 31. `daily_reading_stats`（每日阅读时长）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `day` | TEXT | ✅ | 主键，本地日期 `YYYY-MM-DD` |
| `active_seconds` | INTEGER | ✅ | 当日累计阅读秒数（跨所有书聚合），默认 0 |
| `updated_at` | INTEGER | ✅ | 最后更新时间 |

---

## 十一、Agent V2 上下文与持久化

v50 一次性新增的 10 张 `agent_` 前缀表，是 Agent V2（对话/研究智能体）的上下文持久化层，与「六、AI 对话 V1」（`ai_conversations` / `chat_evidence*`）**完全隔离并存**，不迁移、不双写、不互相读取。设计要点：会话用独立 `conversationId`（不再以 `book_id` 为会话边界）；每次研究任务用独立 `researchSessionId`；原始数据（消息/证据）与派生数据（滚动摘要）分表存储；指代消解索引内嵌在滚动摘要的 `state` JSON 中，暂不单独建表。

### 32. `agent_conversations`（会话边界）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 会话 id（conversationId），主键 |
| `scope_kind` | TEXT | ❌ | 会话来源锚：`book` \| `topic` \| `project` \| NULL（仅记录来源，非会话主键） |
| `scope_id` | TEXT | ❌ | 对应锚点 id |
| `created_at` / `updated_at` | INTEGER | ✅ | 创建/更新时间 |

---

### 33. `agent_messages`（原始会话消息）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符 |
| `conversation_id` | TEXT | ✅ | 关联 `agent_conversations.id`，`ON DELETE CASCADE` |
| `role` | TEXT | ✅ | `user` \| `assistant` |
| `content` | TEXT | ✅ | 消息内容 |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 34. `agent_rolling_summaries`（滚动摘要 + 指代索引）

**含义：** 模型派生的会话滚动摘要，`state` 内嵌指代消解所需的 referents 索引，作为一行原子更新。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `conversation_id` | TEXT | ✅ | 主键，关联 `agent_conversations.id`，`ON DELETE CASCADE` |
| `version` | INTEGER | ✅ | 摘要版本号，默认 0 |
| `summary_schema_version` | INTEGER | ✅ | 摘要结构 schema 版本 |
| `summarizer_version` | TEXT | ✅ | 生成该摘要的模型/算法版本 |
| `status` | TEXT | ✅ | `current` \| `stale` \| `rebuilding` \| `failed`，默认 `current` |
| `covered_through_message_id` | TEXT | ✅ | 摘要已覆盖到的最后一条消息 id，默认空字符串 |
| `source_hash` | TEXT | ✅ | 源消息内容哈希，用于判断是否需要重建，默认空字符串 |
| `state` | TEXT | ✅ | JSON `RollingSummaryState`（含指代索引），默认 `'{}'` |
| `updated_at` | INTEGER | ✅ | 更新时间 |

---

### 35. `agent_tasks`（当前任务）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `task_id` | TEXT | ✅ | 主键 |
| `run_id` | TEXT | ✅ | 本次执行运行 id |
| `conversation_id` | TEXT | ✅ | 所属会话 |
| `request` | TEXT | ✅ | JSON `AgentRequest`（用户原始请求） |
| `contract` | TEXT | ✅ | JSON `TaskContract`（冻结后的任务契约，FrozenTask） |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 36. `agent_operations`（幂等操作日志）

**含义：** 支撑 `recovery.ts` 崩溃恢复重放。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `operation_id` | TEXT | ✅ | 主键 |
| `idempotency_key` | TEXT | ✅ | 幂等键 |
| `task_id` | TEXT | ✅ | 所属任务 |
| `run_id` | TEXT | ✅ | 所属运行 |
| `phase` | TEXT | ✅ | 操作所处阶段 |
| `status` | TEXT | ✅ | `running` \| `completed` |
| `attempt` | INTEGER | ✅ | 重试次数，默认 0 |
| `result` | TEXT | ❌ | JSON，`completed` 时有值 |
| `updated_at` | INTEGER | ✅ | 更新时间 |

---

### 37. `agent_pending_decisions`（挂起决策）

**含义：** 需要用户澄清或触发限制策略时的挂起状态。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 主键 |
| `task_id` | TEXT | ✅ | 所属任务 |
| `payload` | TEXT | ✅ | JSON `PendingDecision`（`clarify` / `restricted` 等） |
| `resolved_at` | INTEGER | ❌ | 决策解决时间，未解决为 NULL |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 38. `agent_research_sessions`（研究会话）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `research_session_id` | TEXT | ✅ | 主键（researchSessionId） |
| `task_id` | TEXT | ✅ | 所属任务 |
| `conversation_id` | TEXT | ✅ | 关联 `agent_conversations.id`，`ON DELETE CASCADE` |
| `status` | TEXT | ✅ | `active` \| `complete` \| `blocked` \| `cancelled`，默认 `active` |
| `created_at` / `updated_at` | INTEGER | ✅ | 创建/更新时间 |

---

### 39. `agent_research_state`（研究状态与工具结果）

**含义：** 按问题（question）粒度记录研究进展。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `research_session_id` | TEXT | ✅ | 关联 `agent_research_sessions.research_session_id`，`ON DELETE CASCADE`（联合主键之一） |
| `question_id` | TEXT | ✅ | 问题 id（联合主键之一，不跨研究会话复用） |
| `status` | TEXT | ✅ | `pending` \| `in_progress` \| `resolved` \| `blocked`，默认 `pending` |
| `attempt_history` | TEXT | ✅ | JSON 数组，尝试历史，默认 `'[]'` |
| `normalized_result` | TEXT | ❌ | 归一化后的结果 |
| `evidence_ids` | TEXT | ✅ | JSON 数组，关联的 `agent_evidence.id` 列表，默认 `'[]'` |
| `updated_at` | INTEGER | ✅ | 更新时间 |

---

### 40. `agent_evidence`（Evidence Ledger）

**含义：** 研究流程中已接受并登记的证据（书内或网络来源）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 主键 |
| `research_session_id` | TEXT | ❌ | 关联 `agent_research_sessions.research_session_id`，`ON DELETE CASCADE` |
| `conversation_id` | TEXT | ❌ | 关联 `agent_conversations.id`，`ON DELETE CASCADE` |
| `question_id` | TEXT | ✅ | 所属问题 id |
| `source_type` | TEXT | ✅ | `book` \| `web` |
| `relation` | TEXT | ✅ | 与所答问题的关系：`supports` \| `contradicts` |
| `payload` | TEXT | ✅ | JSON `Evidence`（完整证据内容） |
| `created_at` | INTEGER | ✅ | 创建时间 |

---

### 41. `agent_terminal_states`（冻结终态）

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `task_id` | TEXT | ✅ | 主键 |
| `payload` | TEXT | ✅ | JSON `AgentTerminalState` |
| `completed_at` | INTEGER | ✅ | 完成时间 |

---

## 十二、已删除的历史表

以下表曾在数据库中存在，因产品下线或架构重构已被物理删除（`DROP TABLE`），**当前版本 v52 中不再存在**，仅作历史存档：

| 表名 | 引入版本 | 删除版本 | 说明 |
|------|:----:|:----:|------|
| `mind_map_nodes` | v2 | v7 | V1 脑图节点表，被 v5 的 `mm_nodes` 取代后停止写入，v7 物理删除 |
| `mind_map_meta` | v2 | v7 | V1 脑图元数据表，被 v5 的 `mm_book_status` 取代 |
| `mind_map_pending_batches` | v2 | v7 | V1 脑图待处理批次表，被 v6 的 `chapter_chunks.extraction_status` 取代 |
| `mm_nodes` | v5 | v25 | V2 脑图节点表；BEV-193 决策整体下线脑图功能，画布成为唯一知识可视化载体，数据不迁移 |
| `node_sentences` | v5 | v25 | V2 脑图节点与句子关联表，随 `mm_nodes` 一并下线 |
| `kg_nodes` | v11 | v35 | 跨书主题知识图谱节点表，零生产引用后删除 |
| `kg_node_sources` | v11 | v35 | 跨书知识图谱节点来源表 |
| `kg_relations` | v11 | v35 | 跨书主题知识图谱关系表 |
| `kg_relation_sources` | v11 | v35 | 跨书知识图谱关系来源表 |
| `kg_node_embeddings` | v12 | v35 | 跨书 KG 节点向量表 |
| `book_kg_nodes` | v13 | v35 | 单书知识图谱节点表 |
| `book_kg_edges` | v13 | v35 | 单书知识图谱边表 |
| `book_kg_meta` | v13 | v35 | 单书知识图谱处理状态表 |

> 跨书 KG（`kg_*`）与单书 KG（`book_kg_*`）都是脑图功能（BEV-193 下线）配套的自动知识图谱能力，与「七、画布核心模块」的 `canvas_*` 系列是完全不同的两套系统——后者是用户在 AI 对话中手动/半自动提炼的图块，一直保留至今。

---

## 十三、表关系总览

```
books (核心主表)
│
├── reading_progress          每本书一条阅读进度
├── translations              每次翻译一条记录
│
├── content_raw               全文纯文本缓存（1:1）
├── mm_book_status             AI 处理/向量化状态（1:1）
├── chapter_read_status         每章节已读状态
│
├── chapter_chunks             每章节的文本块
│   └── paragraph_chunks       章节块内的段落块
│       └── chunk_embeddings   段落块向量（1:1）
│
├── sentences                  每章节的句子标注
│   └── (chunk_id) ──────────→ chapter_chunks
│
├── transcript_segments        音视频转写分段（format='transcript'）
│
├── ai_conversations            V1 书内问答消息
│   └── chat_evidence / chat_evidence_conflicts   问答证据账本（以 book_id 为会话边界）
│
├── canvas_islands ─┐
│                   ├─ canvas_clusters（自引用 parent_cluster_id，构成簇树）
│                   │     ├─ canvas_nodes（cluster_id 关联）
│                   │     │     ├─ canvas_node_sources   节点来源出处
│                   │     │     └─ canvas_merge_suggestions（去重建议）
│                   │     ├─ cluster_embeddings          簇向量（1:1）
│                   │     └─ cluster_merged_sources       簇合并来源追溯
│                   └─ canvas_edges（连接节点或簇，source_kind/target_kind 多态）
│
├── topics                     主题（source='ai'/'user'）
│   └── (topic_id) ←────────── books
│
└── projects                    学习项目（跨书综合）
      ├── project_books                     项目成员书
      ├── project_included_books            成员书「已并入」向后兼容标记
      ├── project_node_inclusions           全景「策展纳入」集
      ├── project_node_overrides            项目内节点覆写
      ├── synthesis_sources                 归纳节点来源书
      └── canvas_layout                     跨镜头（book/project）范围化坐标

canvas_clusters / canvas_nodes / canvas_edges / canvas_islands / canvas_merge_suggestions
  的锚点均为 book_id / project_id 二选一多态（CHECK 恰好一个非空），
  同一份内容在「单书画布」与「项目全景画布」两种镜头下可并存。

agent_conversations（独立会话体系，与 ai_conversations 不互通）
├── agent_messages                 原始消息
├── agent_rolling_summaries        滚动摘要 + 指代索引（1:1）
├── agent_research_sessions        研究会话
│   ├── agent_research_state       按问题记录研究进展
│   └── agent_evidence             研究证据（book/web）
agent_tasks ── agent_operations（幂等日志） / agent_pending_decisions（挂起决策）
             └── agent_terminal_states（冻结终态）
```

---

## 十四、字段说明补充

### 时间字段约定

所有 `created_at`、`updated_at`、`last_read_at`、`last_active_at`、`completed_at`、`resolved_at` 均为 **Unix 时间戳（毫秒级整数）**，例如 `1716800000000`。可在 TablePlus 中通过「Format as Date」功能转为可读时间。`daily_reading_stats.day` 例外，是本地日期字符串 `YYYY-MM-DD`。

### 软删除约定

系统广泛采用**软删除**（`is_deleted = 1`）而非物理删除，覆盖 `canvas_clusters`、`canvas_nodes`、`canvas_edges`、`projects` 等表。查询时需加 `WHERE is_deleted = 0` 过滤。好处：数据可恢复，且不破坏关联完整性。少数表（如已下线的 `kg_*`、`mm_nodes` 系列）走过物理删除，见「十二、已删除的历史表」。

### 锚点多态约定（book_id / project_id）

`canvas_clusters`、`canvas_nodes`、`canvas_edges`、`canvas_islands`、`canvas_merge_suggestions` 均使用 `CHECK ( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )` 约束「恰好一个锚点非空」：锚 `book_id` = 挂在某本书的单书画布；锚 `project_id` = 挂在某个学习项目的全景画布。这是 v20 引入的核心设计，之后新表（v36 岛、v27 去重建议）均沿用同一纪律。

### CFI 格式说明

- **点 CFI（Point CFI）：** 表示文档中的一个精确位置点，如 `epubcfi(/6/4[chap01]!/4/2:0)`，用于跳转导航。
- **范围 CFI（Range CFI）：** 含逗号分隔符，表示一段文字的起止范围，如 `epubcfi(/6/4!/4/2:0,/4/2:42)`，用于精确高亮选中区域。

`sentences.cfi_range`、`canvas_node_sources.cfi` 存储范围/点 CFI；`reading_progress.cfi_position` 存储点 CFI。转写内容（`transcript_segments`）无 CFI，用 `start_ms`/`end_ms` 时间码定位。

### `node_source` / `cluster_source` 字段

| 值 | 含义 |
|----|------|
| `ai` | 由 AI 自动生成 |
| `user` | 用户手动创建或编辑过 |

`node_source = 'user'` 的节点会被去重/重新提炼流程优先保护，不会被静默覆盖或合并。

### 迁移实现约定（供后续排查参考）

- 迁移号一般严格递增；但历史上出现过两次特殊情况需要注意：
  - v18/v19 撞号：合并分支时按规矩「已发布迁移不改号，未发布的顺延」，故 v19 的注释中说明了原为 v18 的历史。
  - v40 被跳过：一次线下事故（2026-07-01）里，某分支曾把 `schema_version` 推进到 40 后又回滚了表结构但未回退版本号，导致开发库里 `version=40` 已被污染占用；后续迁移直接从 v41 开始，避免复用该版本号被迁移器跳过。
- v20 / v30 / v35 三次迁移涉及表重建或跨表批量迁移，内部自带显式事务（`PRAGMA foreign_keys = OFF` + `BEGIN...COMMIT`），`migrate()` 对含 `BEGIN` 的迁移脚本不会再包一层事务。
