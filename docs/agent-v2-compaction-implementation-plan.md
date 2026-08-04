# Agent V2 修缮实施计划(基于 2026-08-04 评审的二次核实)

> 评审对象:`agent-v2-compaction-design-评审.md`(开发人员给出的修复意见)
> 本文性质:对该评审的**逐条代码核实结论** + **修复顺序与并行编排**
> 核实方式:三个独立代码调查 agent 分别核对滚动摘要链(9 项)、研究环六论断、外围问题与遥测现状
> 核实日期:2026-08-04,基准分支 `claude/agent-v2-compaction-review-nf6ebv`(与 main 同步)

## 一、对评审文档本身的评审结论

**总体:质量很高,可以直接作为实施依据。** 逐条核对后:

- 滚动摘要 P0-1/2a/2b、P1-4/5/6、P2-7/8 —— **9 项全部属实,均未修复**;
- 研究环六论断 #1~#6 —— **6 条全部属实,均未修复**;
- 外围四则(死常量 timeMs、systemForcedSubmit、lastTurnNewCandidates、并发按位置判定)+ 文档漂移 —— **全部属实**;
- 战略判断(projection 封存、Working Note 移出范围、阶段四缩为断言、四步固化「修账→兜底→遥测→封存」)—— **采纳,核实未发现反例**。遥测现状确认:研究环组装侧对「prompt 总 token」零记录零断言,`estimateTokens` 在 `research/` 目录零调用;`withLlmTrace` 基础设施完备可直接复用,不需要新建打点机制。

需要修正/补充的四处(不推翻结论,但影响实施):

1. **P1-4 的后果定性反了**:非法 patch 元素不是「静默丢失」而是**静默写入**——`patch.ts:119-162` 把元素原样 push 进 state 落库(仅 referents 有拒绝路径),缺字段/非法值会污染 state 并流入 `deriveSessionConstraints`。修法不变,但校验方向是「拒收非法元素」而非「防丢失」。
2. **#4 的定性是两半**:JSON 解不开的坏行被 `safeParse` **静默丢弃**(不是抛错)——丢 assistant 行才在 `registryRecovery.ts:75` 下游抛;丢 tool_result 行则静默重跑;**能 parse 但形状错的行完全无人拦截**,直接流进 `assembleMessages` 拼出畸形消息。修复优先级维持 P3,但修法要覆盖三种情况。
3. **#2 完整版成本被低估**:`agent_search_candidates.action_id` 是单列 FK 指向 `agent_search_attempts(action_id)`;attempts 改复合主键后 SQLite 要求 FK 父列必须是 PK 或 UNIQUE,**candidates 表必须连带重建**(含 `UNIQUE(research_session_id, alias_ordinal)`、sessions FK、v57 后 ALTER 加的 `origin` 列)。当前 DB 版本 64,新迁移落 v65,范式可仿 `v36_v50.ts:433-438` 的 PRAGMA foreign_keys=OFF 整表重建。这加重了「止血版先行、完整版单独 PR」的理由。
4. **#1 与 #3 必须合并实施**:两者都落在 `toolExecutor.ts` 的 `enforceTurnBudget` 及其邻域——#3 要让它多算 contextText,#1 要让它对「恢复时批次变小」稳定。拆成两个分支会互相推翻。

### 核实新挖出的相邻问题(评审文档未覆盖)

滚动摘要侧(建议并入对应批次):

- **`status='stale'` 标记在维护路径是死代码**:`conversationStore.ts:61-68` 编辑消息时写 stale,但 `runMaintenance` 只用 hash 判据从不读它;该标记只让注入侧停用摘要,状态可能永久卡死。这恰是 P0-2a 漏报的现成补救通道,链式 hash 修复时应一并接上。→ 并入 A1
- **`markSummaryFailed` 用 UPDATE,新会话首次失败是空操作**(`summaryStore.ts:128-131`),连续失败无任何持久化痕迹。→ 并入 A3
- **P0-2a 的 `idx<0` 分支会重复摘要**:已覆盖消息连同 prev 再喂一次模型,去重靠文本比对,喂大 P2-7 的无界增长。链式 hash 修复自然消解。→ A1 验收项
- `applySummaryPatch` 恒写 `status:'current'`,四态实际三态;维护 `inFlight` 持续 skipped 无观测信号。→ 记录在案,随 A3 遥测顺手

研究环侧:

- `insertAttempt` 返回值被 8 个调用点全部忽略(`toolExecutor.ts` 4 处 + `readPage.ts` 4 处)——#2 止血版的具体清单。
- contextText 实际还能更高:预算是「加之前判」,最后一块可超出;短书全文分支(上限 6000 字符)完全不受预算门控。→ B1 修 #3 时一并收口。
- systemForcedSubmit 的同款码元截断在 `fallbackSummaryV2.ts:85` / `answer/limits.ts:26` 各有一份。→ C1 一并修。

## 二、实施计划

### 编排原则

- **会话摘要链(`summary/` + summaryStore)与研究环(`research/` + registry*Store)文件零重叠 → 两条主线完全并行**,各开 worktree(`pnpm dev:branch`),各自走 `/ship`。
- 每条主线内部按文件重叠串行:`patch.ts` 被 5 项共享、`toolExecutor.ts` 被 #1/#2/#3 共享,是各自主线的串行点。
- 全部改动可落 vitest 单测(摘要模型已有打桩模式;`buildPrompt` 需先导出才能测),worktree 内 `pnpm test` ≈ CI 预检。
- 迁移类改动(B3)单独成 PR,最后做。

### 第一波(两条并行道 + 一个独立小 PR)

**PR-A1|摘要 P0 核心**(`maintenance.ts` / `summarizer.ts` / `patch.ts`,三项不可拆——共享同一个 `idx` 分支与 sourceHash 口径):

- P0-1 覆盖游标收回代码:`applySummaryPatch` 不采信模型的 `coveredThroughMessageId`(`patch.ts:173`),由维护流程传入挤出段末条 id(`maintenance.ts:104` 已算好);模型字段降级为仅校验打点。
- P0-2 hash 改链式(`newHash = hash(prevHash + 本次挤出段)`),失效检测摆脱 60 条窗口,同时消掉漏报(2a)与误报(2b)两侧;「编辑消息写侧置 stale」接为主通道(顺手救活 `status='stale'` 死代码)。
- rebuild 不再以 `prev=null` 起步丢弃窗口外已归纳状态。
- 验收(不变量测试):① 任意多次 compaction 后「覆盖段+保留窗口」无缺口无重叠;② >60 条正常长会话、无编辑,连续维护恒为 `updated` 而非 `rebuilt`,早期 constraints 持续存在;③ 老会话编辑早期消息 → stale → 停注入 → 重建恢复;④ `idx<0` 不再重复喂已覆盖段。注意现有 `summaryMaintenance.test.ts:97` 的 stub 忽略 limit 参数,窗口场景零覆盖,须先修桩。

**PR-B1|研究环止血批**(`toolExecutor.ts` 为核心,#1+#3 同函数必须同 PR;#4/#5/#6 顺手):

- #3 `enforceTurnBudget` 计入 contextText,超限先弃/缩 contextText 再裁 snippet;短书全文分支与「加之前判」的超额一并收口。
- #1 `buildTerminalReplayResult` 改用 `candidateByResultId`(已注入,零依赖变更)按 raw_result 顺序重建候选;两个部分重放漂移源(整批裁剪、同轮全文去重状态)记入同一改动。
- #5 `validation.ts:565` 附近加 toolUseId Set 唯一断言。
- #4 `loadTranscript` 逐条 `assertTranscriptEntry`(已存在零调用),坏行记日志 fail closed,覆盖「解析失败/形状错」两类。
- #6 `insertEvidenceV2` 改 `Promise<void>` + 修注释。
- 测试:`toolExecutor.test.ts` 补「复用+终态重放」组合用例(复用 :369 setup 跑两次 executeSearchTurn);`crashMatrix.test.ts` 矩阵 2 变体(两条同 resultId)。

**PR-A2|删除口径统一**(独立文件:`useChatPanel.ts` / `aiChatStore.ts` / `conversationStore.ts`,与 A1/B1 零重叠,可完全并行):

- UI「删除对话」接通 `conversationStore.deleteConversation`(现零调用方),连删 `agent_messages` + 滚动摘要。注意两侧键不同(UI 用 `conversationKey`,agent 侧用 `conversationId`),先确认映射。
- 验收:删除后重新提问,Probe memory 块为空。

### 第二波(第一波各自合入后接续,仍两道并行)

**PR-A3|摘要 P1/P2 + 遥测**(主战场 `patch.ts`,须在 A1 后):

- P1-4 prompt 内联完整 SummaryPatch schema(需导出 `buildPrompt` 补测试)+ 元素级校验,非法元素**拒收**并计数(方向:防污染,非防丢失);清理「E/W ID」未定义术语。
- P1-5 引用真值校验推广到 constraints/priorAnswers/corrections/decisions/setActiveGoal/setPendingDecisionRef 全部 ref 字段。
- P1-6 挤出段单条 `clampText` 截断 + 整段分批。
- P2-7 trimState 补全上界(corrections 去重+上限、referents LRU、decisions/userProvidedContext 上限、硬兜底绝不超限落库);P2-8 openThreads 匹配键改稳定 id。
- `markSummaryFailed` 改 UPSERT;摘要遥测(patch 字段命中数、元素拒收数、rebuilt/updated/skipped/failed 计数)接入现有 `traceAdapter`。

**PR-B2|#2 止血版**(横切面大,单独成 PR 免淹没 B1 的 diff):

- `attemptById/settleAttempt/candidatesByAction/candidateByRef/evidenceByCandidateRef` 全部加 `research_session_id` 谓词(`candidateByResultId/candidateByAlias` 已有,照抄);接口加参掀动 `loopTypes.ts` + `appEntryV2Assembly.ts` + 5 个测试桩,机械但面广。
- `insertAttempt` 8 个调用点检查返回值,冲突抛错(静默串号变显式报错)。

**PR-C1|外围小件 + 阶段一遥测**(小文件散点,与 A/B 基本不重叠,可与第二波并行):

- 遥测:`assembleMessages` 组装后 prompt 总字符/估算 token 打点(复用 `estimateTokens`,补 `estimateMessagesTokens`;经 `traceAdapter` + `aiChatTraceSink` 落盘,注意不动 `loopMessages` 输出文本,别碰前缀稳定性用例);Probe 侧同样打点。
- A:删除死常量 `DEFAULT_RESEARCH_BUDGET.timeMs` 或改注释指向 loopGuard(顺手修 `loopGuard.ts:35` 过时注释)。
- B:systemForcedSubmit 拼装时过滤归一化后 <16 字符的候选、改按码点截断;`fallbackSummaryV2.ts:85` / `answer/limits.ts:26` 同款截断一并修。
- C:删除 `LoopGuardStats.lastTurnNewCandidates` 死参数。
- D:并发判定(位置→实际并发计数)——影响轻微,时间紧可砍。
- E:`docs/architecture/agent-v2.md` 模型档位文档纠偏(researcher/answerReviewer 实为 PRO)。

### 第三波(数据驱动 / 可选)

- **PR-B3|#2 完整版复合主键**:v65 迁移,attempts 复合 PK `(research_session_id, action_id)` + candidates 表连带重建(FK 约束所迫)。单独 PR、迁移脚本单独验证(`migration.v65.test.ts` 仿 v53/v61 分步驱动写法)。**是否做取决于止血版落地后的实际风险评估**——止血版已把静默串号变成显式报错,完整版可等真实报错出现再上。
- **context overflow 提前收口维度**(评审 3(c)):forced_closure 闭环已存在且完整,新增维度技术可行,但有结构障碍(`assembleMessages` 在 guard 之后的幂等闭包内,需前移)且掀动 `loopTypes` 接口。**等 C1 遥测跑出真实分布再决定**——典型任务可能远触不到水位。
- **研究侧 projection(方案阶段三)**:封存,按评审写死重启条件(P95 超安全线 X% / 超限提前收口占比超 Y% / maxTurns 上调)。
- **Working Note**:移出范围,不做。

### 依赖与并行总览

```
第一波:  PR-A1 (摘要P0)  ∥  PR-B1 (#1+#3+#5+#4+#6)  ∥  PR-A2 (删除口径)
              ↓                    ↓
第二波:  PR-A3 (P1/P2+遥测)  ∥  PR-B2 (#2止血)  ∥  PR-C1 (外围+遥测)
                                   ↓
第三波:  PR-B3 (#2迁移,可选)   [overflow 收口 / projection —— 遥测数据说了算]
```

每个 PR 独立 worktree、独立 `/ship`、CI 绿了才合。第一波三个 PR 修的全是确定性正确性缺陷(长会话记忆必坏、崩溃丢候选、预算记账 4 倍漏洞、隐私删除失效),收益最确定,建议立即开工。
