# 后端接口契约（知识库服务 ↔ 客户端）

代码：`packages/core/src/api/`（入口 `@reading/core/api`，浏览器安全）。契约版本 `API_VERSION = 1.11.0`（逐版说明以 `version.ts` 的版本记录为准；1.1.0 加了流式操作与 models 领域，见 §2、§13；1.2.0 给 transcribe.start 加了可选 audioUrl、durationMs；1.3.0 加了 wiki 索引给界面的几样，见 §4、§9；1.4.1 只改 models.usage 的说明：总计改为全部历史；1.4.0 加了反向调用 ui.imagePreview / renderPdfPage / importInto；1.5.0 订阅整体搬进服务，加了 feeds.add / refresh / setItemSaved / unseenCount、feeds.items 的 orderBy、feeds.update 的 url、设置 rsshub_instance；1.6.0 加了 files.reconcile；1.7.0 加了照片集 photos.* 与阅读计时 progress.saveChapterRead；1.8.0 加了助手每轮检查点 checkpoints.*；1.9.0 把界面剩下的零散读写归并进来（架构 v2 任务 B4）：books.create / setContent / storedText / transcriptRows / findDuplicate / pendingText、books.patch 的导入与位置字段、books.savePages 的 failed、progress.addActiveSeconds、translations.*、topics.legacyGroups、pages.reviewState、files.noteLocalChanges；1.10.0 工具全部在服务执行（架构 v2 任务 B5）：ui.appContext 加可选 full，加反向调用 ui.startTranscription / transcribeState / feedDirectory / fetchFullContent；1.11.0 界面删裸 SQL 通道（B5）：settings.legacyGet / legacySet / legacyRemove，books.delete 落地）。

本文是架构评审「实施编排」任务 1 的产物。它定下知识库服务（后端）对外的全部形状：命令与查询、变更推送、
错误、版本与握手。之后的任务（6 服务进程、7 窄订阅、9 索引搬迁、13–15 工具搬迁、架构 v2 的 B1–B6）只换实现、
不改形状；需要的新形状一律按 §11 加。

## 1. 分层

```
界面（渲染进程）  内置助手（utilityProcess）  本地 MCP  云端中转
        │                │                    │         │
        └────────── ApiClient：call(op, args) / onChange ─┘
                               │
                  知识库服务（utilityProcess，任务 6 起）
        领域模块：pages · topics · files · books/progress/search/chunks/transcribe ·
                  feeds/digests · settings · system/jobs · models · tools
                               │
                 仓储层（SQLite、wiki 文件 + git、钥匙串）
```

- **所有入口用同一套操作**。MCP 工具、助手工具是 `tools.call` 背后的薄外壳：参数解析与给模型的文字留在
  `core/tools`，落地一律调本契约的操作，不直接碰 SQLite、文件或界面的 store。
- **主进程只做路由**：窗口、菜单、权限，启动时把服务的 MessagePort 转交给界面和助手；不转发每条消息。
- **学习计划**在今天的形态里是主题里的页面与交互模块，没有单独的数据面，不单列领域。
- **助手会话**（`agent_start` 等与 `agent-event`）沿用 `core/agent.ts` 的 `AgentHostRequest` / `WenjiEvent`，
  不在本契约里重复。

## 2. 协议（`protocol.ts`）

传输无关的五种消息：`hello` / `hello-ack`（握手）、`request` / `reply`、`cancel`，外加服务推送的
`changes` / `resync`；1.1.0 起加 `chunk`（流式操作的一片）。

- 流式操作（`OpSpec.chunk` 不为空，目前只有 `models.stream`）：服务在最终 `reply` 之前推若干
  `{ type: 'chunk', id, data }`，`id` 是请求 id，`data` 的形状见该操作的 `chunk` schema。客户端经
  `call(op, args, { onChunk })` 收，不给 `onChunk` 就只拿最终结果；处理函数经 `ctx.emit(chunk)` 推。
  取消照常发 `cancel`，服务中止后回 `cancelled`。

- 握手：客户端带编译时的 `API_VERSION`。major 不同拒绝；服务 minor 须 ≥ 客户端 minor。`hello-ack` 带当前
  变更序号 `seq` 与服务实例号 `instance`。
- 发起方 `origin`（ui / agent / mcp / relay / watcher / service）由服务按连接认定，不信消息里的自报。
- 错误一律 `{ code, message, details? }`，调用方按 `code` 分支，不解析文字：
  `invalid_args`、`unknown_op`、`version_mismatch`、`forbidden`、`not_found`、`already_exists`、`conflict`、
  `precondition_failed`、`unavailable`、`timeout`、`cancelled`、`internal`。
- 反向调用：服务可以请求界面做只有界面能做的事（`ui.*`：`ui.appContext`，以及主题工具在服务里执行后还要界面做的看图、画 PDF 页、导入）。界面没开时服务收到
  `unavailable`，按工具自己的降级规则处理。

## 3. 形状约定（`schema.ts`）

- 参数与结果用 typebox 声明，TS 类型由 schema 推导，不手写第二份。参数一律有真 schema、在边界校验；
  结果里照搬 `core/tools/types.ts` 已有接口的（`McpFeed` 等）标为 `Opaque`，只锁类型不做运行时校验。
- 一切形状能 JSON 往返：不用 Map / Set / Date，时间是毫秒数字，可空用 `null`。三条通道（MessagePort、MCP、中转）同形。
- **元数据与内容分开**：列表和推送只带 `PageMeta` / `BookMeta`；正文、封面、目录单独查。
- **阅读进度**从资料里拆出来，成为独立实体 `ReadingProgress`（`progress.*` 与 `progress` 变更），
  阅读时的高频保存不再牵动书库列表。
- 页面身份是 `rel`，资料身份是 `bookId`，主题身份是主题文件的 `rel`（旧分组 `topicId` 只是兼容的一侧）。

## 4. 变更推送（`changes.ts`）

- 一切写入只经服务落盘，落盘后由服务发一个**批次**：`{ seq, instance, origin, requestId, changes[] }`。
  一个命令的全部变更（例如改名主题 = 主题 move + 若干页面 upsert + 反链变化）在同一批里，界面一次应用。
- 实体：`page`、`backlinks`、`entry`（文件夹/原文/替身等非页面项）、`source`（1.3.0，替身与原文快照：rel → 种类 + 书 id）、
  `wikiFs`（1.3.0，见下）、`topic`、`book`、`progress`、`feed`、`feedFolder`、`feedItems`、`digest`、`setting`、`job`。操作：`upsert`（带元数据，直接替换）、`remove`、
  `move`（`from` → `key`）。订阅条目量大，只推 id，客户端按需重查。
- `seq` 在一个服务实例内严格递增、不跳号。客户端发现跳号或 `instance` 变了，就整体重拉。
  `resync`（scope：all / wiki / library / feeds / settings）用于文件监听丢事件、换 wiki 根、迁移跑完。
- `origin` + `requestId` 让发起方认出自己那次写。这取代今天的 `noteExternalWrite`、`refreshWiki` 与
  `reading:digest-written` 窗口事件。
- 界面的增量维护：启动时 `pages.snapshot`（带 `seq`；1.3.0 起还带 `root` 与 `sources`），之后只应用 `seq` 更大的批次。
  快照要在回来的那一拍同步落地（之后到的批次接着应用在它上面），见 `src/stores/wikiIndexStore.ts`。
- `wikiFs`（1.3.0）：文件监听报上来的一批**原始路径**（`key` = 服务当时的 wiki 根，`resync` = 监听断过又接上、paths 是一级文件夹）。
  总在这批路径引起的 page 变更之前发，界面收到时手上的索引就是「改动之前」那一份，外部改动收尾（认挪动、导入、主题改名）据此做。
  路径里没去掉 app 自己的写：自写登记表在主进程，界面经 `wiki_external_paths` 命令过滤（任务 16 去掉主进程写盘命令后跟着搬）。
- `pages.refresh`（1.3.0）：写完盘想马上看到结果的（MCP 回执、改名收尾）请服务立刻对盘、不等监听防抖；
  返回时引起的批次已经在同一条连接上先到了。

## 5. 撞写防护

`pages.write` 必须带 `baseHash`（写之前读到的内容指纹，sha256，与 `wiki_page_state.last_seen_hash` 同一算法）。
当前内容与它不符就拒绝，回 `conflict`，`details` 带最新 `{ hash, version }`。

- 编辑器：保存时带打开 / 上次保存时的指纹；收到 `conflict` 就走现有的「外部改动」提示。
  用户选「保留我的」时以 `baseHash: null` 明知覆盖。
- 助手与外部 Claude（经 `edit_page` 工具）：带它读页面时拿到的指纹。用户在这之间改过，工具拿到 `conflict`，
  按工具规则重读再改，不再静默覆盖用户的编辑。

## 6. 原子命令

标 `atomic` 的命令同时动 SQLite 与 wiki 文件（或多个文件）：`topics.create / rename / delete`、`files.move /
rename / delete`、`books.delete`、`books.moveToTopic`。对调用方的承诺：成功 = 全部生效；抛错 = 什么都没变
（或已回滚），不会返回「做了一半」。批量命令的原子性按单项算，结局逐项返回。实现方（任务 6 起）先写意图日志
再执行，崩溃后下次启动按日志补完或回滚。

## 7. 调用权限

- 查询：所有客户端都能调。
- 写命令：默认 ui / agent / service。**外部客户端（mcp / relay）只能经 `tools.*` 写**：工具带着给模型的规则
  与确认流程，裸命令没有。
- 个别命令更窄：`progress.save`、`progress.addActiveSeconds`、`pages.markReviewed`、`files.noteLocalChanges`、`translations.save / delete`、`system.setWikiRoot` 只给界面。
- `models.*` 不对外部客户端开放（会花用户的模型额度）；`models.agentModel`（会带出 Key）与 `models.recordUsage`
  只给内置助手。

## 8. 设置（`settings.ts`）

`settings.get / getMany / set / remove` 取代各服务直接读写 settings 表。键必须先在 `SETTINGS`（固定键）或
`SETTING_FAMILIES`（`前缀:参数`，如 `transcript_pos:<bookId>`）登记，值按登记的 schema 校验。

- 归属规则：后端或助手要读的进 settings；纯界面的视图状态（侧栏开合、面板宽、标签页）留在 localStorage，
  不进契约。`transcribe.cleanup` 后端要读，迁进 settings（`transcribe_cleanup`）。
- 一次性修复的「做过了」标记（`wiki_layout_v2_done:<root>` 等）不开放给客户端，由任务 10 的迁移器管。
- API Key 仍走钥匙串。

## 9. 过渡方案（已走完，2026-12-07）

当初的四步：① 只加契约不改调用；② 界面先用 `createInProcessApi(handlers, bus, 'ui')` 包成 `ApiClient` 改调；③ 服务进程就绪后换成
MessagePort 实现，调用方不动；④ 任务 7 把 `pages.get` / `pages.list` / `pages.backlinks` / `topics.ofBook(s)` / `books.get` / `progress.get`
包成 `usePage`、`useTopicPages`、`useBacklinks` 这类窄订阅 hook。

现状：四步都已完成，架构 v2 任务 B5 删掉了界面的裸 SQL 通道与工具回界面执行的链路。界面里 `getApi()` 按领域分两路
（`src/services/api/index.ts` 的 `SERVICE_DOMAINS` 走服务，其余进程内），进程内那一路只剩测试与纯浏览器预览在用，连接默认报错、测试接桩。
还留着的过渡物：界面本地补发书库批次的 `entityBridge.ts` / `localChanges.ts`；界面编排、经主进程 `wiki_*` 命令直接写盘的文件操作
（主题改名、资料放进主题等，契约里 `topics.rename`、`books.moveToTopic` 已定形状但没接上）；设置页经 `x.*` 内部操作调服务的几样
（备份列表与恢复、体检报告、按天用量，见 knowledge-service.md 第 4 节）。界面一侧的细节见 [state-navigation.md](state-navigation.md) §1–§2。

## 10. 今天的通道去哪

| 今天 | 契约里 |
|---|---|
| `window.wenji.db.select / execute`（界面 52 个文件约 240 处裸 SQL） | 各领域的查询与命令；预加载里的 `db.*` 已删（架构 v2 任务 B5），界面没有裸 SQL |
| `wenji:cmd` 里的 `wiki_*`、`db_*`、`book_text_*` 等约 150 个命令 | 按领域归入 pages / files / books / system |
| `mcp-tool-call` → 界面 `mcpBridgeService` 执行 → `mcp_tool_result` | `tools.call` 在服务里执行（B5 起全部工具）；界面只答 `ui.*` 反向调用 |
| `wiki:changed`（文件监听）、`noteExternalWrite`、`refreshWiki`、`reading:digest-written` | 变更批次（origin = watcher / agent / …）与 `resync` |
| `transcribe-progress`、`photo-import-progress`、`remote-ebook-progress` 等进度事件 | `job` 变更 |
| `McpToolDeps`（约 60 个成员，半数只在界面实现） | 全部有对应操作，工具改调 `ApiClient` |
| `agent-event`、`agent_*` 命令 | 不变（core/agent.ts） |
| `http.*` 代理、对话框、`openUrl`、更新器、`app:find` 等壳层能力 | 不变，属于主进程外壳，不进本契约 |

## 11. 变更规则（2026-12-07 放宽，架构 v2 任务 C3）

契约 v1.0.0 合入时整体冻结，是为了多条线并行改同一套形状时不互相打架。并行期（架构 v2 第 0–2 批）结束后按「四件拍板的事」第 4 条放宽：
**对外的 `tools.*` 永远稳定，其余内部操作按普通代码演进**。

**对外面：`tools.list` / `tools.call` 与工具本身（`core/tools/defs.ts` 的名字、参数 schema、出参结构）**

- 外部客户端（本地 MCP、云端中转、`.mcpb` 薄桥、用户写的提示词与 skill）依赖它们，而且不随 app 一起升级，所以**只加不改**：
  可以加工具、加可选参数、出参加字段、加 `action` 取值；**不改名、不删、不改已有参数的含义与出参已有字段的形状**。
- 真要淘汰：先在说明里标弃用、老名与老参数照收并在回执里提一句（`edit_page` 收老动作名就是这个做法），至少跨一个正式版再下架；
  下架要用户点头。中英两版说明同步改，`tests/mcpToolDefs.test.ts` 守结构一致。
- 外部客户端的权限口径（§7：只能经 `tools.*` 写）不放宽。

**内部面：其余全部操作、变更批次、设置登记、`x.*` 内部操作**

调用方只有 app 自己的三个进程（界面、内置助手、主进程外壳）加无头 MCP，全部随同一个版本一起发，所以：

- **不再要求单独开 PR**：契约改动可以和用到它的实现、调用方放在同一个 PR 里；也不再限定「只改 `packages/core/src/api/` 与本文」。
- **允许改名、删除、改形状**，条件是同一个 PR 里把所有调用方一起改完（`pnpm tsc --noEmit` 全绿即证明没漏），并在本文 §12 与
  `version.ts` 的版本记录里写一行。不再需要用户逐次点头。
- **版本号照旧升**，握手仍靠它挡住新旧进程混跑（开发时服务与界面热重载不同步、正式版自动更新换一半）：
  只加东西升 minor；改名、删除、改已有形状升 major（握手会拒绝旧客户端，同一个 app 里不会发生，只影响混跑）；只改说明升 patch。
- 撞写防护（§5）、原子命令的承诺（§6）、调用权限（§7）、元数据与内容分开（§3）这几条是**行为约定**，不随冻结放宽，改它们仍要用户点头。
- 设置键：登记表（`settings.ts`）照旧是唯一入口；改键名要配内容迁移或读旧键兜底，因为用户库里存着旧值。
- `x.*` 内部操作可以随时收进正式领域（例如 `x.backup.*` 收进 `system.*`、`x.models.usageByDay` 收进 `models.*`），按上面内部面的规则走。

## 12. 全部操作（124 个 + 8 个反向 `ui.*`，以 `packages/core/src/api/ops/` 为准）

「查」= 查询，「改」= 命令。调用方「全部」= ui / agent / mcp / relay / service / watcher。

| 操作 | 类别 | 调用方 | 说明 |
|---|---|---|---|
| `pages.snapshot` | 查 | 全部 | 全库页面索引的快照：界面启动 / 收到 resync 时拉一次，之后靠 page 变更增量维护。seq 是快照对应的变更序号 |
| `pages.get` | 查 | 全部 | 按 rel 取一页的索引行；没有返回 null |
| `pages.getMany` | 查 | 全部 | 按 rel 批量取；不存在的跳过 |
| `pages.list` | 查 | 全部 | 按条件列页面（条件取交集；都不给 = 全部） |
| `pages.read` | 查 | 全部 | 一页的正文（含页头）与指纹 |
| `pages.backlinks` | 查 | 全部 | 链接到这一页的页面 |
| `pages.nameIndex` | 查 | 全部 | 链接名 → 页面的解析表（编辑器补全、链接解析用）；同名多页时 rels 有多个 |
| `pages.relationMap` | 查 | 全部 | 关系地图（服务里算好的派生数据）；给 topic 只要这个主题范围内的 |
| `pages.refresh` | 改 | 全部 | 1.3.0：让服务立刻对一遍盘，不等文件监听的防抖。给 rels 只重读这几页（不存在的当删掉）；不给就列一次树按修改时间对账。返回时这次引起的变更批次已经发出 |
| `pages.create` | 改 | ui/agent/service | 建一张页面并写进正文：落哪个目录、最终标题由服务按既有起名规则定（撞名带后缀） |
| `pages.write` | 改 | ui/agent/service | 整份写回一页（含页头）。baseHash = 写之前读到的指纹：与当前内容不符时拒绝（conflict），这就是撞写防护；传 null 表示明知覆盖（用户在冲突提示里选了「保留我的」）。commit 默认 true（git 自动提交） |
| `pages.reviewState` | 查 | 全部 | 1.8：一页的编辑者归属与审查快照（wiki_page_state 一行）；没有为 null |
| `pages.markReviewed` | 改 | ui | 把一页当前内容记为已审查（review 回到 clean） |
| `topics.list` | 查 | 全部 | 全部研究主题 |
| `topics.get` | 查 | 全部 | 按 rel 取一个主题 |
| `topics.ofBook` | 查 | 全部 | 一份资料存放在哪个主题（home），以及哪些主题里有它的替身 |
| `topics.ofBooks` | 查 | 全部 | 批量版 topics.ofBook：bookId → 所在主题 rel（待整理为 null）。书库列表一次取齐用 |
| `topics.intro` | 查 | 全部 | wiki 根「主题介绍.md」全文；没有返回 null |
| `topics.legacyGroups` | 查 | 全部 | 1.8：旧分组表（topics）全部行，新建的在前；只给老数据迁移与旧分组名回显 |
| `topics.summaries` | 查 | 全部 | 总结与它所属的研究主题 |
| `topics.create` | 改·原子 | ui/agent/service | 新建主题：主题文件 + 旧分组表一行 + 主题介绍补一行 |
| `topics.rename` | 改·原子 | ui/agent/service | 改名：文件夹、主题文件、旧分组表一起改，并级联改反链与资料归属 |
| `topics.setStatus` | 改 | ui/agent/service | 改主题状态（只动主题文件页头 status 一行） |
| `topics.delete` | 改·原子 | ui/agent/service | 删主题：删文件夹与里面的页面；里面的资料回到待整理，别的主题有替身的交给第一个替身的位置 |
| `files.list` | 查 | 全部 | 一个目录里的文件与文件夹（隐藏项、锁文件跳过）；recursive 连子目录平铺 |
| `files.aliases` | 查 | 全部 | 全库的替身（rel → 指向的资料） |
| `files.mkdir` | 改 | ui/agent/service | 在 dir 里建文件夹（路径必须空着，否则 already_exists） |
| `files.move` | 改·原子 | ui/agent/service | 把一批东西挪进 targetDir；每一项单独原子，结局逐项返回 |
| `files.rename` | 改·原子 | ui/agent/service | 改名：页面连反链一起改；文件夹同层撞名拒绝 |
| `files.delete` | 改·原子 | ui/agent/service | 删一批东西：资料没有别的主题在用才真删；文件夹不空要 withContents |
| `files.addAliases` | 改 | ui/agent/service | 在 destDir 放这几份资料的替身 |
| `files.removeAliases` | 改 | ui/agent/service | 删替身，资料本身不动 |
| `files.noteLocalChanges` | 改·原子 | ui | 1.8：界面自己经主进程改了盘之后的库内记账，一个事务：userEdits（打用户标、推指纹与快照）、snapshots（只改审查快照）、appRewrites（改写：标位不动）、moves（页面状态改键 + 原文位置换前缀）、removed（原文位置置空） |
| `files.reconcile` | 改·原子 | ui/agent | 外部改动（访达、助手 bash）之后对账：认挪动 / 改名 / 增删，盘与库的收尾一个事务做完，返回计划与改写了的页（1.6.0，架构 v2 · W2） |
| `checkpoints.begin` | 改 | agent | 助手一轮开始：提交已有改动作基线，开一条轮；返回 id 与能否撤销（1.8.0，W3） |
| `checkpoints.end` | 改 | agent | 一轮结束：收尾提交，返回本轮改了的文件与挪动 |
| `checkpoints.undo` | 改·原子 | ui | 撤销一轮（挪回、写回基线）；轮后又改过的算冲突，force 覆盖；撤销本身可再撤 |
| `files.import` | 改·长任务 | ui/agent/service | 从外部导入进 destDir：网址、本机文件 / 文件夹、订阅条目。去重同界面；waitMs 内导不完的转后台（结局里 status=background，进度走 job） |
| `books.list` | 查 | 全部 | 全部资料的元数据（不含封面、目录、进度） |
| `books.get` | 查 | 全部 | 按 id 取一份资料 |
| `books.findBySourceUrl` | 查 | 全部 | 按来源网址查已在库的资料 |
| `books.cover` | 查 | 全部 | 封面（base64）；没有为 null |
| `books.toc` | 查 | 全部 | 目录树 |
| `books.rawText` | 查 | 全部 | 纯文本正文；转写类拼成带时间与说话人的文字稿。没有正文返回空串 |
| `books.chapters` | 查 | 全部 | 建索引时切好的章节 |
| `books.pages` | 查 | 全部 | PDF 逐页文字 |
| `books.transcript` | 查 | 全部 | 音视频逐句转写 |
| `books.indexStatus` | 查 | 全部 | 全部资料的索引进度 |
| `books.imagePreview` | 查 | 全部 | 图片资料缩成长边 maxEdge 的 JPEG；转不了为 null |
| `books.storedText` | 查 | 全部 | 1.8：库里原样存的正文（文章 HTML、音视频简介）；不拼转写稿。没有为 null |
| `books.transcriptRows` | 查 | 全部 | 1.8：转写句的原样行（整理文字、自然段号、说话人），阅读页分段用 |
| `books.findDuplicate` | 查 | 全部 | 1.8：导入查重，file_path / source_url / 内容指纹任一命中，返回已有那份的 id |
| `books.pendingText` | 查 | 全部 | 1.8：启动补齐的候选（pdfPages = 没有逐页文字的 PDF；bookText = 落在 wiki 里、有正文的） |
| `books.create` | 改 | ui/agent/service | 1.8：导入落一行资料（可带正文） |
| `books.setContent` | 改 | ui/agent/service | 1.8：整份替换存的正文，可一并改标题 |
| `books.patch` | 改 | ui/agent/service | 改资料的可编辑字段（只给要改的）；1.8 起可改来源、字数、位置（relPath / fileHash / filePath）、格式 |
| `books.delete` | 改·原子 | ui/agent/service | 删一份资料：库里的行、原文文件、索引与向量一起删，引用它的页面降级为纯文字 |
| `books.moveToTopic` | 改·原子 | ui/agent/service | 把资料归到一个主题（挪原文文件 + 改归属）；topic 为 null = 回到待整理。source=user 表示手动归类（AI 以后不挪） |
| `books.savePages` | 改 | ui/agent/service | 整本重写 PDF 的逐页文字（扫描版识字后回写）；1.8 的 failed = 补抽失败记哨兵 |
| `progress.get` | 查 | 全部 | 一份资料的阅读进度；没读过为 null |
| `progress.list` | 查 | 全部 | 全部阅读进度（书库排序、继续阅读用） |
| `progress.save` | 改 | ui | 保存阅读进度。可以高频调（服务合并写入）；只产生 progress 变更，不动 book |
| `progress.saveChapterRead` | 改 | ui | 1.7：记一章的有效阅读秒数与是否算读过（阅读计时，按书 + 章覆盖写） |
| `photos.list` | 查 | 全部 | 照片集里的照片，按拍摄时间升序 |
| `photos.albumVideos` | 查 | 全部 | 照片集登记的视频，按拍摄时间升序 |
| `photos.albumSummary` | 查 | 全部 | 一批照片集的张数、日期范围与封面；没有照片的也有一条（count 0） |
| `photos.createAlbum` | 改 | ui/agent/service | 建一个照片集（books 一行）；放进 wiki 文件夹由调用方随后做 |
| `photos.addVideos` | 改 | ui/agent/service | 登记随照片导进来的视频；已登记过的忽略 |
| `photos.removeVideos` | 改 | ui/agent/service | 视频不再出现在这个照片集（只删登记，音视频资料还在） |
| `progress.addActiveSeconds` | 改 | ui | 1.8：给某一天累加有效阅读秒数 |
| `translations.list` | 查 | 全部 | 1.8：一份资料存下的划词翻译，新的在前 |
| `translations.save` | 改 | ui | 1.8：存一条翻译 |
| `translations.delete` | 改 | ui | 1.8：删一条翻译 |
| `search.library` | 查 | 全部 | 在资料原文里检索（词法 + 语义融合）。bookIds 不给 = 全库可检索的 |
| `chunks.get` | 查 | 全部 | 按 id 取一个段落块 |
| `chunks.ofChapter` | 查 | 全部 | 同一章的全部段落块（原文顺序） |
| `transcribe.start` | 改·长任务 | ui/agent/service | 开一次转写，立即返回；cleanup 不给按用户设置，force 跳过缓存重新识别（会重新计费）；1.2 起可带 audioUrl（没下载的播客，界面解析出的直链）与 durationMs（播放器读到的时长） |
| `transcribe.state` | 查 | 全部 | 一份音视频的转写状态与当前步骤 |
| `feeds.list` | 查 | 全部 | 全部已关注的源（按关注顺序） |
| `feeds.folders` | 查 | 全部 | 全部分类（侧栏顺序） |
| `feeds.items` | 查 | 全部 | 条目流；条件取交集。缺省按到达时间倒序，`orderBy: 'published'`（1.5.0）按发布时间（没有用到达时间）倒序 |
| `feeds.itemsByIdPrefix` | 查 | 全部 | 按 id 前缀找条目（短 ID 解析） |
| `feeds.counts` | 查 | 全部 | 每个源的未看数与今天的条数（今天的上下界由调用方按本机时区给） |
| `feeds.countItems` | 查 | 全部 | 一个源下的条目数与已收录数 |
| `feeds.latestFetchedAt` | 查 | 全部 | 未删除条目里最晚的到达时间 |
| `feeds.unseenCount` | 查 | 全部 | 某时刻之后到达、还没看的条数（1.5.0） |
| `feeds.directory` | 查 | 全部 | 内置精选目录 |
| `feeds.discover` | 查 | 全部 | 从站点 / RSS 地址发现订阅地址；找不到为 null |
| `feeds.fetchFullContent` | 查 | 全部 | 现抓一篇全文；抓不动为 null |
| `feeds.follow` | 改 | ui/agent/service | 关注一个源：登记 → 抓图标 → 首次拉取（历史条目标已看） |
| `feeds.add` | 改 | ui/agent/service | 登记一个源（OPML、目录关注），不发现不拉取；url 已存在报 conflict（1.5.0） |
| `feeds.refresh` | 改 | ui/agent/service | 现在就拉这几个源，拉完才返回（1.5.0） |
| `feeds.unfollow` | 改 | ui/agent/service | 取关：删源与它的条目（已收录的资料不动） |
| `feeds.update` | 改 | ui/agent/service | 改一个或几个源的设置（1.5.0 起可换 url，换了清掉 ETag / Last-Modified） |
| `feeds.createFolder` | 改 | ui/agent/service | 新建分类 |
| `feeds.renameFolder` | 改 | ui/agent/service | 分类改名 |
| `feeds.deleteFolder` | 改 | ui/agent/service | 删分类（里面的源退回未分类） |
| `feeds.setItemsStatus` | 改 | ui/agent/service | 批量改条目状态 |
| `feeds.setItemSaved` | 改 | ui/agent/service | 记下条目收录到哪份资料；bookId 为 null 撤销收录（1.5.0） |
| `feeds.setItemContent` | 改 | ui/agent/service | 补写条目正文（抓回的全文落库） |
| `feeds.refreshDue` | 改·长任务 | ui/agent/service | 把到期的源拉一遍；timeoutMs 内没拉完的转后台 |
| `digests.list` | 查 | 全部 | 全部速递的日期与页头 |
| `digests.read` | 查 | 全部 | 一天的速递全文；没有为 null |
| `digests.write` | 改 | ui/agent/service | 整份写入一天的速递 |
| `settings.get` | 查 | 全部 | 读一个设置；没设过为 null |
| `settings.getMany` | 查 | 全部 | 批量读；结果按键给，没设过的为 null |
| `settings.set` | 改 | ui/agent/service | 写一个设置（值按登记的 schema 校验） |
| `settings.remove` | 改 | ui/agent/service | 删回默认 |
| `settings.legacyGet` | 查 | ui | 1.11.0（B5）：读一条不进登记表的老行（一次性修复标记、API Key 历史明文行、知识地图 v4）的原始文本，键有白名单（`core/service/legacyRows.ts`） |
| `settings.legacySet` | 改 | ui | 写一条老行（原始文本） |
| `settings.legacyRemove` | 改 | ui | 删一条老行 |
| `system.info` | 查 | 全部 | 服务与数据的基本状况 |
| `system.setWikiRoot` | 改 | ui | 换 wiki 根目录：重建索引、重启文件监听，完成后发 resync(all) |
| `system.backup` | 改 | ui/service | 把数据库备份到备份目录（VACUUM INTO） |
| `jobs.list` | 查 | 全部 | 进行中与最近结束的后台任务 |
| `jobs.cancel` | 改 | ui/agent/service | 取消一个后台任务（尽力而为） |
| `models.complete` | 改 | ui/agent/service | 按任务调一次模型，整段返回。没填 Key 回 precondition_failed（details.reason = no_api_key、details.provider） |
| `models.stream` | 改·流式 | ui/agent/service | 按任务流式调模型：边生成边推 chunk，最后回整段结果；取消即中止请求 |
| `models.hasKey` | 查 | ui/agent/service | 某服务商的 Key 是否已配置（不返回 Key 本身） |
| `models.agentModel` | 查 | agent | 助手下拉模型落到哪家服务商、Pi 模型 id、显示名，以及那家的 Key |
| `models.recordUsage` | 改 | agent | 记一条模型用量（助手每轮对话后报一次） |
| `models.usage` | 查 | ui/agent/service | 模型用量：总计、按任务、按模型为全部历史（服务按天落库，重启不清零），明细为本次启动以来最近几条 |
| `tools.list` | 查 | ui/agent/mcp/relay/service | 某个客户端可见的工具清单（名字、说明、参数 schema），说明按语言出 |
| `tools.call` | 改 | ui/agent/mcp/relay/service | 调一个工具。工具的参数校验与错误文字由工具自己负责（结果里给模型看），所以工具层面的失败也是正常返回；只有工具不存在（unknown_op）、超时、取消才走错误 |
| `ui.appContext` | 查 | service | 用户此刻在 app 里看什么（当前页面、选区、打开的资料）——get_app_context 工具的数据源 |
| `ui.imagePreview` | 查 | service | 把一份图片资料转成给模型看的图（长边 maxEdge）；转不出来返回 null |
| `ui.renderPdfPage` | 查 | service | 把 PDF 资料的一页画成图（长边 maxEdge）；画不出来返回 null |
| `ui.importInto` | 命令 | service | 从外部导入进 destDir（manage_files import 的落地），走界面的导入管线 |
| `ui.startTranscription` | 命令 | service | 1.10.0（B5）：开一次转写（transcribe_media）：找书、核对音视频与百炼 Key、没在跑才后台开跑，立即返回 |
| `ui.transcribeState` | 查 | service | 界面这边一份音视频的转写准备状态（取字幕、解析直链还在界面做） |
| `ui.feedDirectory` | 查 | service | 订阅的内置精选目录（跟着界面语言出） |
| `ui.fetchFullContent` | 查 | service | 现抓一篇全文（正文解析要 DOM）；抓不动为 null |

## 13. 模型（`ops/models.ts`，1.1.0）

- 模型网关（`@reading/core/gateway`）跑在知识库服务里：Key 只在服务里（桌面 app 里由主进程从钥匙串读好交给服务），
  客户端只说「任务名 + messages + 选项」。选项里没有 Key，多给字段一律 `invalid_args`。
- 任务名不在契约里枚举：加任务只改网关的 `models.ts`，不升契约；服务不认识的任务回 `invalid_args`。
- 没填 Key：`precondition_failed`，`details = { reason: 'no_api_key', provider }`。
- 内置助手的对话由 Pi 自己发 HTTP，开会话 / 换模型时经 `models.agentModel` 取服务商、模型与 Key，每轮用量经
  `models.recordUsage` 记回服务，用量统一看 `models.usage`。
