# Review: node-core-batch1 批 1（core 骨架 + 数据层 + Rust 纯逻辑改写）

main...HEAD · 39 files, +2837/-186 · 2026-08-24 · sonnet

## 审查计划

按方案文档 §2/§4 的模块边界，派了 6 个角度（commands 单列为最高优先级，因为是破坏性删除
操作；vector/fts/keychain 各自独立比对 Rust 原件；db 导出面/浏览器安全合并一组；迁移完整性
+ 工程面配置合并一组）：

1. **commands 忠实性**（write_chapter_phase1 / update_chunk_contexts_batch /
   delete_book_with_degrade / delete_topic_with_degrade / move_book_to_topic）——逐条 SQL、
   事务边界、参数顺序对照 `src-tauri/src/lib.rs`。
2. **vector 忠实性**（f32↔BLOB 编解码、cosine、chapter 过滤、top-k）对照 `vector.rs`。
3. **fts 忠实性**（MATCH 拼法、bm25 排序、书名前缀剥离、backfill 幂等）对照 `fts.rs` +
   lib.rs 相关命令；分词算法本身已由主线用 739 段真实正文验证一致，不重复查。
4. **keychain 忠实性**（service/account 口径、NoEntry 语义）对照 lib.rs 的
   get_api_key/set_api_key。
5. **前端零回归 + 浏览器侧安全**：`src/services/db.ts`/`migrations.ts` 导出面对比
   `git show main:...`；`@reading/core/db` 入口 import 链不得带 `node:*`。
6. **迁移完整性 + 工程面**：MIGRATIONS 数组与 v88 逐字比对；`pnpm-workspace.yaml`、
   tsconfig/vite 路径解析、根 `pnpm test`/`pnpm tsc --noEmit` 是否真覆盖 core。

未派的角度：效率（本批是纯逻辑搬迁，无新增热路径）、抽象层次（无补丁式改动迹象）、
契约兼容（对外命令签名与返回结构本批未变，批 3 才会切前端调用点）。

方法：6 个角度分别派子 agent 与我自己交叉核对（部分角度子 agent 结果不可用时由我本人直接
对照 Rust 源码逐行核实），关键发现二次验证。

## 发现

### 必须修

#### 1. `searchChunksFts` / `searchSimilarChunks` 对空数组 `chapterChunkIds: []` 的过滤语义与 Rust 不一致 `CONFIRMED`

**位置**：
- `packages/core/src/fts/index.ts:104`（`if (chapterChunkIds && chapterChunkIds.length > 0) {`）
- `packages/core/src/vector/index.ts:158`（`const scoped = chapterChunkIds != null && chapterChunkIds.length > 0;`）

**问题**：Rust 两处原件只判断 `Option` 是否为 `Some`，不检查数组是否为空：
- `src-tauri/src/lib.rs:501`（`search_chunks_fts`）：`if let Some(ids) = chapter_chunk_ids.as_deref()`
- `src-tauri/src/lib.rs:380`（`search_similar_in_scope`）：`if let Some(ids) = chapter_chunk_ids`

传入 `Some(vec![])`（即非 null 的空数组）时，Rust 仍会拼出 `AND chunk_id IN (SELECT ... WHERE
chapter_chunk_id IN ())` / `AND p.chapter_chunk_id IN ()` 这段过滤子句，SQLite 对空 `IN ()`
恒为 false，结果为**零命中**。TS 两处都改成了「空数组等价于不过滤」，直接跳过整个 chapter
限定子句，退化为**对全书做检索**。

**后果**：调用方若显式传 `chapterChunkIds: []`（语义是"限定在这些章节里搜，但一条 chunk 都
没有"，例如某章节尚未产出任何 chunk），Rust 版应返回空结果集；Node 重写版会返回该书其他章节
的命中，与"前端行为零变化"的验收要求不符。当前生产调用方（`src/services/agentV2/research/
tools/searchBooks.ts:384`、`src/services/semanticSearchService.ts:181`）都在调用前自行短路
规避了这个场景（`length === 0` 时提前 `return []`），但这层防护在调用方而非 core 模块本身，
且 `semanticSearchService.ts:181` 里明确写了同款短路逻辑说明这条边界曾被专门处理过——新模块
的重写把它漏掉了。两个模块的测试文件（`searchChunksFts.test.ts` / `searchSimilarChunks.test.ts`）
都只测了非空 `chapterChunkIds` 的场景，没有空数组用例，回归不会被测试捕获。批 2/3 若有新调用
方直接对接这两个函数且未做同样的前置判断，就会在此处产生结果差异。

### 建议修

#### 2. keychain 的 `isNoEntry()` 正则既接不住 Rust 侧真实的 NoEntry 错误文案，又会误吞其他真实错误 `CONFIRMED`

**位置**：`packages/core/src/keychain/index.ts:44-46`

**问题**：`isNoEntry(e)` 用正则 `/no.?entry|not.?found/i` 猜测"无条目"错误。但经实测：
1. `@napi-rs/keyring`（与 Rust 侧同源的 `keyring-rs` crate）对不存在的条目，`getPassword()`
   实际返回 `null`、`deletePassword()` 实际返回 `false`，**都不抛异常**——现有 `?? ''` 兜底与
   "不 throw 即视为成功"的写法已经接住了这条路径，`isNoEntry()` 在这条主链路上根本不会被调用到。
2. Rust `keyring` crate 里 `NoEntry` 错误的 `Display` 文案是 `"No matching entry found in
   secure storage"`——"no" 与 "entry" 之间隔着 "matching "，不满足正则的 `.?`（0-1 个字符）
   宽容度，也没有 "not" 子串，这条正则实际上**匹配不到 Rust 对应错误的文案**（不过这条路径本
   来就走不到，见上）。
3. 正则目前唯一存活的作用，是对其它类型的真实 keyring 异常（权限拒绝、存储服务不可用等）做
   一次宽泛的字符串匹配。Rust 侧对这些异常是精确按枚举变体 `KeyringError::NoEntry` 区分，只有
   这一种情况才吞掉，其余一律 `Err(e.to_string())` 原样上抛给调用方。

**后果**：风险方向是"掩盖真实错误"，不是"读不到已存的 Key"（已存 Key 的主链路本次未发现问题，
因为它走的是 `null`/`false` 返回值而非异常）。若未来某平台/某场景下 `@napi-rs/keyring` 真的以
抛异常形式暴露某个"非缺失条目"的错误（比如系统级 "resource not found" 类提示，恰好命中
`not.?found`），TS 会被误判为"无条目"：`getApiKey` 静默返回 `''`、`setApiKey` 的删除分支静默
返回"成功"，用户不会看到本该展示的错误提示，而 Rust 版本会把这类错误原样抛出。建议改成对
`@napi-rs/keyring` 实际的错误类型/错误码做判别，而不是文本猜测；或者鉴于实测中这条正则从未在
"真无条目"场景被触发，可以考虑直接删除这层猜测，把非 null/false 的异常一律原样抛出（与 Rust
"只吞 NoEntry 枚举变体"的精确语义对齐）。

### 可忽略

#### 3. `cosineSimilarity` 的浮点舍入路径与 Rust 存在极小差异 `PLAUSIBLE`

**位置**：`packages/core/src/vector/index.ts:65`

**问题**：Rust `cosine_similarity` 全程用原生 `f32` 类型运算，`norm_a.sqrt()` 与
`norm_b.sqrt()` 各自在 f32 精度下舍入一次，再做一次 f32 乘法。TS 用 `Math.fround` 模拟 f32，
但只在最终乘积上 `fround`（`Math.fround(Math.sqrt(normA) * Math.sqrt(normB))`），两次
`Math.sqrt` 本身是在 f64 精度下计算的，没有对每次 sqrt 结果单独 `fround`。

**后果**：属于双重舍入（double-rounding）级别的差异，量级在 ULP（最后一位有效数字）附近，
绝大多数场景无感知。缺乏证据证明会实际影响排序结果——只有两个候选 chunk 的 cosine 分数极其
接近（几乎并列）时才有极小概率导致 top-k 名次与 Rust 版不完全一致。是否值得改，取决于对
"逐位一致"这个目标的严格程度；不确定实际影响面，故降级为可忽略候选，供记录。

## 未发现问题的角度

**commands 忠实性**（write_chapter_phase1 / update_chunk_contexts_batch /
delete_book_with_degrade / delete_topic_with_degrade / move_book_to_topic）：逐条对照
`src-tauri/src/lib.rs` 第 121-955 行左右的 5 个函数体与 `packages/core/src/commands/index.ts`
（389 行）。核对了：
- 每条 DELETE/UPDATE 的表名、WHERE 条件、执行顺序（尤其 `write_chapter_phase1` 的
  chunk_fts→sentences→paragraph_chunks→chapter_chunks 删除顺序，`delete_topic_with_degrade`
  里 synthesis_sources→canvas_layout→...→canvas_nodes 的十条 DELETE 顺序）逐句一致。
- 软删（`is_deleted=1` UPDATE）vs 硬删（DELETE）语义在两处删除命令里保持一致，没有被换写。
- `PRAGMA foreign_keys = ON` 的设置位置：Rust 在事务外、同一连接上设置（`delete_book_in_pool`
  / `delete_topic_in_pool`）；TS 同样在 `inTransaction()` 调用之前单独 `db.execute('PRAGMA
  foreign_keys = ON')`，且项目里 `SqlExecutor` 是单连接语义（node:sqlite `DatabaseSync`
  一个实例一条连接），与 Rust 注释里「per-connection 且事务内设置无效」的前提对齐。
  `move_book_to_topic`（Rust 原件不设该 PRAGMA）与 TS 版本（同样不设）一致。
- 参数绑定顺序、级联 id 来源（如 `deleteTopicWithDegrade` 里子查询用的 `project_id`/
  `cluster_id`）逐条比对无漂移。
- 事务边界：TS 统一用 `BEGIN IMMEDIATE ... COMMIT`（比 Rust 默认的 `pool.begin()` 更强，
  是方案文档 §4.6 明确的既定设计，不算不忠实），失败路径统一 catch → ROLLBACK → 原样 throw，
  与 Rust `tx.commit()` 出错即返回 Err（连接池自动回滚未提交事务）语义等价。

**前端零回归**：`src/services/db.ts`/`src/services/db/migrations.ts` 与
`git show main:src/services/db.ts`/`migrations.ts` 逐符号比对，`getDb`/`migrate`/`MIGRATIONS`/
`parseCreateIfNotExistsStatements` 全部保留、签名不变（`Database` → `SqlExecutor` 是结构化类型
超集，调用方无感知）；全仓库 grep 引用方无缺失符号。`packages/core/src/db/migrate.ts` 与老
`src/services/db.ts` 的 `migrate`/`parseAddColumnStatements`/`columnExists`/
`parseCreateIfNotExistsStatements`/`healCreateDrift` 逐行 diff，仅类型标注从 `Database` 改
`SqlExecutor` 及引号风格差异，逻辑零改动。

**浏览器侧安全**：`packages/core/src/db/index.ts` 的可达 import 图（types.ts → 无 import；
migrations.ts → schema/*.ts 纯 SQL 常量；migrate.ts → 仅 type-only import）中无任何 `node:*`。
`node:sqlite` 只存在于 `db/node.ts`，该文件未被 `db/index.ts` 引用，`package.json` 的
`exports` map 也把 `"./db"` 与 `"./db/node"` 分成两个子路径。全仓库 `src/` 下对 `@reading/core`
的引用只有 3 处，均走安全子路径 `@reading/core/db`，没有误引用裸根入口
（`packages/core/src/index.ts` 会 `export * from './db/node.js'`，注释里已明确警告浏览器侧
不能引用根入口）。

**迁移定义完整性**：`packages/core/src/db/migrations.ts` 与
`git show main:src/services/db/migrations.ts` diff 后除 import 路径加 `.js` 后缀外零差异，
拼接顺序（V1_V12→V13_V20→V21_V35→V36_V50→V70_PLUS）一致。`git diff main...HEAD -- packages/
core/src/db/schema/` 显示是纯 `git mv`。逐一比对 `v70_plus.ts` 的 `version:` 字段列表
（main 上 vs 现在），完全一致，v88 在列且位于末尾（最新版本）。

**工程面配置**：`pnpm-workspace.yaml` 新增的 `packages: ['packages/*']` 正确（`allowBuilds`
占位符段落是本批之前就存在于 main 上的历史遗留，非本批引入，不在审查范围）。
`@reading/core` 在根 `package.json` 声明为 `workspace:*` 依赖，`node_modules/@reading/core`
已正确软链到 `packages/core`；`packages/core/package.json` 的 `exports` 子路径映射到源码
`.ts` 文件，Vite/Rollup 走标准 Node 包解析（经 node_modules 软链 + exports map）即可找到，
不需要额外的 `vite.config.ts` alias（`vite.config.ts` 现有 alias 只有 `@` → `./src`，
未加 `@reading/core`，但这是有意为之，不是遗漏——已额外用 `pnpm exec vite build` 实测验证，
3054 模块正常转换、产物正常生成，构建不因缺少 alias 而失败）。根 `package.json` 的 `test` 脚本是
`vitest run && pnpm --filter @reading/core test`，`tsc` 脚本是 `tsc --noEmit && pnpm --filter
@reading/core exec tsc --noEmit`，两条链式命令确保 pre-push（`.githooks/pre-push`）与 CI
（`.github/workflows/ci.yml`）跑的 `pnpm tsc --noEmit`/`pnpm test` 真正覆盖到 `packages/core`
下的新代码，门禁未失效。
