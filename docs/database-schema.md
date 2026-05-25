# 数据库结构文档

**数据库文件路径：**
```
/Users/shiboyang/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db
```

**数据库版本：** v6（共 6 次迁移，向后兼容）

---

## 目录

- [一、系统表](#一系统表)
- [二、书籍基础模块](#二书籍基础模块)
  - [books（书籍信息）](#1-books书籍信息)
  - [reading_progress（阅读进度）](#2-reading_progress阅读进度)
  - [translations（翻译记录）](#3-translations翻译记录)
  - [settings（应用设置）](#4-settings应用设置)
- [三、脑图模块（当前版本 v5/v6）](#三脑图模块当前版本-v5v6)
  - [sentences（原文句子标注）](#5-sentences原文句子标注)
  - [mm_nodes（脑图节点）](#6-mm_nodes脑图节点)
  - [node_sentences（节点与句子关联）](#7-node_sentences节点与句子关联)
  - [chapter_read_status（章节已读状态）](#8-chapter_read_status章节已读状态)
  - [mm_book_status（全书处理状态）](#9-mm_book_status全书处理状态)
- [四、语义分块模块（v6）](#四语义分块模块-v6)
  - [chapter_chunks（章节块）](#10-chapter_chunks章节块)
  - [paragraph_chunks（段落块）](#11-paragraph_chunks段落块)
- [五、旧版脑图表（已废弃，v2 遗留）](#五旧版脑图表已废弃v2-遗留)
  - [mind_map_nodes（旧版节点）](#12-mind_map_nodes旧版节点)
  - [mind_map_meta（旧版元数据）](#13-mind_map_meta旧版元数据)
  - [mind_map_pending_batches（旧版待处理批次）](#14-mind_map_pending_batches旧版待处理批次)
- [六、表关系总览](#六表关系总览)
- [七、字段说明补充](#七字段说明补充)

---

## 一、系统表

### `schema_version`（数据库版本控制）

| 字段 | 类型 | 说明 |
|------|------|------|
| `version` | INTEGER | 当前数据库迁移版本号，每次结构升级后自动递增 |

**用途：** 每次应用启动时自动检查版本，按需执行新的迁移脚本，确保数据库结构与代码同步。

---

## 二、书籍基础模块

### 1. `books`（书籍信息）

**含义：** 存储书架中每一本书的基本信息，是整个数据库的核心主表，其他所有表都通过 `book_id` 与它关联。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 书籍唯一标识符（UUID），全库主键 |
| `file_path` | TEXT | ✅ | EPUB 文件在本机的完整路径，同一路径的书不能重复导入 |
| `title` | TEXT | ✅ | 书籍标题，从 EPUB 元数据中读取 |
| `author` | TEXT | ✅ | 作者，默认空字符串 |
| `language` | TEXT | ✅ | 书籍语言代码（如 `en`、`zh`），默认 `en` |
| `cover_data` | TEXT | ❌ | 封面图片数据（Base64 编码），用于书架缩略图展示 |
| `format` | TEXT | ✅ | 文件格式（目前固定为 `epub`），为后续支持 PDF/TXT 预留 |
| `total_chars` | INTEGER | ❌ | 全书总字符数，由后台异步统计（导入后约数秒完成） |
| `toc` | TEXT | ❌ | 目录结构，JSON 格式，存储章节层级和跳转链接 |
| `created_at` | INTEGER | ✅ | 导入时间（Unix 时间戳，毫秒） |

---

### 2. `reading_progress`（阅读进度）

**含义：** 记录每本书的阅读位置，确保重新打开书籍时能从上次阅读的地方继续。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（主键，每本书只有一条记录） |
| `cfi_position` | TEXT | ❌ | 当前阅读位置的 CFI 字符串（如 `epubcfi(/6/4!/4/2:0)`），是 EPUB 专用的位置标识符 |
| `progress_percent` | REAL | ✅ | 阅读进度百分比（0.0 ~ 1.0），默认 0 |
| `current_chapter` | TEXT | ❌ | 当前所在章节的 href（如 `chapter01.xhtml`） |
| `last_read_at` | INTEGER | ❌ | 最后阅读时间（Unix 时间戳，毫秒） |

> **CFI 说明：** CFI（Canonical Fragment Identifier）是 EPUB 标准规定的位置格式，类似于网页中的锚点。它是跨会话唯一稳定的位置标识符，不受字体大小和窗口尺寸影响，因此本应用全程使用 CFI 而非页码。

---

### 3. `translations`（翻译记录）

**含义：** 记录用户在阅读时选中文字、触发翻译后的每一条翻译结果，同时支持将单词收藏为闪卡。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `source_text` | TEXT | ✅ | 用户选中的原文（可以是单词或句子） |
| `target_text` | TEXT | ✅ | AI 翻译后的结果文本 |
| `context_sentence` | TEXT | ❌ | 选中文字所在的完整句子（提供上下文，提升翻译准确性） |
| `cfi_position` | TEXT | ❌ | 选中文字在 EPUB 中的 CFI 位置，用于高亮定位 |
| `highlight_type` | TEXT | ✅ | 高亮类型，默认 `translated`（已翻译）；后续可扩展为其他类型 |
| `provider` | TEXT | ❌ | 翻译服务提供商（如 `deepseek`） |
| `created_at` | INTEGER | ✅ | 翻译时间（Unix 时间戳，毫秒） |
| `is_flashcard` | INTEGER | ✅ | 是否加入闪卡复习（`0` = 否，`1` = 是），默认 0 |

---

### 4. `settings`（应用设置）

**含义：** 键值对形式存储全局应用设置，如字体、字号、主题等。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `key` | TEXT | ✅ | 设置项名称（主键，唯一，如 `fontSize`、`theme`、`fontFamily`） |
| `value` | TEXT | ✅ | 设置项的值（JSON 格式，支持复杂数据结构） |

**示例常见 key：**
- `fontSize` — 阅读字号
- `fontFamily` — 字体
- `theme` — 主题（light / dark / sepia）
- `lineSpacing` — 行间距

> **注意：** API Key 不存储在此表，而是通过 macOS Keychain 存储，更安全。

---

## 三、脑图模块（当前版本 v5/v6）

脑图功能采用两阶段流水线：  
**阶段一**：扫描全书，逐句标注原文句子 → 写入 `sentences` 表  
**阶段二**：AI（DeepSeek）分析每个语义块，提取论点和论据 → 写入 `mm_nodes` 和 `node_sentences` 表

---

### 5. `sentences`（原文句子标注）

**含义：** 阶段一的产出。将每一章节拆分为独立句子，并记录每句话在 EPUB 中的精确位置（CFI 范围），为后续论点节点提供原文引用锚点。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `chapter_href` | TEXT | ✅ | 所在章节的 href（如 `chapter01.xhtml`） |
| `ordinal` | INTEGER | ✅ | 句子在本章中的顺序编号（从 0 或 1 开始），用于排序 |
| `text` | TEXT | ✅ | 句子的实际文本内容 |
| `cfi_range` | TEXT | ✅ | 该句子在 EPUB 中的 CFI 范围（如 `epubcfi(/6/4!/4/2:0,/4/2:42)`），用于精确高亮 |
| `created_at` | INTEGER | ✅ | 标注时间（Unix 时间戳，毫秒） |
| `chunk_id` | TEXT | ❌ | 关联 `chapter_chunks.id`（v6 新增，可为空，向后兼容旧数据） |
| `seq_in_chunk` | INTEGER | ❌ | 该句子在所在分块中的序号（v6 新增，可为空） |

---

### 6. `mm_nodes`（脑图节点）

**含义：** 当前版本的核心脑图节点表（v5 新增，替代旧版 `mind_map_nodes`）。存储 AI 从书中提取的每一个论点、论据节点，以及用户手动添加的节点。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `parent_id` | TEXT | ❌ | 父节点 ID，为空时表示根节点（root） |
| `label` | TEXT | ✅ | 节点显示的文字内容 |
| `detail` | TEXT | ❌ | 节点的详细说明（展开后显示，目前预留） |
| `node_type` | TEXT | ✅ | 节点类型，决定在大纲和脑图中的显示层级，详见下方说明 |
| `node_source` | TEXT | ✅ | 节点来源，`ai`（AI 生成）或 `user`（用户手动创建/编辑） |
| `chapter_ref` | TEXT | ❌ | 该节点对应的章节 href，用于跳转和大纲分组 |
| `sort_order` | INTEGER | ✅ | 同层节点的排序顺序，数字越小越靠前，默认 0 |
| `is_locked` | INTEGER | ✅ | 是否被用户锁定（`0` = 未锁定，`1` = 已锁定）；锁定后 AI 重新生成时不会覆盖此节点 |
| `is_deleted` | INTEGER | ✅ | 软删除标记（`0` = 正常，`1` = 已删除）；删除后不显示但数据保留 |
| `created_at` | INTEGER | ✅ | 创建时间（Unix 时间戳，毫秒） |
| `updated_at` | INTEGER | ✅ | 最后修改时间（Unix 时间戳，毫秒） |

**`node_type` 枚举值说明：**

| 值 | 含义 | 适用书籍类型 |
|----|------|------------|
| `root` | 根节点（书名，整棵树的顶点，唯一） | 通用 |
| `core_argument` | 核心论点（章节级别的主要观点） | 知识类 |
| `sub_argument` | 子论点（支撑核心论点的二级观点） | 知识类 |
| `evidence` | 论据（支持子论点的具体事实、数据或例子） | 知识类 |
| `theme` | 主题 | 叙事类 |
| `thread` | 线索 | 叙事类 |
| `event` | 事件 | 叙事类 |
| `turning_point` | 转折点 | 叙事类 |

---

### 7. `node_sentences`（节点与句子关联）

**含义：** 连接脑图节点和原文句子的多对多关联表。一个论点节点可以对应多条原文句子作为引用依据，一条原文句子也可能被多个节点引用。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `node_id` | TEXT | ✅ | 关联 `mm_nodes.id`（联合主键之一） |
| `sentence_id` | TEXT | ✅ | 关联 `sentences.id`（联合主键之一） |
| `seq` | INTEGER | ✅ | 该句子在此节点的所有引用中的排列顺序（用于气泡翻页时按序展示） |

**使用场景：** 当用户点击右侧大纲中的一个论点节点，系统通过此表查出该节点关联的所有原文句子，并在阅读器中高亮显示。

---

### 8. `chapter_read_status`（章节已读状态）

**含义：** 追踪用户在每个章节的阅读时长，当连续停留超过约 30 秒后标记为"已读"，用于防剧透（AI 只展示用户已读过的章节的脑图内容）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（联合主键之一） |
| `chapter_href` | TEXT | ✅ | 章节的 href（联合主键之一） |
| `read_seconds` | INTEGER | ✅ | 用户在该章节的累计阅读秒数，默认 0 |
| `is_read` | INTEGER | ✅ | 是否已达到阅读门槛（`0` = 未读，`1` = 已读），默认 0 |
| `last_active_at` | INTEGER | ✅ | 最后一次在该章节有活动的时间（Unix 时间戳，毫秒） |

---

### 9. `mm_book_status`（全书处理状态）

**含义：** 记录当前书籍的 AI 处理流水线进度，支持中途关闭后断点续跑。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `book_id` | TEXT | ✅ | 关联 `books.id`（主键） |
| `phase1_done` | INTEGER | ✅ | 阶段一（句子标注）是否完成（`0` = 未完成，`1` = 已完成） |
| `phase2_done` | INTEGER | ✅ | 阶段二（AI 论点提取）是否完成（`0` = 未完成，`1` = 已完成） |
| `phase2_progress` | TEXT | ❌ | 阶段二进度，JSON 格式（如 `{"done": 3, "total": 12}`），用于展示进度条和断点恢复 |
| `last_error` | TEXT | ❌ | 最近一次处理失败的错误信息，便于排查问题 |
| `created_at` | INTEGER | ✅ | 记录创建时间（Unix 时间戳，毫秒） |
| `updated_at` | INTEGER | ✅ | 最后更新时间（Unix 时间戳，毫秒） |

---

## 四、语义分块模块（v6）

v6 在流水线阶段一之前新增了"语义分块"步骤：先将全书按章节和段落结构切割成合理大小的文本块，再对每块送入 AI 处理，避免超出 Token 限制，同时提升分析精准度。

---

### 10. `chapter_chunks`（章节块）

**含义：** 以章节为粒度的文本块记录。通常一章对应一条记录；如果某章超过 2 万字，则会被拆分为多条记录（同一 `chapter_href`，多个 `summary_order`）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `chapter_href` | TEXT | ✅ | 对应章节的 href |
| `chapter_title` | TEXT | ❌ | 章节标题（从 EPUB 目录中读取） |
| `char_count` | INTEGER | ✅ | 本块的字符数，默认 0 |
| `cfi_start` | TEXT | ❌ | 本块起始位置的 CFI（可为空） |
| `cfi_end` | TEXT | ❌ | 本块结束位置的 CFI（可为空） |
| `summary_order` | INTEGER | ✅ | 同一章节内多个块的排序编号，默认 0 |
| `extraction_status` | TEXT | ✅ | AI 处理状态：`pending`（待处理）、`done`（已完成）、`error`（出错）；默认 `pending` |
| `created_at` | INTEGER | ✅ | 创建时间（Unix 时间戳，毫秒） |
| `updated_at` | INTEGER | ✅ | 更新时间（Unix 时间戳，毫秒） |

---

### 11. `paragraph_chunks`（段落块）

**含义：** 章节块内部按照 h2/h3 标题边界和 1500 字长度边界进一步细分的段落块，是 AI 分析的最小处理单元。

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `id` | TEXT | ✅ | 唯一标识符（UUID） |
| `book_id` | TEXT | ✅ | 关联 `books.id` |
| `chapter_chunk_id` | TEXT | ✅ | 关联 `chapter_chunks.id`（所属章节块） |
| `text` | TEXT | ✅ | 段落块的实际文本内容 |
| `char_count` | INTEGER | ✅ | 字符数，默认 0 |
| `cfi_start` | TEXT | ❌ | 段落起始 CFI（可为空） |
| `cfi_end` | TEXT | ❌ | 段落结束 CFI（可为空） |
| `seq` | INTEGER | ✅ | 在所属章节块内的顺序编号，默认 0 |

---

## 五、旧版脑图表（已废弃，v2 遗留）

以下三张表是 v2 版本脑图功能的数据表，已在 v5 版本中被新系统替代。**目前这些表仍存在于数据库中，但不再写入新数据，也不会被读取。** 保留是为了不破坏数据库结构，历史数据不做迁移。

---

### 12. `mind_map_nodes`（旧版节点）

**⚠️ 已废弃，请使用 `mm_nodes`**

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | TEXT | 唯一标识符 |
| `book_id` | TEXT | 关联书籍 |
| `parent_id` | TEXT | 父节点 |
| `label` | TEXT | 节点文字 |
| `detail` | TEXT | 详细说明 |
| `source_quote` | TEXT | 原文引用（旧版直接存文字，新版改为通过 node_sentences 关联） |
| `cfi_hint` | TEXT | 位置提示 CFI |
| `node_type` | TEXT | 节点类型 |
| `node_source` | TEXT | 来源（ai / user） |
| `chapter_ref` | TEXT | 章节引用 |
| `is_locked` | INTEGER | 锁定标记 |
| `is_deleted` | INTEGER | 软删除标记 |
| `sort_order` | INTEGER | 排序 |
| `position_x` | REAL | 在脑图画布上的 X 坐标（旧版布局信息） |
| `position_y` | REAL | 在脑图画布上的 Y 坐标（旧版布局信息） |
| `created_at` | INTEGER | 创建时间 |
| `updated_at` | INTEGER | 更新时间 |

---

### 13. `mind_map_meta`（旧版元数据）

**⚠️ 已废弃，请使用 `mm_book_status`**

| 字段 | 类型 | 说明 |
|------|------|------|
| `book_id` | TEXT | 关联书籍（主键） |
| `book_type` | TEXT | 书籍类型（knowledge / narrative） |
| `root_locked` | INTEGER | 根节点是否锁定 |
| `last_generated_at` | INTEGER | 最后生成时间 |
| `generated_chapters` | TEXT | 已生成脑图的章节列表（JSON） |
| `update_interval_pages` | INTEGER | 每隔多少页触发一次更新 |
| `created_at` | INTEGER | 创建时间 |

---

### 14. `mind_map_pending_batches`（旧版待处理批次）

**⚠️ 已废弃，请使用 `chapter_chunks` 的 `extraction_status` 字段追踪状态**

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | TEXT | 唯一标识符 |
| `book_id` | TEXT | 关联书籍 |
| `chapter_href` | TEXT | 章节引用 |
| `text_content` | TEXT | 待处理的文本内容 |
| `cfi_start` | TEXT | 起始 CFI |
| `cfi_end` | TEXT | 结束 CFI |
| `status` | TEXT | 状态（pending / done / error） |
| `retry_count` | INTEGER | 重试次数 |
| `error_msg` | TEXT | 错误信息 |
| `created_at` | INTEGER | 创建时间 |
| `updated_at` | INTEGER | 更新时间 |

---

## 六、表关系总览

```
books (核心主表)
│
├── reading_progress      每本书一条阅读进度
├── translations          每次翻译一条记录
├── settings              全局键值对设置（独立，无 book_id 关联）
│
├── mm_book_status        每本书的 AI 处理状态
├── chapter_read_status   每章节的已读状态
│
├── chapter_chunks        每章节的文本块
│   └── paragraph_chunks  每章节块内的段落块
│
├── sentences             每章节的句子标注
│   └── (chunk_id) ──────→ chapter_chunks
│
├── mm_nodes              脑图节点（树状结构）
│   └── (parent_id) ─────→ mm_nodes（自引用，构成树）
│
└── node_sentences        节点与句子的多对多关联
    ├── (node_id) ────────→ mm_nodes
    └── (sentence_id) ───→ sentences
```

---

## 七、字段说明补充

### 时间字段约定

所有 `created_at`、`updated_at`、`last_read_at`、`last_active_at` 均为 **Unix 时间戳（毫秒级整数）**，例如 `1716800000000`。可在 TablePlus 中通过「Format as Date」功能转为可读时间。

### 软删除约定

本系统广泛采用**软删除**（`is_deleted = 1`）而非物理删除。被删除的记录仍保留在数据库中，查询时需加上 `WHERE is_deleted = 0` 进行过滤。这样做的好处是：数据可恢复，且不破坏外键关联完整性。

### CFI 格式说明

- **点 CFI（Point CFI）：** 表示文档中的一个精确位置点，如 `epubcfi(/6/4[chap01]!/4/2:0)`，用于跳转导航。
- **范围 CFI（Range CFI）：** 包含逗号分隔符，表示一段文字的起止范围，如 `epubcfi(/6/4!/4/2:0,/4/2:42)`，用于精确高亮选中区域。

`sentences.cfi_range` 字段存储的是范围 CFI；`reading_progress.cfi_position` 存储的是点 CFI。

### `node_source` 字段

| 值 | 含义 |
|----|------|
| `ai` | 由 DeepSeek AI 自动生成 |
| `user` | 用户手动创建或编辑过 |

`node_source = 'user'` 的节点在 AI 重新分析时会被保留（即使 `is_locked = 0`），除非用户主动删除。
