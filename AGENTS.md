# AGENTS.md

This file provides guidance to AI coding agents (Claude Code, Codex, …) when working with code in this repository.

## Engineering Principles

### 1. 编码前先思考 (Think Before Coding)

不要盲目假设。不要隐瞒困惑。把利弊摆在台面上。

在开始编码前：
- 明确说出你的假设。如果不确定，请主动提问。
- 如果对需求存在多种理解，请将它们列出来——严禁默默替用户做决定。
- 如果存在更简单的实现方案，请直接提出来。在有必要时，敢于反驳不合理的设计。
- 如果有任何不明确的地方，请立即停下来。指出让你困惑的点，并向用户提问。

### 2. 简洁优先 (Simplicity First)

用最少的代码解决当前的问题。绝不编写预测性（未来可能用到）的代码。

- 严禁添加用户要求之外的任何额外功能。
- 严禁为仅使用一次的代码创建抽象层（如过度封装）。
- 绝不添加未被明确要求的“灵活性”或“可配置性”。
- 不要为不可能发生的情景编写复杂的错误处理。
- 如果你写了 200 行代码，而原本可以用 50 行搞定，请重写。

多问问自己：“资深工程师会觉得这太复杂了吗？”如果是，请简化。

### 3. 精准修改 (Surgical Changes)

像外科手术一样精准。只碰必须触及的地方，只清理自己制造的混乱。

在修改现有代码时：
- 严禁顺便去“改进”相邻的代码、注释或格式。
- 严禁重构那些本来没坏、运行正常的代码。
- 必须完全模仿项目现有的代码风格，哪怕你（AI）自己有更好的风格偏好也得忍着。
- 如果你注意到了与当前任务无关的死代码（废弃代码），请提醒用户——不要直接删除它。

当你的修改导致代码孤立时：
- 必须清理因你的修改而变得不再使用的 import、变量或函数。
- 除非用户明确要求，否则不要清理原本就存在的死代码。

**检验标准：** 最终提交的每一行代码改动，都必须能直接追溯到用户的原始需求上。

### 4. 目标驱动执行 (Goal-Driven Execution)

先定义成功标准。循环验证，直到完全符合。

将任务转化为可验证的目标：
- “添加校验” → “为无效输入编写测试，然后让测试通过”
- “修复 Bug” → “编写一个能重现该 Bug 的测试，然后让测试通过”
- “重构 X” → “确保重构前后的测试都能顺利通过”

对于多步骤的任务，请先陈述一个简短的计划：
1. [具体步骤] → 验证方式: [如何检查]
2. [具体步骤] → 验证方式: [如何检查]
3. [具体步骤] → 验证方式: [如何检查]

清晰的成功标准能让你（AI）独立循环验证。模糊的标准（如“让它跑起来”）则需要频繁向用户确认。

**评估指标：** 如果代码差异（Diff）中减少了不必要的改动、减少了因过度工程而导致的重写，且澄清问题的提问都发生在动手编码之前（而不是在犯错之后），说明这些准则正在发挥作用。

### 5. 上下文经济 (Context Economy)

工具输出会永久占据上下文窗口——读进来的每一行，直到会话结束都在那里。窗口被无关内容填满时，你会开始遗忘早期的约束和决定。**把工具当成漏斗用：输入可以大，回显必须小。**

**读文件**
- 先用 Grep 定位，再用 Read 的 `offset`/`limit` 读那一段。不要为了看一个函数而读完 800 行。
- 只有在确实需要通读时（比如要改的就是整个文件）才整读。
- 严禁用 `cat` / `head` / `tail` 代替 Read 工具去看文件。
- **严禁整读 `src/services/db.ts`**（2000+ 行 append-only 迁移数组，整读一次 ≈ 1.5 万 token）。查 schema 读 `docs/architecture/data-model.md`；查某张表用 Grep 定位到那个迁移再读片段；写新迁移只需读文件尾部最后一个版本。
- 动 `src/services/agentV2/` 之前先读 `docs/architecture/agent-v2.md`（目录地图 + 状态机流转 + 按任务的阅读指引），再按指引精准读源码，不要靠通读源码重建认知。

**跑命令**
- 测试：`pnpm test 2>&1 | tail -40`。要看某个文件就限定路径：`pnpm test src/services/agentV2 2>&1 | tail -40`。
- 类型检查：`pnpm tsc --noEmit 2>&1 | tail -30`。
- `git diff` / `git log` 必须带路径或 `-n` 限定，禁止全量。
- Grep 优先用 `-l`（只列文件）或 `-c`（只计数）确认范围，再针对性看内容。

**外包给子 agent**
判据是「输入大、输出小」：
- 全库搜索定位、代码审查、跑测试查失败原因 → 派子 agent（`Explore` / `code-review` / `test-runner`），只让它回结论。
- 明确目标文件的编辑、需要来回迭代的调试 → 自己做。交接成本高于收益。

**长任务**
- 多阶段任务先出计划并落到 `docs/` 下的文档，再分会话执行。不要靠上下文记着上一阶段的细节。
- 需要长期生效的结论，写进本文件或 `docs/architecture/`，而不是留在对话里。

**收尾自检（文档同步）**
开发收尾时，用本次改动的文件清单（`git diff --name-only`）对照 `docs/architecture/` 的分区映射（reader / canvas / bookshelf-import / services-ai / agent-v2 / data-model / design-spec / state-navigation / build-release）。判断标准只有一条：**这次改动是否让对应文档里的某句陈述变成了错的**（模块职责变了、流程/状态机变了、契约或 schema 变了、「未实现/未接线」变成了「已实现」）。是 → 更新那份文档并刷新「最后核实」头；只是修 bug、文档陈述依然成立 → 不动文档。这些文档是后续会话替代源码通读的依据，过期文档比没有文档更糟——它会让后续会话带着错误的地图干活。

## Project Overview

A macOS depth-reading application (深读) combining language acquisition and knowledge internalization. Developed and built on macOS.

**Current status:** Active development, well past MVP. Reading, translation, AI chat and the research canvas (knowledge graph) all ship. Agent V2 is the sole production chat path and runs each user question through one tool-using agent loop (no Probe / Direct / Decision pre-chain). SQLite schema is at migration **v72**; migrations live in `src/services/db/schema/*` and are assembled by `src/services/db/migrations.ts` (`src/services/db.ts` only re-exports `MIGRATIONS` and runs `migrate()`). Pick the next migration number from the tail of the last `schema/` file — `migrate()` only applies versions greater than the stored one, so a number below the current head silently never runs.

### Implemented modules
| Module | Entry point | Status |
|--------|-------------|--------|
| Bookshelf + import (EPUB / PDF / media / URL) | `src/pages/BookshelfPage.tsx` + `src/services/parsers/` | Done |
| Reader (epubjs paginated; PDF / plain-text / transcript views) | `src/pages/ReaderPage/index.tsx` + `src/hooks/useEpub.ts` | Done |
| Translation bubble (DeepSeek) | `src/components/TranslationBubble.tsx` + `src/services/translationService.ts` | Done |
| Research canvas + knowledge graph | `src/pages/CanvasWorkspacePage.tsx` + `src/components/ConversationCanvas/` | Done |
| AI chat UI + shared types (V1 runtime retired) | `src/services/aiChatService.ts` + `src/components/ChatPanel/` | Done |
| Agent V2 (single tool-using agent loop) | `src/services/agentV2/` — 地图见 `docs/architecture/agent-v2.md` | Done |
| Chunking + embeddings + retrieval | `src/services/{chunkingService,embeddingService,indexingService}.ts` | Done |
| Media transcription (百炼 ASR + diarization) | `src/services/transcriptionService.ts` + main-process `transcribe_media` | Done |
| Projects / topics (multi-book) | `src/services/projectService.ts` + `src/components/TopicsView.tsx` | Done |
| SQLite schema (migrations v1–v72) | `src/services/db/schema/*` + `src/services/db.ts` | Done |
| Settings (font/size/theme) | `src/stores/settingsStore.ts` | Done |
| Reading progress (CFI) | `src/stores/bookStore.ts` | Done |

### Not yet implemented (roadmap)
- TXT import — supported formats today are EPUB, PDF, `mp4/mov/m4a/mp3/wav`, and URL articles/podcasts
- iCloud sync, annotations/notes, auto-update
- Signed `.dmg` release pipeline — see `docs/architecture/build-release.md`

### Known technical debt
- Legacy mind-map schema (`mind_map_nodes`, `mind_map_meta`, `mind_map_pending_batches`, `mm_nodes`, `node_sentences`) is still created by `db.ts` migrations but no live code reads it — superseded by the `canvas_*` / `kg_*` tables
- Retired V1 chat tables remain in the append-only SQLite schema; the runtime `aiChatPhases/` chain has been deleted and must not be reconnected

## Tech Stack

| Layer | Choice |
|---|---|
| Framework | Electron (`packages/desktop` main process + `packages/core` Node core; renderer is the React app in `src/`) |
| Frontend | React 19 + TypeScript + Tailwind CSS v4 |
| State | Zustand |
| EPUB rendering | epubjs (metadata parsing + rendering) |
| PDF rendering | pdfjs-dist |
| Canvas rendering | `@xyflow/react` (React Flow) |
| Database | SQLite (`node:sqlite` in the main process; the frontend issues SQL directly through the `@/platform` bridge) |
| AI requests | main-process fetch via `appFetch` → `@/platform` (direct device→provider, no proxy) |
| AI providers | DeepSeek (chat), SiliconFlow (`BAAI/bge-m3` embeddings), 百炼 DashScope (ASR) |
| CI | GitHub Actions, ubuntu runner: `tsc --noEmit` + ESLint + vitest. No app packaging (that's `release.yml`) |

## Build Commands

```bash
# Development (Electron, hot-reload; default localhost:1430)
pnpm dev:electron

# Development on another branch's worktree
pnpm dev:branch <branch>

# 常驻预览：想看某分支的运行效果时用这个，不要新起 dev 实例。
# 固定 _preview worktree 常驻跑 app，重复执行只切代码（detached、不占分支），
# HMR 秒级刷新、app 不重启。注意事项见 scripts/dev-view.sh 头注释。
pnpm sw <branch>

# Local installer build (ad-hoc signed universal dmg/zip → packages/desktop/release/)
pnpm --filter @reading/desktop dist:mac

# Frontend only
pnpm dev

# Type check
pnpm tsc --noEmit

# Tests
pnpm test
```

Release builds run in `.github/workflows/release.yml` (Mac + Windows installers, see `docs/release-pipeline.md`). CI (`.github/workflows/ci.yml`) only runs type check + ESLint + vitest on an ubuntu runner and never builds installers. Details are in `docs/architecture/build-release.md`.

## Architecture

### Frontend / main-process split
The frontend owns most of the logic: it opens SQLite **directly** through the platform layer (`src/services/db.ts` → `@/platform` `openDatabase`) and makes AI calls through `appFetch`. Main-process commands (`invoke`, registered in `packages/desktop/src/commands.ts` and `packages/core/src/commands`; command names kept from the former Rust shell) are reserved for what the renderer cannot do or would do too slowly:
- Keychain reads/writes — `get_api_key` / `set_api_key`
- Media transcription — `transcribe_media` / `transcribe_remote` (audio extraction + DashScope ASR + diarization)
- Bulk embedding writes and vector similarity search — `write_chunk_embeddings_batch`, `search_similar_chunks`, `search_similar_clusters`
- Multi-table transactional operations — `fork_canvas_node`, `delete_book_with_degrade`, `move_book_to_topic`, …

Progress and streaming state come back as platform events (`listen`, e.g. `transcribe-progress`).

### EPUB Lifecycle
All EPUB work happens in the frontend via **epubjs**:
- `ePub(filePath)` → `book.ready` → metadata extraction
- `book.renderTo(element, { flow: 'paginated' })` → `rendition`
- Position is always tracked as a **CFI string** (e.g., `epubcfi(/6/4[chap01]!/4/2/1:0)`). CFI is the only stable cross-session position identifier; never use page numbers or character offsets.
- Highlight persistence: `rendition.annotations.add('highlight', cfi, ...)`. Re-inject all highlights from the `translations` table on each `rendition.on('rendered', ...)` event.

### useEpub (the one owner of Book/Rendition)
`Book` and `Rendition` live in refs inside the `useEpub` hook (`src/hooks/useEpub.ts`) — never instantiate or hold them in a component. The hook exposes the whole reader surface: `display` / `displayToAnchor` / `displayToCfi`, `prev` / `next`, `setFontFamily` / `setFontSize` / `setTheme`, `addHighlight` / `removeHighlight`, plus ResizeObserver pause/resume for layout animations. Selection handling is split out into `src/hooks/epub/selection/`.

- `spread: 'none'` is forced (BEV-23) — there is no dual-page/two-column mode; don't reintroduce one casually.
- `allowScriptedContent: false` — the EPUB iframe is sandboxed without `allow-scripts`; selection code must not assume scripts run inside it.
- Position must survive every re-render; always restore from CFI after any rendition re-instantiation.

### SQLite Schema
An append-only `MIGRATIONS` array (currently 70 entries, head **v72**, ~52 tables) applied against `schema_version` is the single source of truth. The definitions are split by version range under `src/services/db/schema/*` and concatenated in `src/services/db/migrations.ts`; `src/services/db.ts` re-exports that array and owns `migrate()`. Never edit an existing migration — append a new one at the tail of the last `schema/` file. Roughly grouped:

| Group | Tables |
|---|---|
| Content | `books`, `reading_progress`, `translations`, `content_raw`, `transcript_segments`, `settings` |
| Indexing | `sentences`, `chapter_chunks`, `paragraph_chunks`, `chunk_embeddings`, `cluster_embeddings` |
| Canvas / KG | `canvas_nodes/edges/clusters/islands/layout/...`, `kg_nodes`, `kg_relations`, `book_kg_*` |
| Projects | `projects`, `project_books`, `project_node_overrides`, `topics`, `synthesis_sources` |
| AI chat V1 | `ai_conversations`, `chat_evidence`, `chat_evidence_conflicts` |
| Agent V2 | `agent_conversations`, `agent_messages`, `agent_tasks`, `agent_research_*`, `agent_evidence`, `agent_rolling_summaries`, `agent_tool_traces`, … (v50 起，BEV-362；fully isolated from V1 — no migration, no dual-write) |
| Legacy (dead) | `mind_map_*`, `mm_nodes`, `node_sentences` |

API keys are stored in **macOS Keychain** (`@napi-rs/keyring` in the main process, service `wenji`), never in SQLite — go through `src/services/apiKeyStore.ts`, which also lazily migrates historical plaintext rows out of `settings`.

### EPUB Parsing (Two-Phase)
- **Phase 1 (sync, <100ms):** title, author, language, cover → write to SQLite immediately → bookshelf card renders
- **Phase 2 (async background):** traverse all spine xhtml → count characters → update `total_chars` → UI refreshes

### Translation Bubble
- Trigger: two mechanisms arbitrated in `src/hooks/epub/selection/` — `mouseup` (Chrome/browser preview) and `selectionchange` (WKWebView, where `mouseup` may not fire). The selection **snapshot must be taken synchronously inside the event**; WKWebView clears `getSelection()` asynchronously afterwards. The 150ms `setTimeout` only defers coordinate conversion, which needs the iframe laid out.
- Position: `window.getSelection().getRangeAt(0).getBoundingClientRect()` — bubble above selection, flips below near top edge
- Bubble `mousedown` must call `event.preventDefault()` to preserve selection when clicking buttons
- Prompt includes book title, author, source/target language, and selected text
- Word detection: no spaces + length < 15 chars → return translation + part-of-speech + definition

### Key Engineering Constraints
- `flow: 'paginated'` ↔ `flow: 'scrolled'` switches require destroying the rendition and re-instantiating — they share no runtime state
- Settings changes, layout switches, and chapter jumps all trigger re-renders; CFI restore must run after every one
- epubjs `resize()` short-circuits when dimensions are unchanged — use `rendition.display(currentCfi)` to force reflow when needed (see memory: `feedback_epubjs_reflow.md`)
- Disable translation bubble during page-turn animation; re-enable on animation end

## Scope

The original MVP (EPUB import, bookshelf, paginated reader, CFI progress, settings, translation bubble, highlight persistence, keyboard shortcuts) all shipped. For what exists today and what is still open, see **Project Overview** above — it is the only roadmap list in this file; don't reintroduce a second one here.

Per-area detail lives in `docs/architecture/` (`reader.md`, `canvas.md`, `bookshelf-import.md`, `services-ai.md`, `agent-v2.md`, `data-model.md`, `design-spec.md`, `state-navigation.md`, `build-release.md`); each carries its own "最后核实" date.
