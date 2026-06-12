# CLAUDE.md

本文件为 Claude Code（claude.ai/code）在此代码库中工作时提供指导。

## 重要协作须知

**本项目的主要开发者是一个没有技术背景的产品经理。** 在进行开发时，必须先充分讨论产品方案和技术方案，在获得明确许可之后，再进行下一步的开发实现。不要未经确认就直接动手写代码。

## 项目概述

一款 macOS 深度阅读应用（深度阅读器），融合语言习得与知识内化功能。

**当前状态：** 积极开发中。核心 MVP 功能及研究画布（CanvasWorkspacePage）已实现；脑图功能已整体下线（BEV-193），画布是唯一的知识可视化载体。

### 已实现模块
| 模块 | 入口文件 | 状态 |
|--------|-------------|--------|
| 书架 + EPUB 导入 | `src/pages/BookshelfPage.tsx` | 已完成 |
| 阅读器（分页，epubjs）| `src/pages/ReaderPage.tsx` + `src/hooks/useEpub.ts` | 已完成 |
| 翻译气泡（DeepSeek）| `src/components/TranslationBubble.tsx` + `src/services/translationService.ts` | 已完成 |
| SQLite 数据库（v1 + v2）| `src/services/db.ts` | 已完成 |
| 设置（字体/字号/主题）| `src/stores/settingsStore.ts` | 已完成 |
| 阅读进度（CFI）| `src/stores/bookStore.ts` | 已完成 |
| 研究画布主壳（Agent + 画布 + 嵌入阅读面板）| `src/pages/CanvasWorkspacePage.tsx` + `src/components/ConversationCanvas/` | 已完成 |
| 词汇页 | `src/pages/VocabularyPage.tsx` | 开发中 |

### 尚未实现（路线图）
- 闪卡复习 — v1.1
- PDF/TXT 支持 — v1.1
- iCloud 同步 — v1.2

### 已知技术债
- `useEpub.ts` 中的 `allowScriptedContent: true` 需要禁用（标记为 P0-A）

## 技术栈

| 层级 | 选型 |
|---|---|
| 框架 | Tauri 2.x（Rust 后端 + WebView 前端）|
| 前端 | React 19 + TypeScript + Tailwind CSS v4 |
| UI 组件库 | shadcn/ui（`src/components/ui/`）|
| 状态管理 | Zustand |
| EPUB 渲染 | epubjs（元数据解析 + 渲染）|
| 数据库 | SQLite（前端通过 `tauri-plugin-sql` 直接访问）+ 原生 sqlx（Rust，用于批量写入）|
| AI 请求 | `tauri-plugin-http`，封装在 `src/services/httpClient.ts`（设备直连 AI 服务商，无代理）|
| API Key 存储 | macOS Keychain，通过 `keyring` crate 的 Rust 命令 `get_api_key` / `set_api_key` 实现 |
| 构建/发布 | GitHub Actions（macOS Runner 负责签名 + 打包 .dmg）|

## 构建命令

```bash
# 开发模式（热重载）
pnpm tauri dev

# 生产构建（必须通过 GitHub Actions，本地无法完成 macOS 签名）
pnpm tauri build

# 仅启动前端
pnpm dev

# 类型检查
pnpm tsc --noEmit
```

macOS `.dmg` 包**必须**通过 GitHub Actions 构建。推送到 GitHub 后下载产物即可。

## 架构

### Tauri 命令模式
Rust 后端（`src-tauri/src/lib.rs`）通过 `#[tauri::command]` 暴露命令。已注册命令：
- `get_api_key` / `set_api_key` — 通过 `keyring` crate 访问 macOS Keychain
- `write_chapter_phase1` — 原子写入一章的语义分块数据（chapter_chunk + paragraph_chunks + sentences）
- `write_chunk_embeddings_batch` / `search_similar_chunks` — 向量批量写入 / 余弦检索（RAG）
- `fork_canvas_node` / `unfork_canvas_node` — 画布节点跨范围引用
- `delete_book_with_degrade` / `dissolve_project` / `restore_project` — 级联删除/降级

常规 SQLite 读写在**前端**通过 `@tauri-apps/plugin-sql` 直接执行。只有上述重量级写操作和 Keychain 访问才经由 Rust。

### EPUB 生命周期
所有 EPUB 操作均在前端通过 **epubjs** 完成：
- `ePub(filePath)` → `book.ready` → 提取元数据
- `book.renderTo(element, { flow: 'paginated' })` → `rendition`
- 位置始终以 **CFI 字符串**跟踪（如 `epubcfi(/6/4[chap01]!/4/2/1:0)`）。CFI 是唯一跨会话稳定的位置标识符，禁止使用页码或字符偏移量。
- 高亮持久化：`rendition.annotations.add('highlight', cfi, ...)`。每次 `rendition.on('rendered', ...)` 时，从 `translations` 表重新注入所有高亮。

### ReaderManager（必须遵守的模式）
将 `Book` 和 `Rendition` 实例封装在单一的 `ReaderManager` 类中，不要在 React 组件内直接管理它们。该类必须处理：
- `switchLayout(mode: 'single' | 'dual')` — 销毁并重新实例化 rendition，然后恢复 CFI
- `applySettings(settings)` — 字体、字号、行距、主题变更触发重渲染
- `jumpToChapter(href)` — 调用 `rendition.display(href)`
- 位置必须在每次重渲染后保留；任何 rendition 重新实例化后都必须从 CFI 恢复。

### SQLite 数据库结构

数据库通过 `src/services/db.ts` 中的 `MIGRATIONS` 数组进行版本管理。新增变更只需追加新条目，不要修改已有版本。

**v1 表：**
```sql
books(id UUID PK, file_path, title, author, language, cover_data, format, total_chars, toc, created_at)
reading_progress(book_id FK, cfi_position, progress_percent, current_chapter, last_read_at)
translations(book_id FK, source_text, target_text, context_sentence, cfi_position, highlight_type, provider, created_at, is_flashcard)
settings(key, value JSON)
```

**后续重要表（详见 `MIGRATIONS`，当前 v25）：**
```sql
sentences / chapter_chunks / paragraph_chunks   -- 语义分块层（RAG 检索基础）
chunk_embeddings(chunk_id PK, book_id, embedding BLOB, dim, model)  -- 小端 float32 向量
mm_book_status(book_id PK, phase1_done, embedding_status, embedding_model, last_error)
chapter_read_status(book_id, chapter_href, read_seconds, is_read)   -- 阅读统计
topics / projects / canvas_nodes / canvas_relations ...             -- 主题与画布层
```

### 导入流水线（语义索引）
书籍打开后由 `useBookImportPipeline` 在后台跑一遍：
1. 句子预标注 + 语义分块（`sentenceExtractor` / `chunkingService`）→ 写 `sentences` / `*_chunks` 表
2. SiliconFlow 向量化（`embeddingService`）→ 写 `chunk_embeddings`（Rust 批量写入）
3. `semanticSearchService` 基于向量做 RAG 检索，供 AI 对话引用与画布关系推荐使用

历史：脑图（Mindmap）功能已于 BEV-193 整体移除，但上述分块/向量化管线保留（多功能共用）。

### EPUB 解析（两阶段）
- **阶段一（同步，<100ms）：** 标题、作者、语言、封面 → 写入 SQLite → 书架卡片立即渲染
- **阶段二（异步后台）：** 遍历所有 spine xhtml → 统计字符数 → 更新 `total_chars` → UI 刷新

### 翻译气泡
- 触发：`mouseup` 选中文字后延迟 150ms
- 定位：`window.getSelection().getRangeAt(0).getBoundingClientRect()` — 气泡显示在选区上方，靠近顶部时翻转到下方
- 气泡 `mousedown` 必须调用 `event.preventDefault()` 以在点击按钮时保留选区
- Prompt 包含书名、作者、源语言/目标语言和选中文本
- 单词判断：无空格且长度 < 15 字符 → 返回翻译 + 词性 + 释义

### 关键工程约束
- `flow: 'paginated'` ↔ `flow: 'scrolled'` 切换需要销毁 rendition 并重新实例化 — 两者不共享任何运行时状态
- 设置变更、布局切换、章节跳转均会触发重渲染；每次都必须恢复 CFI
- epubjs 的 `resize()` 在尺寸未变化时会短路 — 需要强制重排时使用 `rendition.display(currentCfi)`
- 翻页动画期间禁用翻译气泡，动画结束后重新启用
- `src/services/env.ts` 中的 `isTauri()` 守卫 — 凡是只在 Tauri 环境中有效的代码（文件系统、Keychain、原生 HTTP）都必须用它做分支判断

## 路线图

- **v1.1：** 闪卡复习、PDF（pdfjs）、TXT 支持
- **v1.2：** iCloud 同步、批注/笔记、自动更新（tauri-updater）、更多 AI 服务商
