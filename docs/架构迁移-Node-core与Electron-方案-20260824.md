# 架构迁移：Tauri/Rust → Node core + Electron 壳

> 2026-08-24 定稿 · 决策背景见记忆 `architecture-node-core-electron`、`mcp-direction-confirmed`。
> 本文是实施总纲：目标架构、迁移顺序、每批的范围与验收。各批开工时以本文为准拆 implementer 任务。

## 0. 一句话

**核心是一个可脱离 UI 独立运行的 Node 服务（core），桌面 app 和 MCP 都只是它的两张皮。**
Electron 不是目的，是"底座换 Node"的自然结果。

## 1. 为什么

- 产品终局是「被各类 agent 调用的 MCP 工具 + 个人内容工作台」。MCP / DSH / ACP 生态全是 Node，
  底座不同语言永远付 sidecar 税。
- 当前 **MCP 工具真正的执行在前端 WebView 里**（Rust `mcp_endpoint` 只转发），数据库也是前端直连
  SQLite——这是「app 没开 MCP 就不能用」的根因，必须让能力脱离窗口。
- Tauri 依赖其实不深且集中：Rust 共 ~4000 行 / 22 个命令；前端 Tauri 调用点 52 个文件、几乎全在
  `src/services`；数据库迁移本来就是前端 TS 管理，测试已跑在 `node:sqlite` 上。
- 代价：安装包 ~10MB → ~150-200MB。已接受。

## 2. 目标架构

```
packages/core        @reading/core   纯 Node/TS，零原生依赖为目标
  db/                node:sqlite 驱动 + 共享迁移（MIGRATIONS 从 src/services/db 迁来，前端 re-export）
  fts/ vector/       jieba 分词 + FTS5 检索、向量 BLOB 编解码 + cosine 检索（原 fts.rs / vector.rs）
  commands/          原 Rust 多表事务命令（write_chapter_phase1 / delete_book_with_degrade / move_book_to_topic …）
  keychain/          macOS 钥匙串（service 名 "reading-sby" 与 Rust 一致，用户已存的 Key 无缝沿用）
  transcribe/ images/ 转写管线（afconvert + 百炼 paraformer-v2）、文章图片本地化、画布媒体落盘（canvas_media）
  tools/             MCP 工具定义：纯函数 + schema + 给模型看的描述，**不带 MCP/DSH 痕迹**
  server/            本地 HTTP：浏览器插件接收端（/import）+ MCP Streamable HTTP（/mcp）
packages/mcp         reading-mcp：stdio 入口（npx 一句话安装）；.mcpb / dsh-plugin-reading 只是它的封装
apps/desktop         Electron：main 托管 core；renderer = 现有 src/ React 前端
src/platform/        前端唯一触碰宿主能力的地方：db / commands / fs / dialog / http / opener / paths / events
```

设计约束（为 DSH/ACP 留门，见记忆）：
1. **工具定义只写一份，框架无关**（`core/tools`），分别用几行胶水导出成 MCP 工具 / DSH 插件工具 / app 内调用。
2. app 内若保留对话框，面向 ACP 协议写，不面向任何具体 agent 框架。本迁移不做对话框，只是不堵路。

关键取舍：
- **数据层驱动选 `node:sqlite`**（Node 24 内置，带 FTS5、支持扩展加载，测试已在用，Electron 主进程的
  Node ≥22.13 同样内置）。向量检索沿用暴力 cosine（个人库规模够用），不引 sqlite-vec。若批 4 发现
  Electron 内置版本缺功能，再换 `better-sqlite3`——core 里用薄接口 `SqlExecutor { execute, select }`
  隔离，换驱动不动业务。
- **原生依赖仅允许 N-API 预编译包**（`@node-rs/jieba`、`@napi-rs/keyring`）：N-API ABI 稳定，Electron
  里免 rebuild。`@node-rs/jieba` 与 Rust 用的是同一个 jieba-rs 内核，分词结果与现有 `chunk_fts`
  索引逐字一致（golden 测试移植验证）。
- **前端过渡期继续"裸 SQL"**：Electron 阶段 renderer 的 `platform.db` 是经 IPC 到 main 的 SQL 代理
  （`execute/select` 同口径），不重写 6.5 万行 services。这是有意接受的债：业务逻辑下沉到 core
  是迁移完成后的渐进工作，不是迁移的前置条件。
- **用户数据零迁移**：Electron `userData` 指到原 Tauri 目录
  `~/Library/Application Support/com.tauri-app.reading-sby/`，DB 文件、`article_images/`、
  `extension_token.txt` 原地不动。
- **过渡期端口不冲突**：批 2 的 `reading-mcp` 只走 stdio、直接开 DB 文件（与 app 同时开也安全：
  WAL 多进程读写，迁移幂等）；本地 HTTP（插件接收端 17872-17876、/mcp）仍由 Rust 服务，直到批 4
  由 core 接管。**core 打开的 DB 若 schema 版本比自己新，只告警不崩、不降级写入。**

## 3. 迁移顺序（每批一个 PR，按 CLAUDE.md 走 /ship）

| 批 | 名称 | 范围 | 验收 | 产品可见变化 |
|---|---|---|---|---|
| **1** | core 骨架 + 数据层 + Rust 纯逻辑改写 | pnpm workspace；`packages/core`：db（迁移迁入、前端 re-export）、fts、vector、6 个多表命令、keychain、paths；Rust 里的单元测试与 golden 测试移植 | `pnpm tsc` + `pnpm test`（含 core 测试）绿；jieba golden 逐字一致；Tauri app 行为不变 | 无（造"孪生"） |
| **2** | 无头 MCP：`reading-mcp` | `packages/mcp` stdio 服务；`core/tools` 原生实现 `list_books / search_library / read_excerpts`（search 需 embedding 调用 + 向量/FTS/rerank，从 mcpBridgeService + semanticSearchService 移植）；`import_article` 无头模式下：app 在跑→转发现有 `/mcp/call`，否则人话报错 | Claude Code / Claude 桌面版 用本地路径配置 `reading-mcp`，**app 关着**也能列书、检索、读摘录；与 app 内结果一致 | MCP 不再依赖 app 运行 |
| **3** | 前端 platform 层 | `src/platform/`：接口 + `tauri/` 实现 + `node/`（测试用）；52 个 Tauri 引用点全部改走 platform；`invoke('xxx')` 改成带类型的 `platform.commands.xxx()`；测试里 31 处 `vi.mock('@tauri-apps/…')` 改 mock platform | tsc/test 绿；app 全功能回归（导入 epub/pdf/txt/网页、阅读、划线、对话、转写、画布、扩展导入、MCP） | 无（纯重构） |
| **4** | Electron 壳（双壳并存） | `apps/desktop`：main 托管 core（db IPC 代理、commands、fs/dialog/opener/paths/events、keychain、本地 HTTP 接管、`reading-asset://` 替代 convertFileSrc、知乎抓取 BrowserWindow）；`src/platform/electron/`；`pnpm dev:electron`；contextIsolation + preload 白名单 | 同批 3 回归清单在 Electron 下全过；打开旧数据目录无迁移 | 可选用 Electron 版 |
| **5** | 拆 Tauri + 打包 | 删 `src-tauri/`、Tauri 依赖、`isTauri` 口径；`scripts/dev-branch.sh` / `dev-view.sh` / CI 改 Electron；electron-builder 出 .dmg（签名公证另立需求）；架构文档同步 | CI 绿；.dmg 可装可用 | 正式换壳 |
| **6** | 封装 | `.mcpb` 改为直接打包 `reading-mcp`（去掉转发桥）；`dsh-plugin-reading`；安装文档；npm 发布与否另议 | 多客户端安装矩阵跑通 | 一句话安装 |

批 1 与批 3 文件集基本不相交（批 1 动 `packages/` + `src/services/db*`，批 3 动 `src/services/*` 的
import 面），必要时可并行两个 worktree；默认顺序执行，减少协调成本。

## 4. 批 1 详细方案（本次开工）

分支 `node-core-batch1`，worktree `.claude/worktrees/node-core-batch1`。

### 4.1 workspace
- `pnpm-workspace.yaml` 增 `packages: ['packages/*']`（现有 root 包不动，仍是 app）。
- `packages/core/package.json`：`@reading/core`，`type: module`，`exports` 按子路径
  （`./db`, `./fts`, `./vector`, `./commands`, `./keychain`, `./paths`），源码直出 TS（由 vite/vitest/tsx
  消费，不单独 build；`main` 指向 `src/index.ts`）。依赖：`@node-rs/jieba`、`@napi-rs/keyring`。
- `packages/core/tsconfig.json`：`module: NodeNext`，`target: ES2022`，`strict`，types `node`。
- root `tsconfig.json` 的 `paths` 加 `@reading/core/*` → `packages/core/src/*`（与 vite alias 同步），
  前端可 import。
- 测试：`packages/core/vitest.config.ts`（environment `node`）；root `package.json` 的 `test` 改为
  `vitest run && pnpm --filter @reading/core test`，`tsc --noEmit` 同理串 `pnpm -r tsc`（或 root
  `tsc -b`）——pre-push 与 CI 用的是 `pnpm test` / `pnpm tsc --noEmit`，命令名不变即自动覆盖。

### 4.2 db
- `core/db/types.ts`：`SqlExecutor { execute(sql, params?): Promise<{rowsAffected,lastInsertId}>; select<T>(sql, params?): Promise<T> }`——与 tauri plugin-sql 的 `Database` 同口径，现有测试里的 `makeDb()` 就是它。
- `core/db/nodeSqlite.ts`：`openNodeSqlite(path | ':memory:')` → `SqlExecutor`（`DatabaseSync`；`PRAGMA foreign_keys=ON; journal_mode=WAL; busy_timeout=5000`）。
- `core/db/schema/*` + `core/db/migrations.ts` + `core/db/migrate.ts`：**整体从 `src/services/db/` 迁移**（`git mv`），`migrate(db: SqlExecutor)` 即原 `src/services/db.ts` 的 `migrate`（含 ADD COLUMN 幂等逻辑、BEGIN 托管判断）。`src/services/db.ts` 与 `src/services/db/migrations.ts` 改为 re-export，**历史 import 路径不变**，现有 29 处 node:sqlite 测试零改动。
- `core/db/openAppDb.ts`：`openAppDb(dataDir?)` = 解析路径 + open + migrate；schema 版本比 MIGRATIONS 新时 `console.warn` 继续。

### 4.3 paths
- `core/paths.ts`：`getAppDataDir()`：env `READING_DATA_DIR` 优先，否则 macOS
  `~/Library/Application Support/com.tauri-app.reading-sby`；`dbPath()`、`extensionTokenPath()`、`articleImagesDir()`。

### 4.4 fts（对照 `src-tauri/src/fts.rs` + lib.rs 相关命令）
- `tokenize(text)`：`@node-rs/jieba` `cutForSearch(text, true)`；书名前缀剥离、小写、空白过滤——逐字对照 Rust。
- 移植 `src-tauri/tests/fts_tokenize_bin.rs` 的 golden 为 vitest（golden 数据原样搬）。**若 `@node-rs/jieba` 与 jieba-rs 默认词典版本导致个别 token 不一致，记录差异、不强求，但必须在报告里列出**。
- `searchChunksFts(db, {bookId, query, topK, chapterChunkIds?})`、`backfillChunkFts(db, bookId)`：SQL 照搬 lib.rs。
- 同时提供 `bin/fts-tokenize.ts`（stdin→stdout）替代 Rust 的 `fts-tokenize` bin（`scripts/rag-eval*.mjs` 在用；本批只提供，不改脚本）。

### 4.5 vector
- `f32ToBlob / blobToF32 / cosineSimilarity`（零向量返回 0，不 NaN）；`writeChunkEmbeddingsBatch`（upsert、维度校验）；`searchSimilarChunks`（暴力 cosine、top-k、可选 chapter 过滤）。移植 vector.rs 的单测。

### 4.6 commands（对照 lib.rs，逐条搬 SQL 与事务边界）
`writeChapterPhase1`、`writeChunkEmbeddingsBatch`（放 vector）、`updateChunkContextsBatch`（同步刷 FTS）、`backfillChunkFts`（放 fts）、`deleteBookWithDegrade`、`deleteTopicWithDegrade`、`moveBookToTopic`。事务用 `BEGIN IMMEDIATE … COMMIT`，失败 ROLLBACK。lib.rs 里 `#[cfg(test)]` 的测试（含建表 schema 摘录）尽量移植为 vitest（用真实 MIGRATIONS 建库更好）。

### 4.7 keychain
- `@napi-rs/keyring`：`getApiKey(provider)`（无条目返回 `''`）、`setApiKey(provider, key)`（空 key = 删除）；service 名 `reading-sby`，account = provider——**必须与 Rust 相同**，否则用户的 Key 丢失。单测只测空 key 路径/参数映射（不要在 CI 真写钥匙串；用可注入的 Entry 工厂）。

### 4.8 不在批 1
transcribe、article_images、canvas_media、extension_server、mcp_endpoint、preview、zhihu_fetch（批 2/4）；前端任何行为改动；Rust 代码删除。

### 4.9 验收
- worktree 内 `pnpm tsc --noEmit` 与 `pnpm test` 全绿（worktree 无 .env ≈ CI）。
- 新增 core 测试：tokenize golden、vector 单测、每个 command 至少一条 round-trip（真实迁移建库）。
- `src/` 改动只有 `services/db.ts`、`services/db/migrations.ts` 的 re-export 与（若需要）tsconfig/vite alias。
- Tauri app 仍可 `pnpm tauri dev` 正常起（不必全量回归）。

## 5. 批 2 详细方案（无头 MCP）

分支 `node-core-batch2`（基于 `node-core-batch1`），worktree `.claude/worktrees/node-core-batch2`。

开工前的现状盘点结论（决定了本批的形状）：
- 三件只读工具**没有任何浏览器/WebView 依赖**（无 DOM/window/localStorage/convertFileSrc/Tauri event），可无头化。
- `mcpBridgeService.ts` 早已是**依赖注入**结构：`McpToolDeps`（listBooks / listProjects / searchBooks /
  loadCardDocs / findBookBySourceUrl / importToBookshelf / reportResult）+ `productionMcpToolDeps`。
  工具语义层与取数实现天然分离，搬起来不用动结构。
- `src/services/retrieval/`（963 行：pipeline / rrf / neighbors / lexicalQuery / ports / constants）
  **零 Tauri、零 db、零 import.meta 依赖**，是已经端口化的纯逻辑内核，`searchSimilarChunksCore(ports, …)`
  的全部 IO 都经 `RetrievalPorts` 注入。**这是本批最大的便利：检索算法一行不用重写。**

### 5.1 检索内核下沉
- `git mv src/services/retrieval/` → `packages/core/src/retrieval/`；前端 `src/services/retrieval/`
  留 re-export 壳（import 点多，改壳比改调用面安全）。`__tests__` 一并迁移。
- 前端 `semanticSearchService.buildPorts()` 保持不动（仍走 Tauri invoke），只改 import 来源。

### 5.2 core/tools —— 工具定义的唯一来源
- `core/tools/types.ts`：`McpToolDeps` / `McpToolReply` / 各工具入参出参类型（从 mcpBridgeService 搬）。
- `core/tools/defs.ts`：每件工具的 `name` / `description` / `inputSchema`。**当前唯一的完整定义在
  `mcpb-bridge/bridge.js` 的 `TOOLS`，把它搬到这里成为唯一来源**，bridge.js 改为从这里读
  （薄桥本身留到批 6 再删）。描述文案一字不改——那是按「给模型看」打磨过的资产。
- `core/tools/listBooks.ts` / `searchLibrary.ts` / `readExcerpts.ts`：从 `mcpBridgeService.ts`
  搬工具语义层（参数归一 `asString`/`asStringArray`/`countArg` + 三个工具函数），**签名保持
  `(args, deps)`**。前端 `mcpBridgeService.ts` 改成 import core 的实现 + 保留自己的
  `productionMcpToolDeps`（Tauri 取数）与 Rust 回执逻辑，**前端行为零变化**。

### 5.3 Node 侧取数实现（core/node/）
- `core/node/deps.ts`：`createNodeToolDeps(db: SqlExecutor)` 实现 `listBooks` / `listProjects` /
  `loadCardDocs`——对照 `bookService.getAllBooks` / `projectService.listProjects` /
  `canvas/cardDocs.listCardDocs` 的 SQL 逐条搬（读 books / reading_progress / transcript_segments /
  projects / canvas_cards）。`findBookBySourceUrl` 一并实现（import_article 查重要用）。
- `core/node/http.ts`：SiliconFlow 调用（**不复用前端 embeddingService/rerankService**——它们吃
  `import.meta.env`，Node 里没有）：
  - `embedQuery(text)`：POST `${url}/v1/embeddings`，`{model:'BAAI/bge-m3', input, encoding_format:'float'}`，
    按 `data[].index` 排序取 embedding；重试 3 次、退避 500×2^n。
  - `rerankDocuments(query, docs)`：POST `${url}/v1/rerank`，`{model, query, documents}`，
    按 `results[].index` 对齐分数。
  - URL 取值顺序：`READING_EMBEDDING_PROXY_URL` → `VITE_EMBEDDING_PROXY_URL` → 缺失则报人话错误。
    Key 走批 1 的 `core/keychain`（provider `siliconflow-proxy`），**兜底读 settings 表的历史行**
    （与 apiKeyStore 的懒迁移口径一致，但无头侧只读不回写）。
- `core/node/retrievalPorts.ts`：`createNodeRetrievalPorts(db)` → `RetrievalPorts`
  - `vectorSearch` / `ftsSearch` → 批 1 的 `core/vector`、`core/fts`（同一份 SQL 与算法）
  - `loadChunksByIds` / `loadAllChunksOfBook` / `getBookIndexedChars` / `getBookLanguage` → SQL，
    对照 `semanticSearchService` 里同名函数
  - `embedQuery` / `rerank` → 上面的 http.ts
- `core/node/searchBooks.ts`：MCP 版跨书检索，产出与前端 `NormalizedSearchResult` **同结构**。
  只做「多书召回 → `searchSimilarChunksCore` → 合并排序 → 截断」，**不带 agentV2 的 trace /
  coverage / resultRef / 证据别名**（那些是 app 内 agent 的账本机制，对外 MCP 不需要）。
  阈值常量从 `core/retrieval/constants` 取，与 app 同源。

### 5.4 packages/mcp
- `@modelcontextprotocol/sdk` 的 stdio server（形状照抄 `mcpb-bridge/server.js`：stdout 只属于协议、
  日志一律 stderr、错误走 `isError` 而非抛出）。
- 启动即 `openAppDb()`（批 1），工具清单从 `core/tools/defs` 读，三件只读工具直接本地执行。
- `import_article`：探测 17872–17876 + token（`core/paths.extensionTokenPath()`）→ 命中则转发
  `POST /mcp/call` 给在跑的 app；否则返回人话「Reading app 未运行，import_article 需要 app 在前台
  完成解析与索引，请先打开 app」。
- `bin/reading-mcp.js`（`#!/usr/bin/env node`，`bin` 字段挂 `reading-mcp`）。

### 5.5 验收
- **app 关着**：`claude mcp add reading -- node <worktree>/packages/mcp/bin/reading-mcp.js`，
  在 Claude Code 里跑通 list_books / search_library / read_excerpts。
- **一致性**：同一个 query 在无头侧与 app 内 MCP 各跑一次，命中的 chunk id 与排序应一致
  （embedding 与 rerank 是同模型同参数，允许浮点末位差异；**若排序不一致必须查明原因**）。
- `pnpm tsc --noEmit` + `pnpm test` 全绿；前端 MCP 链路行为零变化（原有 mcpBridge 测试不改自过）。

### 5.6 不在批 2
Electron、前端 platform 层、写入类工具（distill_to_canvas / write_article 已随老画布退役，
不恢复）、`.mcpb` 改造与 npm 发布（批 6）。

## 6. 开放问题
- npm 公开发布 `reading-mcp`（仓库私有、包可公开）还是只走 .mcpb/本地路径？批 6 前决定。
- 签名公证流水线：批 5 只出未签名 .dmg，签名另立需求（见《需求0-发布前的准备》）。
- ACP 客户端对话框：不在本迁移内。
