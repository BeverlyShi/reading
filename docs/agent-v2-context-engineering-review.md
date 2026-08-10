# Agent V2 上下文工程问题清单

> 状态：待实施  
> 评审日期：2026-08-03  
> 参考：[Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)、[Writing effective tools for AI agents](https://www.anthropic.com/engineering/writing-tools-for-agents)

## 目标与原则

本清单审查 Agent V2 的 system prompt、tools、compaction 与半结构化记忆。优化目标不是增加更多提示词或工具，而是用最小的高信号上下文维持可靠行为，并让 prompt、tool schema、代码 gate 和持久化状态共享同一份不可矛盾的契约。

## 当前设计概览

Agent V2 已具备较成熟的上下文工程基础：

- Probe、Research、Compose、Review、Repair 职责分离；
- 静态规则与 task/focus/memory 等动态数据分离；
- 用户文本、书籍内容、网页内容明确视为数据，不能覆盖系统指令；
- 工具集规模克制，并按来源约束动态收窄；
- 工具结果使用紧凑的半结构化文本和 `src_N` 语义别名；
- 会话层采用“近期逐字消息 + RollingSummaryState + 定向召回”；
- 原始消息、研究 transcript 和证据账本持久化，可供恢复与审计。

因此本轮以精准修复为主，不重写 Agent 架构。

## 一、System prompt

### P1：System prompt 与工具描述重复

Probe/Research 的 system prompt 与 `research/toolDefinitions.ts` 同时描述工具适用条件、互斥关系、调用数量和结束条件。虽然源码注释将工具描述定义为唯一真值，实际仍存在双份规则，后续容易漂移。

期望边界：

- system prompt：身份、目标、事实依据、注入边界、跨工具不变量；
- tool description：工具适用条件、参数语义、互斥规则、局部错误恢复；
- 代码 gate：来源、ref、预算、参数和状态真值。

### P1：无证据时的指令不可执行

Research prompt/`submit_answer` 描述一方面禁止零引用提交，另一方面又指示“没有可引用证据时用 `coverage=partial`”。实际 Answer Gate 对 partial 的零引用同样拒绝。

统一规则应为：没有合法证据时不得调用 `submit_answer`，由研究 guard 以 `blocked/no_usable_evidence` 收口。

### P2：Probe prompt 积累工具局部特例

股票代码、finance topic、相对日期搜索等规则同时出现在 Probe system prompt 和 `search_web` 描述中。工具局部规则应优先留在工具描述；Probe 只保留“相对日期必须以真实当前日期解析”等跨工具原则。

### P2：Research prompt 缺少清晰分节

当前 Research system prompt 被拼成一个连续段落。内容可保留，但应按以下结构组织：

1. 目标与事实边界；
2. 工具使用原则；
3. 引用规则；
4. 结束研究的条件。

## 二、Tools

### P0：`begin_research.evidenceGoal` schema 缺失

`begin_research` 的 `required` 包含 `evidenceGoal`，但 `properties` 没有定义该字段。严格 schema 模式可能拒绝注册；非严格模式下模型缺少参数说明，并可能被 normalize 默认成 `relevance`，使 coverage 任务走错检索策略。

同时，`answer_direct` 暴露了未被 normalize 消费的 `evidenceGoal`，属于接口噪声，应删除。

### P0：坏 JSON/空 query 可能消耗检索预算

已知工具参数解析失败时会退化成 `{}`，而 search gate 没有在 claim 预算前拒绝空 query，可能执行无效检索并消耗预算。

期望行为：

- JSON 解析失败保留为明确的参数错误，不转换为可执行空对象；
- `search_books`/`search_web` 的 `query.trim()` 必须非空；
- 返回结构化 `invalid_arguments` 拒绝；
- 不执行检索、不扣预算、不把整项任务升级为 fatal。

### P1：工具 schema 约束不足

工具 schema 普遍缺少 `additionalProperties: false`、字符串最小长度和数组边界。应先补与实际代码约束一致的最小 schema，不引入预测性参数。

需要增加通用 schema invariant 测试：

- 每个 `required` 字段都存在于 `properties`；
- 不暴露没有消费方的字段；
- 必填字符串拒绝空白；
- schema 与恢复旧数据的兼容逻辑分开表达。

### P2：可恢复错误缺少统一下一步提示

当前工具返回的 `status/rejection/candidates/budgetRemaining` 结构已经足够紧凑，不应全面改成冗长 JSON。仅对可恢复拒绝增加可选的 `next:` 行，引导改写 query、切换来源或基于现有证据收口。

## 三、Compaction

### P0：Probe 与摘要维护读取窗口不一致

Probe 默认只读取最近 20 条，摘要维护读取最近 60 条并按 token 判断是否触发。大量短消息可能尚未达到摘要阈值，却已从 Probe 的 20 条窗口中消失。

应统一读取口径，优先按 token 分页读取到 `recentMax` 边界，而不是先用固定条数截断。

### P0：stale 摘要可能被错误恢复为 current

消息编辑会把摘要标记为 stale，但维护流程没有始终以 status 为第一判据。当 `coveredThroughMessageId` 已滑出 60 条窗口时，可能跳过 stale 验证，在错误摘要上继续增量并重新保存为 current。

stale 摘要必须从完整历史分页重建；无法重建时保持 stale，不得继续增量。

### P0：摘要来源字段真值校验不完整

目前主要校验 referent 的 ref。`coveredThroughMessageId`、activeGoal、constraint、decision、priorAnswer、openThread、correction 等来源字段仍可能由模型写入不存在的 message id。

应由代码设置覆盖指针，并校验所有来源字段；模型只负责抽取内容，不负责决定数据库游标。

### P1：`summaryMax` 不是硬上限

超限时只清理已关闭线程、失效约束和旧回答；decisions、referents、corrections、userProvidedContext 等仍可能持续增长。需要为各类状态定义确定性保留/合并策略，并在写入前断言最终状态不超过预算。

### P1：研究 transcript 没有总 prompt compaction

研究环每轮回灌完整 transcript。现有轮数、单候选和单轮字符限制降低了风险，但没有覆盖 assistant scratchpad、contextText、修复消息、工具 schema 和多轮累计总量。

后续应保留完整 transcript 用于恢复与审计，同时为模型生成派生投影：

```text
system prompt
+ frozen contract
+ research checkpoint
+ 最近 1～2 轮逐字 transcript
```

切换阈值应由真实 token telemetry 和评测确定。

## 四、半结构化记事簿

### 会话层现状

`RollingSummaryState` 已经是半结构化长期记忆，包含 activeGoal、userProvidedContext、constraints、decisions、referents、priorAnswers、openThreads、corrections 和 pendingDecisionRef。它由后台摘要器维护，只服务 Probe。

### P1：研究层缺少半结构化工作记忆

研究层当前由代码持有结构化证据/预算账本，模型只拥有 append-only 自由文本 scratchpad。建议增加可重建的 `ResearchCheckpoint`：

```ts
interface ResearchCheckpoint {
  goal: string
  constraints: string[]
  establishedFindings: Array<{
    text: string
    sourceAliases: string[]
  }>
  openQuestions: string[]
  failedDirections: string[]
  nextActions: string[]
  coveredThroughTurnIndex: number
  sourceHash: string
  version: number
  status: 'current' | 'stale' | 'failed'
}
```

约束：

- `sourceAliases` 只能引用 registry 中存在的 alias；
- checkpoint 是 transcript 的派生物，可重建；
- 原始 transcript 永远是事实来源；
- 模型不得修改预算、证据原文、来源属性或冻结契约。

先实现自动 checkpoint；只有真实评测证明 Agent 经常忘记计划时，再考虑增加窄版 `update_working_memory` patch tool。不要增加通用文件系统或任意笔记 API。

## 本分支实施范围

分支：`codex/fix-agent-context-contracts`

本分支只处理 system prompt 与 tools：

- [x] 修复 `begin_research.evidenceGoal` schema；
- [x] 删除 `answer_direct` 未使用的 `evidenceGoal`；
- [x] 增加工具 schema invariant 测试；
- [x] 坏 JSON 和空 query 在预算前以 `invalid_arguments` 拒绝；
- [x] 统一“无合法证据时不 submit”的 prompt/tool 描述；
- [x] 去除 system prompt 与工具描述中已造成漂移的重复规则；
- [x] 保持现有工具集和紧凑返回格式，不增加新工具。

本分支不修改 compaction、RollingSummaryState、数据库 schema 或 ResearchCheckpoint；这些问题留给后续独立分支。

## 本分支验收标准

1. `begin_research` 的所有 required 字段均有明确 schema，`answer_direct` 不再暴露无消费字段；
2. 坏 JSON、空白 query 不调用底层搜索、不 claim 预算，并返回可恢复的结构化拒绝；
3. system prompt 与 tool description 对“无证据”“首轮研究”“结束研究”的规则没有矛盾；
4. 工具数量、工具职责和返回主体格式不变；
5. 相关 Agent V2 定向测试与 `pnpm tsc --noEmit` 通过；
6. 不修改与本次 prompt/tool 契约无关的代码。

## 本分支验证状态

- `git diff --check`：通过；
- Prompt/tool 定向 Vitest：4 files / 51 tests 通过；
- Coverage 回归 Vitest：3 files / 79 tests 通过；
- `pnpm tsc --noEmit`：通过；
- 已按锁文件安装依赖，未修改 lockfile，未创建 commit。
