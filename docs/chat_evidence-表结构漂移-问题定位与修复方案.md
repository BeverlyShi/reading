# chat_evidence 表结构漂移——问题定位与修复方案

> 2026-07-26 · 现象由本地 app 验收发现，属本地库数据问题 + 迁移体系防护缺口，非当前代码 bug。

## 一、现象

在对话框中删除聊天记录后,console 出现:

```
[Warning] [aiChatLedger] 清空账本失败: – "error returned from database:
(code: 1) no such column: conversation_book_id" (aiChatLedgerStore.ts)
```

报错点是 `clearLedger()`([aiChatLedgerStore.ts:167](../src/services/aiChatLedgerStore.ts)):

```sql
DELETE FROM chat_evidence WHERE conversation_book_id = ?
```

`clearLedger` 只是最先撞上的地方——同文件的 `appendEvidence`、账本恢复读取
(`loadLedger` 等)全部依赖 `conversation_book_id` 列,实际都在静默失败。
即:**证据账本的 session 级持久化(BEV-324)当前在该本地库上整体失效**,
只是清空路径的 warn 恰好被看见了。

## 二、定位过程与根因

### 2.1 代码侧排查:DDL 从未变过

`chat_evidence` / `chat_evidence_conflicts` 由 v47 迁移创建
([v36_v50.ts:174](../src/services/db/schema/v36_v50.ts)),主键
`(conversation_book_id, e_id)`。逐一核对:

- v47 DDL 自首次提交(b8b01c3,BEV-324)至今**逐字未变**;
- 主仓库 main、`_preview` worktree、所有远程分支的该段 DDL 一致;
- 全部 git 历史(含 stash、dangling commit)搜不到第二套 `chat_evidence` 定义。

结论:代码没有问题,问题在库。

### 2.2 库侧排查:表被一套「不存在于代码库」的 schema 覆盖

直接检查本地库
`~/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db`:

```sql
CREATE TABLE "chat_evidence" (
  conversation_id TEXT NOT NULL,          -- 不是 conversation_book_id!
  source TEXT NOT NULL CHECK (source IN ('book', 'web')),
  e_id INTEGER NOT NULL,
  chunk_id TEXT,                          -- 变为可空
  ...
  url TEXT, page_title TEXT, published_at TEXT, fetched_at TEXT,   -- web 证据列
  status TEXT ... CHECK (status IN ('active', 'rejected')),
  registered_by TEXT NOT NULL DEFAULT 'main',
  round INTEGER NOT NULL DEFAULT 0,
  rejected_reason TEXT, rejected_times INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, source, e_id)
);
```

`chat_evidence_conflicts` 同样被改成 `conversation_id` + `found_by` 结构。

特征判读:

- 表名带引号 → 经历过 rename-rebuild 式改表;
- `source in (book, web)`、`round`、`registered_by`、`rejected_*` →
  这是一套**支持 web 证据落库、多轮研究环、驳回状态机**的 Agent-V2 实验 schema;
- 表内有 71 行数据,`conversation_id` 为 agent 会话 UUID(非 bookId),
  最后写入时间 **2026-07-14**;
- 这套 DDL 在仓库任何角落(工作区、全部分支、stash、reflog)都不存在。

### 2.3 根因

7 月中旬某次研究环 / Agent-V2 实验代码(后被丢弃,未进 git)在运行时
直接重建了这两张表,但 `schema_version` 保持在 51(当前最高版本)。
迁移器只认版本号:库自报 51 → 所有迁移跳过 → 漂移的表结构**永远不会被修复**。
当前 main 代码按 v47 结构读写,于是 `no such column: conversation_book_id`。

本质上这是 v51 补救迁移(BEV-366,c33846a)处理过的同一类问题的变体:
**共享/本地开发库的实际结构与 schema_version 声称的版本脱节**。
v51 处理的是「版本号超前但表缺失」,本次是「版本号一致但表结构被外部改写」。

## 三、修复方案

两步都做:先手工修本地库立刻恢复验收,再加 v52 补救迁移堵住体系缺口。

### 3.1 一次性修复本地库(立即生效)

删除漂移表,按 v47 DDL 手工重建(**不能只 drop**——v47 已标记跑过,
迁移器不会补建):

```bash
sqlite3 "$HOME/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db" "
DROP TABLE IF EXISTS chat_evidence;
DROP TABLE IF EXISTS chat_evidence_conflicts;
CREATE TABLE chat_evidence (
  conversation_book_id TEXT NOT NULL,
  e_id INTEGER NOT NULL,
  chunk_id TEXT NOT NULL,
  source_index INTEGER NOT NULL,
  quote TEXT NOT NULL,
  supports TEXT NOT NULL,
  evidence_book_id TEXT,
  book_title TEXT,
  chapter_title TEXT,
  cfi_start TEXT NOT NULL DEFAULT '',
  cfi_end TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_book_id, e_id)
);
CREATE TABLE chat_evidence_conflicts (
  conversation_book_id TEXT NOT NULL,
  a INTEGER NOT NULL,
  b INTEGER NOT NULL,
  note TEXT,
  PRIMARY KEY (conversation_book_id, a, b)
);
CREATE INDEX IF NOT EXISTS idx_chat_evidence_conv
  ON chat_evidence(conversation_book_id, e_id);"
```

数据代价:丢弃 71 行实验格式数据——当前代码本就读不懂它们,无损失。

### 3.2 v52 补救迁移(防其他库踩坑)

照 v51 的先例,在 [v36_v50.ts](../src/services/db/schema/v36_v50.ts)
(或新开 v51_vXX 段)追加:

```ts
{
  // v52: 补救 chat_evidence 表结构漂移——本地/共享开发库曾被已丢弃的
  //  Agent-V2 实验代码重建为 conversation_id+source 主键结构,而
  //  schema_version 停在 51,迁移器无从察觉。无差别 DROP + 重放 v47 DDL。
  //  代价:正常库丢失账本缓存(重启后 E 编号从头累积)——账本即缓存,可接受;
  //  漂移库丢失的本就是当前代码读不懂的实验数据。
  version: 52,
  get sql(): string {
    const v47 = SCHEMA_V36_V50.find(m => m.version === 47);
    if (!v47) throw new Error('v52 需要重放 v47 的 DDL,但找不到 v47');
    return `
      DROP TABLE IF EXISTS chat_evidence;
      DROP TABLE IF EXISTS chat_evidence_conflicts;
      ${v47.sql}
    `;
  },
},
```

要点:

- **无差别重建**而非条件检测:迁移器只执行 SQL 字符串,纯 SQL 做不了
  「按 pragma 判断列存在再决定」;而账本本质是缓存
  (v47 注释:「session 边界 = 单书会话,clearConversation 清空即会话终结」),
  正常库重建的代价只是重启后旧 E 编号不可恢复,一次性可接受。
- v47 的 `CREATE INDEX` 不带 `IF NOT EXISTS`,但前面已 DROP 表
  (索引随表删除),重放不会撞名。
- 用 getter 惰性引用 v47 原文,与 v51 的做法一致,避免 DDL 复制后日后漂移。

### 3.3 验收标准

1. 本地 app 中删除聊天记录,console 不再出现「清空账本失败」;
2. 对话产生引用证据 → 重启 app → 账本恢复、E 编号延续(BEV-324 行为回归);
3. `sqlite3 ... "SELECT version FROM schema_version"` = 52,
   `chat_evidence` 主键为 `(conversation_book_id, e_id)`;
4. `pnpm vitest run tests/aiChatLedgerStore.test.ts` 通过。

## 四、遗留问题(不在本次范围)

- **运行时缺 schema 自检**:任何绕过迁移器改库的行为(实验代码、手工 SQL)
  都无法被察觉,只能等业务 SQL 报错。可考虑启动时对关键表做一次
  `PRAGMA table_info` 快照比对,漂移即 fail-fast 提示重建。
- 那套实验 schema(web 证据落库、round、驳回状态机)与 BEV-362/366 的
  Agent-V2 演进方向相关,若日后正式落地,应走正规迁移版本,而非改写 V1 表。
