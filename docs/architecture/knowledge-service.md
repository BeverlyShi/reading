# 知识库服务进程（后端）

契约见 [backend-api.md](backend-api.md)；本文讲实现：进程怎么起、端口怎么撮合、数据库与仓储、原子命令的意图日志。
架构评审「实施编排」任务 6 的产物。

## 1. 三个进程

```
界面（渲染进程，每个窗口一个）
   │  预加载脚本持有 MessagePort（隔离世界，界面里的脚本摸不到端口）
   │  window.wenji.api（契约）/ invoke 的少数服务内部操作  ── 直连 ──┐
   │                                                                 │
主进程外壳：窗口、菜单、权限、外网代理、对话框、更新器                    │
   │  serviceHost.ts：起停服务、崩溃退避重启、给每个客户端撮合一对端口   │
   │  serviceClient()（origin = service）：照片导入、字幕回写、中转等   │
   │  还没搬进服务的后台活，经它调契约与 x.shell.*（没有裸 SQL）         │
   ▼                                                                 ▼
知识库服务（utilityProcess，dist/service.cjs）
   协议服务端（core/service/server.ts）→ 领域处理函数 → 仓储（SQLite）/ 意图日志
```

- **主进程不执行 SQL**。数据库连接只在服务进程里（`@reading/core/service/node` 的 `openRepository`），
  慢查询只占服务的线程，不再卡窗口、菜单与 IPC。（主进程里唯一的 `node:sqlite` 是 YouTube 登录读 Chrome
  的 Cookie 库副本，与 app 数据库无关。）
- **主进程不转发每条消息**。窗口加载（含刷新）时预加载脚本发 `wenji:service:connect`，主进程建一对
  `MessageChannelMain`，一端连同角色 `ui` 发给服务，另一端经 `wenji:service-port` 交给这个窗口；之后两边直连。
- 发起方（origin）由主进程撮合时定，服务不信消息里的自报。

## 2. 生命周期

- `app.whenReady` 里 `startService()` 先于开窗。服务起来前到达的端口先攒着消息，起来后再接。
- 服务退出（崩溃、被杀）：主进程按 0.5s、1s、2s… 最多 10s 退避重启；起稳（发 `ready`）后清零。
  重启后主进程自己的连接换新端口，并给每个窗口推一个新端口。客户端换端口时，旧端口上没回的请求以
  `unavailable` 拒绝；新握手的服务实例号变了，客户端给订阅者补一条 `resync(all)`。实测从杀掉到界面能查约 0.6s。
- 退出：`will-quit` 里 `stopService()`，服务收到 SIGTERM 先关库再退。

## 3. 客户端（`core/service/portClient.ts`）

`createPortApiClient({ origin })` + `attach(endpoint)`：握手前的调用排队、握手超时回 `unavailable`、
`seq` 跳号补 `resync`、`signal` 取消发 `cancel`、`serveUi` 接服务的反向调用（`ui.appContext`）。

- 预加载脚本用轻量入口 `@reading/core/service/client`（不带契约 schema，参数校验交给服务端）。
- 界面里用 `createBridgeApiClient(window.wenji.api)` 得到 `ApiClient`：contextBridge 传异常只留 message，
  所以桥上回「信封」，这里还原成带 `code` 的 `ApiError`。
- 端点适配：DOM / Node 的 `MessagePort` 用 `fromMessagePort`，Electron 的 `MessagePortMain` 用
  `desktop/src/service/portMain.ts`，测试用 `memoryEndpointPair`。

## 4. 现在服务接待什么

| 通道 | 说明 |
|---|---|
| `settings.*` | 正式实现（`core/service/settings.ts`）。表里存文本：字符串原样、其余 JSON（与老写法同形，不用迁移）；读到不合登记 schema 的当没设过 |
| `system.info`、`system.backup` | 正式实现 |
| `jobs.list / cancel` | 正式实现（架构 v2 任务 B3，见第 14 节） |
| `photos.*`、`progress.saveChapterRead` | 正式实现（架构 v2 任务 B3，契约 1.7.0，`core/service/photos.ts`、`library.ts`）：照片集的库读写与阅读计时，原界面 photoService / bookAnalysisService 的裸 SQL 原样搬来；没有服务进程时界面进程内跑同一份。清点、导入、删照片文件仍在主进程 |
| 1.9 的 `books.create / setContent / storedText / transcriptRows / findDuplicate / pendingText`、`progress.addActiveSeconds`、`topics.legacyGroups`、`translations.*` | 正式实现（架构 v2 任务 B4，`core/service/library.ts`、`translations.ts`）：界面 bookService、bookLocationService、翻译、阅读时长、补抽补生成、转写读侧的裸 SQL 归并成这几样；没有服务进程时界面进程内跑同一份。书库的写经 `libraryDb` 包一层，写了 books / topics 就通知 wiki 索引（原来 x.sql 也这样通知） |
| `pages.reviewState`、`files.noteLocalChanges` | 正式实现（架构 v2 任务 B4，`node/wikiWriteHandlers.ts`，语句在 `core/wikiWrite/localChanges.ts`）：还由界面经主进程直接写盘的流程（编辑器保存、审查、界面一侧的改名 / 挪动），写完把归属、审查快照、原文位置的记账一个事务交给服务；与写入命令排同一条队 |
| `pages.*`（读）、`topics.*`（读）、`files.aliases`、`system.setWikiRoot` | 正式实现（任务 9a，见第 8 节） |
| `pages.write / create / markReviewed / relationMap`、`topics.*` 写、`files.mkdir / move / rename / delete / addAliases / removeAliases` | 正式实现（任务 14a，见第 11 节） |
| `books.rawText / transcript / chapters / pages / indexStatus`、`search.library`、`chunks.*` | 正式实现（任务 15，`node/sourceHandlers.ts`）。取数与无头侧 `core/node/deps.ts` 同一份 SQL，检索与无头侧同一条召回链（向量 + 全文检索 + 精排直接在服务的库上跑）。给模型看的失败（没配向量化 Key、语义检索没跑成）回 `precondition_failed` + `details.reason = 'tool'`，界面 importDeps 还原成 `McpToolError` |
| `transcribe.start / state` | 正式实现（任务 15，见第 10 节） |
| `models.*` | 正式实现（`core/service/models.ts`，任务 11b）：模型网关在服务里跑，Key 由主进程交来（父进程消息 `{ type: 'keys' }`）。界面与助手都经它；助手经主进程给的另一条端口（origin = agent）连服务 |
| `books.list / get / findBySourceUrl / cover / toc / patch`、`progress.get / list / save` | 正式实现（`core/service/library.ts`，任务 16b），写入发 `book` / `progress` 批次。`progress.save` 按资料合并排队中的写入、值没变不写；`BookMeta.version` 是服务实例内计数（表里没有版本列）；`firstOpenedAt` 只记第一次。`books.delete`（1.11，架构 v2 任务 B5）只删库里那部分：`deleteBookWithDegrade` 一条独占事务（全文检索行、订阅条目的「已收录」指向、画布书锚降级），原文文件、图片等库外文件界面清；`moveToTopic` 仍未实现 |
| `feeds.*`、`digests.*` | 正式实现（架构 v2 任务 B2，见第 13 节）。`feeds.directory`、`feeds.fetchFullContent` 例外，仍在界面进程内（不碰数据；目录跟界面语言、全文要 DOM） |
| 其余契约操作 | 回 `unavailable`，界面仍走进程内适配器 |
| `settings.legacyGet / legacySet / legacyRemove` | 1.11（架构 v2 任务 B5）：不进登记表的老行（一次性修复标记、API Key 历史明文行、知识地图 v4），键白名单在 `core/service/legacyRows.ts`，只给界面 |
| `x.shell.*` | 主进程外壳的库读写（架构 v2 任务 B5，`core/service/node/shellOps.ts`）：照片插入 / 文件位置 / 改位置 / 删除 / 清点 / 按源文件夹找集、字幕与清洗回写、音频位置、文字版取数。语句写死在服务里，只给 `service`。过渡期的 `x.sql.*` / `x.cmd` 已删，界面与主进程都没有裸 SQL |
| `x.backup.list / restore`、`x.doctor.report`、`x.models.usageByDay` | 设置页「数据」一节用（任务 A3 / B6，见 §5.2、§6b）。界面经 `invoke('backup_list' / 'backup_restore' / 'doctor_report' / 'model_usage_by_day')`，预加载脚本直接转给服务。契约已放宽（C3，backend-api.md 第 11 节），可以随时收进 `system.*` / `models.*` |

`x.*` 不进契约、不做 schema 校验，只按调用方放行（`x.shell.*` 只给 `service`，其余 `ui`、`service`）。

## 5. 仓储与队列

`openRepository()`：一条 node:sqlite 连接 + 一个队列。

- `repo.db`：每条语句单独排队（领域处理函数用）。
- `repo.exclusive(fn)`：独占队列跑一段（多表事务命令在 BEGIN 与 COMMIT 之间有 await，必须独占）。
- `repo.executeBatch(statements)`：一个事务里跑完一批，支持 CAS（`expected_rows`）。
- 主进程那边要原子写多条，一律用 `executeBatch`，不要自己 BEGIN / COMMIT（跨进程的事务没法保证独占）。

### 5.1 备份与原子落盘（任务 A2，`core/service/node/backups.ts`）

数据目录 `backups/` 下三类，全部 `VACUUM INTO` 到隐藏临时名再改名（看得见的备份一定完整）：

| 目录 | 何时 | 保留 |
|---|---|---|
| `backups/` | 手动：`system.backup`、「开始整理」前 | 不自动清理 |
| `backups/pre-migration/` | 服务启动发现要跑 schema 迁移（库版本 > 0）时先备份，文件名带迁移前版本 `reading-sby-v<from>-<时间>.db` | 最近 3 份 |
| `backups/daily/` | 启动 2 分钟后、30 秒没有请求时看今天有没有，没有就备一份；之后每小时再看 | 最近 7 天各一份 + 再往前 4 周各一份（≤ 11） |

迁移前备份失败：`startKnowledgeService` 抛 `MigrationBackupError`、一条迁移都不跑；进程入口（desktop `service/entry.ts`）
不退出，改起 `startBlockedService`：`system.info` 报 `ready: false`，其余契约操作回 unavailable，主进程的 `x.shell.*`
回备份失败的原因。用户腾出空间后重启再来。

### 5.2 从备份恢复（任务 B6，`core/service/node/restore.ts`）

只恢复数据库（书库、设置、阅读进度、模型用量……），wiki 页面文件不动（有自己的 git 历史）。库只有服务一个连接，所以分两步、中间重启服务：

1. `x.backup.restore { kind, name }`（kind：manual / daily / pre-migration / pre-restore，name 必须是那个目录里认得出的备份文件名）：
   只读打开备份做 `quick_check`、读 schema 版本（比本份代码新则拒绝）；把当前库 `VACUUM INTO` 到 `backups/pre-restore/`
   （最近 5 份，「反悔」就是再从这份恢复）；落待办 `service/restore-pending.json`；回执送出后调 `requestRestart`——
   desktop 的服务入口关库、以退出码 4（`EXIT_RESTART`）退，主进程立刻重拉（不算崩溃、不退避）。界面 1.5 秒后整页重新载入。
2. 下次启动拿到实例锁之后、开库之前 `applyPendingRestore`：再检查一遍备份，拷到 `reading-sby.db.restore-tmp`、fsync，删旧库的
   `-wal` / `-shm`（留着会被当成新库的日志回放），改名顶替。结局写 `service/restore-last.json`（设置页显示一天），待办删掉；
   出错库原样不动、结局记失败。随后照常 schema 迁移（备份更旧时迁移前还会再备份一次），并以 `restore` 为由跑一次体检。
   诊断日志：`restore-requested`、`restore` / `restore-failed`。

wiki 落盘：`wikiWriteFile` 的普通页面 / 数据文件分支与主题原生文档一样经 `atomicWriteFile`（同目录 `.page-write-*.tmp`、fsync、改名；
`.` 开头的名字文件监听、列树、索引都不看）。写到一半出错原文件不变。

内容迁移的回滚点：`ContentMigrator.runFor` 在每轮第一个真要跑的迁移之前调 `wikiSnapshotTag(root, 'pre-content-migration-v<版本>')`
（`core/wiki/index.ts`）：提交现状、在 HEAD 打轻量标签；同名标签已指着别的提交就加 `-2`、`-3`，最早的回滚点不覆盖。打不上整轮不跑。
盯着的重跑（`sweepFor`）在第一条要挪文件的事务前打 `pre-content-sweep-<迁移 id>`；只改登记表的对回（`snapshot: false`）不打。

## 6. 原子命令的意图日志（`core/service/node/intentLog.ts`）

契约里标 `atomic` 的命令同时动 SQLite 与文件，SQLite 事务管不到文件。做法：

1. 命令把 op + 已解析好的全部参数写成意图文件（`<数据目录>/service/intents/*.intent`），fsync 后才动手。
2. 计划是一串步骤（`do` / `undo`），每做完一步追加一行 `done`；做完提交点（`commitAfter`）追加 `committed`。
3. 提交点前出错：逆序撤销已做的和做到一半的那步，抛 `AtomicError(rolledBack)`。
   提交点后的收尾出错：照样算成功，下次启动补完。
4. 启动时先登记全部计划构造器，再 `recover()`：已提交的补完收尾，没提交的回滚。

对计划的要求：构造器是参数的纯函数（恢复时按日志里的参数重建同一份计划）；`do` / `undo` 都幂等，
`undo` 能处理「这步没做 / 只做了一半」。各原子命令随领域搬进服务时登记（任务 9 / 14 起）。

**杀进程测试**（`core/service/__tests__/crashRecovery.test.ts`，任务 A3）：真起一个服务子进程（`node --import tsx`
跑 `__tests__/fixtures/crashChild.ts`），对主题改名、文件挪动、删书、资料归主题四条命令，在意图日志每次落盘之后
SIGKILL，再在同一份数据上重启服务，断言「要么全生效、要么没发生」、体检零不一致、git 干净、无残留意图 / 临时文件。
崩溃开关是 `intentLog.ts` 里仅测试用的环境变量 `READING_TEST_INTENT_KILL_AT=k`（第 k 次落盘后自杀，0 = 刚写完意图头），
不设时什么都不做。新的原子命令（14b 的工具、books.delete / moveToTopic）进服务后往 `CASES` 里加一条。

## 6b. 数据体检（任务 A3，`core/service/node/doctor/`）

一组只读检查，每项对应一条「两处存储必须一致」的规则；自动修复只限派生物与垃圾，绝不删改真源：

| 检查（id） | 不一致时 |
|---|---|
| 资料原文在盘上（`source-files`） | 报告 |
| 页面状态行对应的页面存在（`page-state`） | 删孤儿行（10 分钟内写的不动） |
| 替身指向的资料存在（`aliases`） | 报告 |
| 分块 / 向量 / 全文检索相符且指向存在的资料（`chunks`） | 删孤儿与重复行，按书补全文检索 |
| 主题文件夹与分组表 `topics` 一一对应（`topics`） | 报告 |
| 没有遗留的意图文件与临时文件（`leftovers`） | 删超过一天的（删意图前把 op / id 记进诊断日志） |
| wiki 的 git 没有超过一小时未提交的改动（`git`） | 补提交；顺手删超过 10 分钟的 `.git/index.lock`；有写到一半的临时文件时这次不提交 |
| 数据库完整性（`integrity`） | 报告（每周那次 `integrity_check`，其余 `quick_check`） |

只报告的项有发现时隔 3 秒复查一遍再定论（挡掉「命令做到一半」的瞬时状态）。什么时候跑：启动时意图日志恢复了东西之后、
schema 迁移之后（新装不算）、内容迁移改了页面之后、每周一次空闲时（2 分钟没请求；过期一天还不空闲就照跑）。
结果：一条 `doctor` 诊断日志（各项状态与计数），有发现的项各一条 `doctor-finding`（最多 5 个样例路径，不含正文）；
最近一份报告落在 `<数据目录>/service/doctor-last.json`。内部查询口 `x.doctor.report`（ui / service 可调；
`{ run: true }` 现跑一次），设置页「数据」一节显示上一份报告一行（不弹窗，可点「现在检查」）。从备份恢复之后也跑一次。`startKnowledgeService({ doctor: false })` 关掉自动跑（测试用）。

临时文件的命名口径在 `doctor/checks.ts` 的 `isWriteTempName`；新的原子写换了临时文件名要在那里补上。

## 7. 诊断

服务里的调用记录（操作名、发起方、耗时、错误码，不记参数内容）：失败与超过 500ms 的慢调用写诊断日志；
意图日志的恢复结局也写进去。

写入流水（任务 B6，`core/service/node/writeLog.ts`）：每个写操作一条 `write`——操作名、发起方（ui / agent / mcp / relay / service）、
结局（ok、错误码）、耗时，以及从参数里挑出的路径（只看 path、from、to、rel 这类字段名，最多 10 个）；不记正文。范围是契约里的
command（`models.*` 除外，它们有 `model-call`）、主进程外壳的 `x.shell.*` 写操作、`x.backup.restore`。

模型用量（任务 B6，`core/service/modelUsage.ts`）：计量器每条记录按「本地日期 × 任务 × 服务商 × 模型」累加进 `model_usage_daily`
（schema v115），`models.usage` 的总计 / 按任务 / 按模型从表里算（全部历史，重启不清零），`recent` 明细仍是本次启动的内存。
`x.models.usageByDay { days }` 给每天的合计（设置页「今天 / 近 30 天」那一行）。

### 7.1 探针与排队（任务 B1）

- 仓储队列两级（`node/repository.ts`）：请求处理函数里发起的算交互，服务自己发起的（每日备份、体检、内容迁移、
  索引冷启动与监听重建、转写写库）和没有上下文的访问算后台；同级先来先跑，后台等满 1s 不再让。界面发起的大请求
  （`BULK_OPS`：`search.library`、`system.backup`）按后台排。归属靠 `node/callContext.ts` 的 AsyncLocalStorage。
- 队列连续跑满 8ms 让出一次宏任务：否则任务在微任务里一个接一个完成，端口消息进不来，刚到的请求连排队的机会都没有。
- 索引冷启动 / 全量重建每解析 25 页让出一次（`buildWikiIndex` 的 `yieldEvery`），让出期间别人看到的是上一版 files / review。
  内容迁移本来就逐页 await 读盘，不另加。
- 探针（`node/probe.ts`）写诊断日志：`service-health` 每分钟一条（事件循环延迟 p99 / 最大、交互请求仓储排队 p95 / 最大、
  后台排队、最长仓储任务；空闲分钟不写）；`loop-stall` 事件循环一次被占超过 100ms（带在跑的请求和刚跑完的最长任务）；
  `queue-hold` 一个仓储任务超过 100ms；`call-queued` 一个请求在仓储里排队超过 100ms（带 queueMs / dbMs）。
  慢调用 `slow-command` 也带上 queueMs / dbMs。请求在端口里「进不了门」那段不在 queueMs 里，看 loop-stall。
- 场景与数字见 `scripts/perf/README.md`「服务排队场景」。
- **要不要建计算线程（B1 结论，2026-12-07）**：合成库（20 本 × 1200 段，137MB，云端 4 核）上，全库检索中打开一页 p95 从 967ms
  降到 376ms（`pages.read` 多次 IO 往返被放大），每日备份中存进度 321ms（`VACUUM INTO` 同步占 350–450ms），都超过 50ms 预算，
  落在方案三档表的第三档：**倾向另开 B1b 建计算线程**（只读连接，接管向量检索、备份、体检）。真实库的数字还没测，
  等在用户 Mac 上用 `--data-dir` 补测后再定开不开 B1b。

## 8. wiki 页面索引（任务 9a）

服务自己扫描 wiki 根、解析页面、监听文件变化，在内存里维护索引，按页增量更新，并按实体推变更批次。
代码：`core/service/node/wikiIndex.ts`（`WikiIndexService`）、`wikiHandlers.ts`（契约处理函数）；
解析与装配是 `@reading/core/wikiIndex`（从界面 `src/services/wiki/` 搬来的纯函数，界面原位置只留再导出）。

- **无头也建好**：`startKnowledgeService` 迁完库就起索引（不挡 `ready`），界面没开也照样建、照样监听。
  索引类查询自己等冷启动建完（`wiki.ready`）。
- **数据来源**：wiki 根是 settings 的 `wiki_root`（改了就换根重建，发 `resync`）；页面来自盘（`wikiListTree` /
  `wikiReadFile`，原生主题 JSON 映射成 `主题.md`）；原文位置是 `books.rel_path`；指纹（sha256，与
  `wiki_page_state.last_seen_hash` 同一算法，主题按原生 JSON 算）、编辑者、审查快照来自 `wiki_page_state`。
- **一条队列**：冷启动、监听的一批、换根、库写入引起的重查都排队执行，变更批次与内存索引始终一致，
  `pages.snapshot` 的 `seq` 正好对应它给的页面。
- **增量**：监听报上来一批 rel。全是 `.md` 且没有主题文件增删 → 只重读这几页，整批装配一次
  （`applyWikiIndexUpdates`）；有文件夹挪动 / 删除、主题新建 / 删除 → 列一次树按 mtime 对账，只读变了的。
  之后把新旧两份元数据逐页比，变了的发 `page upsert / remove`、反链集合变了的发 `backlinks upsert`（完整列表）、
  主题变了的发 `topic upsert / remove`，一批 `origin = watcher`。
- **库写入之后**：书库的写（`libraryDb` 包的 books.* / photos.*、`books.delete`、主进程的 `x.shell.*`）之后通知索引
  （`noteDbWrite`，合批 50ms）：原文位置、主题 id 重查，状态行按语句参数里的页 rel 重读那几页。
- **和界面的口径差异**：原生主题文档的正文，界面用编辑器的 `docToMarkdown`（逐字节保真），服务用 core 的轻量转写
  （`nativeDoc.ts`），只保证链接与摘要算出来一样（`wikiIndexCoreParity.test.ts` 对拍）。审查状态服务按「正文与快照
  在去掉块 id、行尾空白、多余空行后是否相同」判，界面的 reviewEngine 再细一层（按块 diff），审查引擎随任务 14 搬进
  core 后合成一份。
- **编辑者对账**（任务 9b 从界面 `pageAttribution.reconcile` 搬来，口径不变）：每读到一个文件就和 `wiki_page_state` 比指纹——
  库里没有 = 盘上凭空出现，打 AI 标；指纹变了 = 不是 app 存的那一版，打 AI 标；指纹没变而用户写过、还没审查快照的，补成快照。
  语句攒一批写库，结果直接进 `PageMeta.editedBy`。
- **给界面的**（任务 9b）：界面只拉 `pages.snapshot`（带 `root`、`sources`）+ `topics.list`，之后收 page / backlinks / topic / source 批次；
  文件监听的原始路径另发 `wikiFs` 变更（在页面变更之前），界面拿它跑外部改动收尾；写完盘要马上看到的调 `pages.refresh`。
  界面那边：`src/stores/wikiIndexStore.ts`（镜像：由 entityCache 拼回老形状的 WikiIndex，派生表只在相关页变了才重算）、
  `src/hooks/useWikiWatcher.ts`（wikiFs → 主进程 `wiki_external_paths` 去掉自写 → 外部改动收尾）。
  主进程为界面开的第二个监听（`desktop/src/wikiWatcher.ts`）、界面的 `buildWikiIndex` 运行时调用、`refreshSoon` /
  `updatePageSoon` 防抖、切回窗口整库重读都已删掉。审查两态在任务 14 合一前仍由界面 reviewEngine 细判，
  只对服务粗判为 dirty 的页读正文。
- **性能**（`pnpm perf --only serviceIndexCold,serviceIndexChange`，固定测试库 117 页含 200 节大页面，云端 4 核）：
  无头冷启动到索引建好中位约 50ms；外部改一页到批次到达 p95 约 308ms，其中 300ms 是监听防抖，服务自己处理约 2–6ms
  （200 节大页面也一样）。

## 9. wiki 内容迁移（`core/service/migrations/`）

wiki 文件内容（页头格式等）的演进有自己的版本号，和 SQLite 的 schema 版本分开（架构评审任务 10）。

- **版本号**：每个 wiki 根一行设置 `wiki_content_version:<root>`，只有服务读写（不在契约的设置登记表里，客户端碰不到）。
- **什么时候跑**：服务 ready 之后在后台跑一轮（不挡启动；没有任何界面连上也照跑，助手与本地 MCP 读到的就是迁过的数据），
  界面经 `settings.set` 换 `wiki_root` 时再跑一轮。版本已是最新只读这一行设置，不列树、不读页面。
- **怎么跑**：`CONTENT_MIGRATIONS` 按版本排好，跑当前版本之后的每一个。全部页面迁成功才把版本推到这一版；有页失败
  （写诊断日志 `content-migration-failed`）或前提不满足（`ready()` 为假）就停在它之前，后面的照跑（迁移都幂等），
  下次启动从停下的那一版接着。每个迁移有改动时提交一次 git；改过的路径进服务索引、发 service 名下的变更批次；结局写 `content-migrated`。
- **挪文件的迁移**：`ctx.plan(message, p => …)` 拿第 11 节的规划器（`Planner`）规划一条写入事务，经 `wikiWriteHandlers.runPlan`
  和写入命令排同一条队执行（意图日志 `wiki.txn`，要么全成要么全回滚），动到的路径进索引、批次记在 service 名下，挪动合成 move。
  每篇 / 每个主题一条事务，一个失败不拦别的（`ctx.fail` 记失败，版本不前进）。
- **迁完还盯着**（`ContentMigration.watch`）：外部 AI 照老规矩又写出老结构（文件监听报上来、或写入命令写的路径匹配 `watch.matches`），
  或有挪动（任意批次里带 move，`watch.onMoves`），合批 500ms 后只重跑这一个迁移，版本号不动；重跑里失败的项本次会话不再试，下次启动再迁。
- **改页面**：`ctx.rewrite(rel, transform)` 经意图日志 `content-migration.rewrite-page` 两步生效：先把
  `wiki_page_state` 的指纹推到改写后（审查快照用同一 transform 改写），再写文件。文件监听在主进程，服务写盘对它是外部改动，
  界面对账时指纹已经一致，就不会记成 AI 编辑、也不出待审查。写盘前再读一次，内容已被别人改过就不写、回滚指纹，记为失败。
- **页面认定**：迁移自己扫一遍（`scan.ts`，与界面索引同口径），任务 9 把索引搬进服务后改用正式索引。

| 版本 | 迁移 | 说明 |
|---|---|---|
| 1 | `page-relations` | 页头去掉老 `relations`：总结的 parent 换成 `topic`，其余关系搬进正文末尾「相关：」一行（英文界面 `Related:`） |
| 2 | `retire-knowledge-pages` | 去掉退役的 `type: concept / entity`，`book_ids` 改成正文开头的书引用；CLAUDE.md 去掉对应规则。前提：根已是主题即文件夹布局 |
| 3 | `legacy-source-pages` | `sources/X.md`（内容总结）迁成总结：新布局落进书所在的主题文件夹（不在主题里进 `待整理/`），老布局落 `输出/` 并写页头 topic；去 `book_id`、正文开头补书链接；反链、待办、主题介绍跟着改，状态行改键。盯着 `sources/*.md` |
| 4 | `learning-plan-folders` | 老结构学习计划（`<主题>/.data/plan.json`）装进计划文件夹：指南与单元挪进去，写 `plan-<id>` / `progress-<id>` 与登记表 `plans`，老数据改名 `.bak`；每次跑顺带把改了名的计划文件夹对回登记表。盯着 `.data/plan(s).json` 与挪动 |
| 5 | `claude-md-sections` | wiki 根 CLAUDE.md 分成 app 维护区（两个注释标记之间：规范全文 + 指纹 + 语言，`core/wiki/claudeMd.ts`）与用户区。逐字等于历史模板整份换新；改过的按二级标题切节，模板里有的节由维护区接替，不认识的节与「记住的事」原样进用户区；拆之前整份备份到 `.reading/backup/CLAUDE-<时间>.md`。版本过了也盯着 CLAUDE.md，且每次服务起来再跑一遍（`watch.onStart`）：规范更新只换维护区；维护区被改过（指纹不符）先把改过的那份降级标题挪进用户区再换新。要等布局整理完（老布局停在 4）。新根播种直接写新格式。内置助手每轮带整个用户区（`claudeMdForAgent`） |

界面跟随这些批次（标签、最近、固定主题按 move 换键）随任务 14b 一起做；界面的树与索引照旧
跟着服务批次更新。老数据改名 `.bak` 时，正开着那个计划模块的界面可能把它当外部删除出一张批注卡（启动时迁移先于打开页面，实际很少遇到）。
一次性标记还有布局整理、原文补存、主题介绍升级等界面里的修复在用，经 `settings.legacy*` 读写（`src/services/api/legacySettingsRows.ts`），随它们搬进服务再收。

新增一个迁移：在 `migrations/` 里写一个 `ContentMigration`（版本号取下一个整数，`run` 必须幂等），加进 `CONTENT_MIGRATIONS`，
测试照 `__tests__/contentMigrations.test.ts`（只改内容）或 `structuralMigrations.test.ts`（挪文件）用老库样本起服务验证。

## 10. 转写（任务 15，`core/service/node/transcribe/`）

识别本身在服务里跑：`transcribe.start` 做完前置检查（书在不在、是不是音视频、百炼 Key、是否已在跑）立即返回 `jobId`，
之后后台：本地媒体 → 抽音频（macOS afconvert）→ 上传百炼临时存储 → 提交 → 轮询 → 取结果 → 写 `transcript_segments`
→ 按 `settings.transcribe_cleanup`（缺省整理；参数 `cleanup` 优先）让 DeepSeek 补标点、分自然段（红线①：逐批校验句子边界，
逻辑在 `@reading/core/transcribe` 的 `cleanupSegments`）→ 回写 `clean_text / paragraph`。结果按「模型 + 文件指纹」缓存（缓存目录
与以前主进程同一个），同一文件重转不计费。

- **进度**：`job` 变更（`kind = transcribe`，`subject = bookId`），`label` 是界面语言的那句话，完成时带计费（「转写完成 · 计费时长 12 分钟」）。
  界面 `bookStore.runTranscription` 跟着 job 变更更新卡片进度、出完成 / 失败提示、刷新文件夹里的转写稿。
- **没下载的播客**：音频直链要解析播客页面（DOMParser，只能在界面），界面解析后作为 `audioUrl`（契约 1.2）交给服务；
  服务下载到缓存、写回 `books.media_path`，用重定向后的直链识别（不上传）。
- **还在主进程**：YouTube 取字幕与下纯音频（yt-dlp、借 Chrome 登录），下好音频后界面再调 `transcribe.start`；字幕那条的清洗
  仍在界面（同一份 `cleanupSegments`，经 `write_transcript_cleanup` 回写）。播客导入后只下载不转写的 `download_media`、
  播放前放行的 `allow_media_file`、删书清缓存的 `remove_transcribe_cache` 也还在主进程（共用 `transcribe/media.ts`）。
- **Key**：同模型网关，服务不读钥匙串，用主进程交来的那份（`serviceHost.ts` 的 `modelKeys` 加了百炼 `dashscope` 与硅基流动 `siliconflow`），
  设置里改了 Key 主进程再交一次；每次开转写现取，换了 Key 下一次就用上。
- 测试：`service/__tests__/importTools.test.ts`（百炼与模型用桩，抽音频换成拷文件）。

## 11. wiki 写入命令（任务 14a）

代码：规划在 `core/wikiWrite/`（`@reading/core/wikiWrite`），执行与契约实现在 `core/service/node/wikiTxn.ts`、`wikiWriteHandlers.ts`。
服务接待 `pages.write / create / markReviewed / relationMap`、`topics.create / rename / setStatus / delete`、
`files.mkdir / move / rename / delete / addAliases / removeAliases`；界面 `getApi()` 经 `SERVICE_OPS` 把这几个操作送进服务
（pages / topics / files 领域整个搬进服务是 9b 的事，届时删掉 `SERVICE_OPS`）。

- **一条命令 = 规划 → 事务 → 批次**。规划器（`Planner`）读服务里的索引、文件树、书库、`wiki_page_state`，把挪动、改写、
  新建、删除、SQL 攒成一个可序列化的 `WikiTxn`；挪动之后的步骤看到的是挪完的样子（同一页先改路径引用、再改名字链接）。
  事务经意图日志（op `wiki.txn`）执行：提交点前建文件夹 / 建页 / 改页 / 删页 / 挪动 / SQL 都能撤，之后是收尾（删整个文件夹、
  删原文、删书、删分组行、左栏顺序、地图坐标、git 提交），幂等、失败下次启动补完。写完动到的路径立刻进索引，
  批次记在发起方名下（origin + requestId），挪动合成 move 变更，非页面路径发 entry 变更。命令排一条队。
- **撞写防护**：`pages.write` 的 `baseHash` 与盘上现在的指纹不一致就拒绝（`conflict`，文字告诉调用方重新读再改）；
  `null` = 明知覆盖。改链接这类顺手的改写是 soft：那一页被别人改过就跳过这页，不拦整条命令。
- **归属**：origin 为 ui 的写记人工编辑（推审查快照），agent / mcp / relay 记 AI 编辑；先推指纹再写盘。
  改链接按界面原口径（改名级联记人工编辑，路径引用改写只推指纹）。
- **git**：命令收尾提交一次；`commit: false` 的写（编辑器自动保存）停笔 6 秒同一个根统一提交。
- **自动保存**（`useWikiAutoSave`）：带着基线（编辑器知道的盘上那一版）走 `pages.write`；撞写转成 `noteExternalWrite`，
  编辑器挂撞写提示条、暂停自动保存；「保留我的」= `forceNextWikiWrite`，下一笔 baseHash 为 null。没有服务（测试、浏览器预览）照旧直写。
- **内置助手的 write / edit**（架构 v2 · 助手写入经服务 W1，`packages/agent/src/tools/wikiWriter.ts`）：改 wiki 页面、主题介绍、
  速递、组件页、根 CLAUDE.md（`wikiFileKind` 认得的 .md）时，经助手自己的服务端口（origin agent）先 `system.info` 核对根没换、
  再 `pages.write`（`commit: false`，停笔统一提交）。会话记「读过的版本」（read 读 wiki 页面、edit 读原文、写成功各记一笔）：
  edit 带它这次读到的指纹；write 覆盖已有页面必须读过、带表里的指纹，没读过就拒绝；新建不带指纹，发出前确认盘上没有
  （服务那边 null 是明知覆盖）。格式检查与速递规范化在落盘前做，只写一次。服务重启拿到 unavailable 等 1 秒重试一次，
  不退回直写；断线前其实已写进去的当写成。命令行、评测台没有服务端口，直写，但同样守指纹。bash 的挪 / 删仍直接动盘，事后对账（下一条）。
- **外部改动对账 `files.reconcile`**（架构 v2 · W2）：访达、助手 bash、外部客户端直接动了盘之后，盘与库那一侧的收尾在服务里
  一个事务做完——认改动（`core/wikiWrite/externalChanges.ts` 的 planExternalChanges，原在界面）、状态改键 / 原文位置 / 写死路径的
  引用（Planner.relocate `onDisk`）、`[[旧名]]` 改新名、主题文件夹改名 / 删除 / 新冒出来的收养、主题介绍状态同步、原文指纹
  （`core/wikiWrite/externalReconcile.ts` 规划，`core/service/node/externalReconcile.ts` 端口与 ReconciledMemory）。
  「改动之前」的索引：服务监听每批先记下应用前的索引（保留 30 秒，`WikiIndexService.indexBefore`），调用方另给它知道的文件与文件夹。
  两个调用方：助手每条 bash 前后各列一遍 wiki 目录（跳过隐藏目录，超过 2 万条不列），有变化就调，结果摘要附在命令结果后告诉模型
  （`packages/agent/src/tools/bashReconcile.ts`）；界面监听收到 wikiFs 批次也调，再只做界面自己那份（界面状态改键、刷新树、
  通知开着的页、导入新放进来的原文、提示文件不见了）。同一批改动先后被两方对账只做一次（ReconciledMemory 记 60 秒）。
  编辑者归属见下一条（W3）。
- **助手每轮检查点与撤销 `checkpoints.*`**（架构 v2 · W3，契约 1.8.0，表 `agent_checkpoints` schema v116）：内置助手每轮开始调
  `checkpoints.begin`，服务先把 wiki 里已有的改动提交一次作基线，开一条「轮」（`TurnTracker`，`core/service/node/checkpoints.ts`）；
  轮内 origin agent 的写入、对账（bash 挪 / 删）记下动过的路径与挪动，停笔提交暂缓。`checkpoints.end` 收尾提交，返回本轮改了哪些文件，
  界面在助手回复下挂「撤销这一轮」。`checkpoints.undo`：先反着挪回（Planner.relocate，反链一起改），页面按基线内容写回 / 删掉 / 重建
  （经规划器，origin ui），其他文件按基线字节写回；轮后又被改过的文件算冲突不动，`force` 再覆盖；git 忽略的原文找不回（not_in_history）。
  撤销本身也是一个检查点，可以再撤（重做）。会话从盘上重新载入后检查点条不显示（只在当次界面里）。
  **编辑者归属**：监听看到没人认领的改动，有助手轮开着算 AI，否则算用户（新页标用户编辑、记审查快照）。
- **原文快照只读**（R2，规范 r:08）：页头 `type: source` 的网页正文 / 转写稿，AI（origin 不是 ui）经 `pages.write` 或规划型命令（Planner.write kind ai）改它一律拒绝（precondition_failed，文字让模型另写总结引用它）；用户在界面里改不拦。判定 `wikiWrite/messages.ts` 的 isSourceSnapshotText（老布局 `sources/` 下是内容总结，不算）。
- **主进程监听**：服务写的盘在主进程的监听看来是外部改动。主进程订阅服务批次，把 origin 不是 watcher / service 的批次里
  动过的路径登记成自写（`serviceWriteRels`），监听在防抖结束时再比一次丢掉（`core/wiki/watch.ts`）。
- **从界面搬来的纯规则**（界面原位置再导出，一份代码）：审查引擎 `core/review/`、名字解析 `wikiIndex/names.ts`、
  改链接 `wikiWrite/linkRewrite.ts`、主题介绍改写、左栏顺序改写、页头定点回写、地图坐标改键 `wikiWrite/mapRemap.ts`、
  关系地图 `wikiIndex/relationMap.ts`。服务索引的审查状态因此与界面同一口径。

还没做（14b 与之后）：左栏文件树与主题首页的建 / 挪 / 改名 / 删仍是界面进程里的老流程（`topicFileOps` 等），改调这些命令后删掉；
助手工具仍经界面的 `topicDeps`（只在写页时比对读到的指纹），工具搬进服务执行后改由 `pages.write` 带 baseHash；
界面跟随非界面来源的写入批次（刷新树、按 rel 记的界面状态换键、待办重读）随 14b 一起做；
真删书时数据目录里的文章图片、转写缓存服务删不到（主进程命令），留给 books.delete。

## 12. 工具在服务里执行（任务 14b 起主题四件，架构 v2 任务 B5 起全部）

对外的全部工具整件在服务里跑（`core/service/node/toolHandlers.ts`，契约 `tools.call`，按名分发是 `core/tools/run.ts`）。
订阅与速递调服务自己的 `feeds.*` / `digests.*`；界面才做得了的步骤（现场、看图、画 PDF 页、导入、转写准备、订阅内置目录与现抓全文）
反向问界面（`ops/ui.ts`，界面的处理函数在 `src/services/api/uiHandlers.ts`）。工具不再推给界面执行，`mcp-tool-call` / `mcp_tool_result` 已删。

- **谁连过来**：内置助手经自己的服务端口（origin = agent，`packages/agent/src/toolService.ts` 包住 callApp）；
  本地 MCP（/mcp/call）与云端中转由主进程 `toolDispatch.dispatchTool` 分别用 `serviceHost.toolClient('mcp' | 'relay')` 的连接转交。
- **依赖**：书库、订阅、原文走无头那套 `createNodeToolDeps`；页面清单、关系地图取服务里的索引；写入一律调服务自己的写入命令（第 11 节），
  带着这次调用的发起方——页面状态记成 AI 改的，变更批次标着 agent / mcp / relay。
- **撞写基线**：整页重写、改模块（rewrite / module / 老的 replace）以模型上次经 browse_topics 读到（或自己写成）的版本为 baseHash——
  用户在那之后改过就拒绝，模型得到「重新读取再改」；定点替换、追加以这次调用里工具自己刚读的版本为基线。都没读过不拦。
- **界面才做得了的**：看图、画 PDF 无字页、导入反向调用界面（`ui.imagePreview / ui.renderPdfPage / ui.importInto`，契约 1.3.0；
  界面实现 `src/services/api/uiHandlers.ts`）。界面没开时看图 / 画页按「app 没开」降级，导入逐条报失败。
- **界面跟上**：主进程把服务写的盘都认作自写（不当外部改动报给界面），界面据批次自己跟（`src/services/wiki/toolWriteFollower.ts`）：
  挪动 / 删除只改界面自己记的 rel（固定的主题、标签、最近、开着的界面；页面状态、地图、原文位置、树顺序服务已在同一事务里改好），
  结构变了刷树与索引、只改正文逐页刷，改过的页通知开着的编辑器，待办改了重读。

## 13. 订阅与速递（架构 v2 任务 B2）

- 代码：抓取与解析整份在 `core/feeds/`（原 `src/services/feed/` 的 parseFeed / platformFeeds / discoverFeed / previewFeed /
  fetchFeed / followFeed / scheduler / fetchFavicon / rsshub，读写 `repo.ts` 是原 feedRepo 改成按连接建的 `createFeedRepo`）；
  handler 在 `core/service/feeds.ts`（不依赖 Node），服务装配在 `core/service/node/feedService.ts`。
- 定时拉取：调度器在服务里，起服务就跑（每分钟看一次哪些源到期，最多 4 个并发，顺带 14 天归档），界面关着、在后台都照拉。
  拉完一个源有新条目、失败或从失败里恢复才发 `feed` + `feedItems` 变更（origin = service），304 与无新增不发。
- 网络：服务用 Node 自带的 fetch（`core/feeds/config.ts` 的缺省）。主进程原来替界面转发外网请求（`electron/http.ts`）
  用的也是 Node 自带 fetch，代理口径不变。界面里还用到的预览（添加订阅面板）经 `src/services/feed/coreFeeds.ts` 配成 appFetch。
- 消毒：条目正文入库时消毒（`repo.insertItemsIgnore` / `updateItemContent`，宿主给函数）。服务用 sanitize-html，白名单与界面
  `htmlSanitize.ts` 同一份口径；解析（parseFeed）不再消毒。界面渲染时照旧再过一遍 DOMPurify。
- 报错文案：关注失败、拉取失败（`last_error`）按 core 的 `tr()` 出，服务跟着设置 `ui_language` 切（`feedService.ts`）。
- RSSHub 实例：设置 `rsshub_instance`；界面写本机一份并同步进设置，老的 localStorage 值第一次进订阅页时搬进去（`src/services/feed/rsshub.ts`）。
- 速递文件：服务按自己持有的 wiki 根读写 `digests/YYYY-MM-DD.md`（core/wiki 的文件函数）。服务自写会被它的监听当自写滤掉，
  所以界面认 `digest` 变更让开着的编辑器重读（`src/services/digest/followDigestWrites.ts`，原 legacyBridges）。
- 界面：`src/services/feed/feedRepo.ts` 是经 `feeds.*` 的薄壳（函数名不变，inboxStore 不用改调用）；写操作记「本窗口在写」，
  订阅页跳过自己引起的变更批次（乐观更新已改好内存）。没有服务进程时 `feeds.*` / `digests.*` 在进程内按需加载同一份实现。

## 14. 后台任务登记（架构 v2 任务 B3，`core/service/node/jobs.ts`）

服务里的长活都经 `JobRegistry` 登记，`jobs.list` 给进行中与最近结束的（结束的最多 50 条、24 小时），`jobs.cancel` 尽力取消。

- 进度与结局发 `job` 变更（origin = service）。界面按 `kind + subject` 认自己关心的那条（转写：`kind = transcribe`、`subject = bookId`）。
- 现在登记的：转写（可取消，中止百炼轮询后记 `cancelled`，`transcribe.state` 按失败报）、整库备份（`system.backup` 与每日备份，`kind = backup`，VACUUM INTO 一条语句停不下，取消回 `precondition_failed` + `reason = not_cancellable`）。
- 开始与结束时把清单原子写到 `<数据目录>/service/jobs.json`（进度不落盘）。启动时读回，上次没跑完的记成 `failed`、`error = 服务重启，任务没跑完`，诊断日志记 `jobs-interrupted`。续跑交给各自的调度：每日备份下一轮自然补上，转写要用户重点一次。
- 写法：长活写成 `jobs.run(kind, subject, (signal, report) => …)`，函数只拿取消信号、进度回调与纯数据，不碰登记处。以后挪进计算线程（B1b）时线程里跑同一个函数，进度用消息报回来，登记处与契约不变。

B3 开工前的探针（12-07）：细则点名的建索引、向量化、上下文注释、书内语义检索在界面里早已停用（11 月起触发点断开，正式版不跑），照片的清点与导入在主进程，导入一本 800 页 PDF 界面长任务为 0。所以 B3 没有把这些流水线搬成任务，只做了登记处并接上转写与备份（PR #824）。第二步删掉了停用的界面代码：
`indexingService`、`embeddingService`（Key 存取挪到 `siliconflowKey.ts`）、`semanticSearchService`、`contextAnnotationService`、
`sentenceExtractor`、`chunkingService`、`rerankService`、`transcriptIndexService`、`search/`、`retrieval/`（再导出壳）、
`epub/headlessEpub`、`deepParse/chapterExtractor`、`prompts/coverageBooks`、`devtools/rechunk`、`bookAnalysisService`、`types/mindmap`，
以及服务里对应的 6 个 `x.cmd` 老命令（write_chapter_phase1、write_chunk_embeddings_batch、search_similar_chunks、search_chunks_fts、
backfill_chunk_fts、update_chunk_contexts_batch）。core 里的写入与检索函数（`commands/`、`vector/`、`fts/`、`retrieval/`）都还在，
`search.library` 照常读已有的段落块与向量。要找回界面那套：`git show <B3 第二步合入前的 main>:src/services/indexingService.ts` 等；
将来恢复检索索引应在服务里写成 `jobs.run('indexing', bookId, …)`。
