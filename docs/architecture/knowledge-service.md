# 知识库服务进程（后端）

契约见 [backend-api.md](backend-api.md)；本文讲实现：进程怎么起、端口怎么撮合、数据库与仓储、原子命令的意图日志。
架构评审「实施编排」任务 6 的产物。

## 1. 三个进程

```
界面（渲染进程，每个窗口一个）
   │  预加载脚本持有 MessagePort（隔离世界，界面里的脚本摸不到端口）
   │  window.wenji.api / db.* / invoke(SERVICE_COMMANDS)   ── 直连 ──┐
   │                                                                 │
主进程外壳：窗口、菜单、权限、外网代理、对话框、更新器                    │
   │  serviceHost.ts：起停服务、崩溃退避重启、给每个客户端撮合一对端口   │
   │  serviceClient()（origin = service）：转写、照片导入、中转等      │
   │  还没搬进服务的后台活，经它访问数据库                              │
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
| `system.info`、`system.backup` | 正式实现。`system.setWikiRoot`、`jobs.*` 等索引与长任务搬进服务后再做 |
| `books.list / get / findBySourceUrl / cover / toc / patch`、`progress.get / list / save` | 正式实现（`core/service/library.ts`，任务 16b），写入发 `book` / `progress` 批次。`progress.save` 按资料合并排队中的写入、值没变不写；`BookMeta.version` 是服务实例内计数（表里没有版本列）；`firstOpenedAt` 只记第一次。`books.delete / moveToTopic` 要连 wiki 文件一起动，归任务 14；正文、逐页、转写等读取归任务 15。删书时全文检索行与订阅条目的「已收录」指向在 `delete_book_with_degrade` 的同一事务里清 |
| 其余契约操作 | 回 `unavailable`，界面仍走进程内适配器 |
| `x.sql.load / select / execute` | 过渡期：界面的裸 SQL（任务 16 删） |
| `x.cmd` | 过渡期：`SERVICE_COMMANDS` 里的 11 个原 Tauri 数据命令（批写、备份、分块写入、向量与全文检索、带降级的删除、资料归主题） |

`x.*` 不进契约、不做 schema 校验，只按调用方放行（`ui`、`service`）。

## 5. 仓储与队列

`openRepository()`：一条 node:sqlite 连接 + 一个队列。

- `repo.db`：每条语句单独排队（领域处理函数用）。
- `repo.exclusive(fn)`：独占队列跑一段（多表事务命令在 BEGIN 与 COMMIT 之间有 await，必须独占）。
- `repo.executeBatch(statements)`：一个事务里跑完一批，支持 CAS（`expected_rows`）。
- 主进程那边要原子写多条，一律用 `executeBatch`，不要自己 BEGIN / COMMIT（跨进程的事务没法保证独占）。

## 6. 原子命令的意图日志（`core/service/node/intentLog.ts`）

契约里标 `atomic` 的命令同时动 SQLite 与文件，SQLite 事务管不到文件。做法：

1. 命令把 op + 已解析好的全部参数写成意图文件（`<数据目录>/service/intents/*.intent`），fsync 后才动手。
2. 计划是一串步骤（`do` / `undo`），每做完一步追加一行 `done`；做完提交点（`commitAfter`）追加 `committed`。
3. 提交点前出错：逆序撤销已做的和做到一半的那步，抛 `AtomicError(rolledBack)`。
   提交点后的收尾出错：照样算成功，下次启动补完。
4. 启动时先登记全部计划构造器，再 `recover()`：已提交的补完收尾，没提交的回滚。

对计划的要求：构造器是参数的纯函数（恢复时按日志里的参数重建同一份计划）；`do` / `undo` 都幂等，
`undo` 能处理「这步没做 / 只做了一半」。各原子命令随领域搬进服务时登记（任务 9 / 14 起）。

## 7. 诊断

服务里的调用记录（操作名、发起方、耗时、错误码，不记参数内容）：失败与超过 500ms 的慢调用写诊断日志；
意图日志的恢复结局也写进去。
