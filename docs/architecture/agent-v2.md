# Agent V2（单 Agent Loop）

> 最后核实：2026-08-12（Probe / Direct / Decision 硬切删除后）· 本文是
> `src/services/agentV2/` 的当前生产地图。改 Agent V2 前先读本文，再按「阅读指引」精准读源码。

## 定位

`src/services/agentV2/` 是应用唯一的问答链路。UI（`ChatPanel/hooks/useChatStream.ts`）只调用
`appEntry.sendMessageV2`；入口冻结用户问题、当前位置与可用资源，随后直接启动一个 Agent tool loop。
不存在前置模型分流，也不存在单独的直答、澄清决策或受限决策状态：是否需要检索、搜什么、何时
收口，都由同一个模型在循环内决定。

数据层使用 `agent_*` 表，与已退役的 V1 `ai_conversations` / `chat_evidence` 不迁移、不双写。

## 总体状态流

```text
用户问题
  └─ appEntry：保存 user 消息，冻结 FrozenTask
       ├─ taskContractFor：resolvedQuestion = trim(原问题)，从焦点机械派生 scope
       └─ startAgentTask
            └─ routing（recovery.ts 给出恢复点）
                 └─ agent_running
                      └─ agentAnswerActor → runAgentLoop
                           每轮：模型决定调用工具或直接给最终文本
                           ├─ tool_calls → 执行工具、登记候选证据、tool 消息回灌、继续下一轮
                           └─ 无 tool_calls → 最终答案
                                └─ completing → completed / partial

错误：agent_running → blocking / failing → blocked / failed
取消：执行态 → cancelling → cancelled
```

`workflowMachine.ts` 的生产执行态只有 `agent_running`。其输出是已经渲染好的 `FinalAnswer`，因此
完成后直接进入 `completing`；没有 Probe、Direct、Decision、Gate、Compose、Review 或 Repair 状态。

## 入口与冻结任务

- `appEntry.ts` 的 `sendMessageV2` 先把本轮 user 消息连同环境标签落库，再创建 `FrozenTask`。
- `agent/taskContract.ts` 的 `taskContractFor(question, focus)` 不调用模型：
  `resolvedQuestion` 就是去除首尾空白后的原问题；scope 仅从当前书、当前章节、主题资源与显式提及资源
  机械派生；默认 `sourceConstraint='none'`。
- 焦点资源是环境线索与检索优先级，不是硬检索边界。模型可从完整可检索书架清单中自行选择书；只有
  用户显式要求 `book_only` 时才从工具列表移除联网工具。

## 模型上下文

### System prompt

`agent/agentSystemPrompt.ts` 的生产模板只放稳定行为与运行环境：当前日期、用户所处环境、可检索书架
清单、政策裁剪后的工具列表、来源偏好和行为规则。**当前问题不进入 system prompt**；它始终作为
最后一条 user message 注入。`resolvedQuestion` / `bookContext` 变量只为旧 Agent Lab 自定义模板兼容，
生产模板不使用它们。

主题页、阅读器与书架页只影响环境描述。主题中的书在完整书架清单里优先分组展示，但主题不是
`search_book` 的沙箱。

### 起始 messages 顺序

`agentAnswerActor.recalledMemoriesFor` 从全局会话读取滚动摘要和最近 20 条消息，再按 token 预算裁剪；
`agent/agentDriver.ts` 的 `initialMessages` 按固定顺序组装：

1. `system`：稳定生产 prompt；
2. 可选 `user` 前缀：更早对话的安全摘要，明确标注为记忆而非本轮指令；
3. 最近轮次原文：保持真实的 user / assistant 交替顺序，并剥除历史渲染角标；
4. `user`：本轮问题，始终位于 messages 末尾。

本轮 user 消息在启动前已经落库，召回时按 `userMessageId` 排除，避免重复注入。生产路径只要近期
轮次非空，就不再重复注入 `lastQaPair`；它只作为 Lab、测试或确实没有近期原文时的回退。

### 主题切换与摘要

所有书架、单书与多书主题共用同一条 Agent 会话时间线，切换主题不会创建新 conversation 或 task
作用域。每条 user / assistant 消息写入从冻结焦点派生的 `env`：`topic:<名称>`、`book:<书名>` 或
`shelf`。

- 近期原文：`conversationEnv.annotateEnvSwitches` 在 env 边界插入中性说明，告诉模型后续对话属于
  新环境；诸如“这个主题”“这些文章”“这本书”的当前指代以新环境为准。
- 滚动摘要：通过 `coveredThroughMessageId` 回查摘要覆盖边界的 env。若与本轮 env 不同，摘要安全
  投影会移除旧 `historicalGoal` 与 `referents`，保留已验证的 constraints 与 prior answers；这样既
  不让旧主题抢占当前目标，也不抹去可继续引用的历史事实。
- 旧消息的 assistant `env` 为空时，`conversationStore.loadMessageEnv` 仅继承严格相邻的前一条
  user 消息，且该 user 的 `env` 必须非空；否则环境视为未知，不跨未知消息段猜测。新写入与应用
  恢复路径都会给 assistant 消息写 env。

这里没有显式 topic/session reset。隔离依赖 env 边界标注与跨环境摘要投影，因此环境标签缺失或主题
改名时仍可能产生额外边界；需要绝对隔离的产品语义应新建 conversation，而不是把主题焦点当隔离墙。

## 单 Agent Loop

`agent/agentDriver.ts` 每轮先检查护栏，再发流式模型请求。带 `tool_calls` 的 assistant 消息与工具结果
持续累积到同一 messages；某轮不再发 `tool_calls` 时，该轮文本就是最终答案。

三个模型工具及底层实现：

| 模型工具 | 底层 | 证据登记 tool 值 |
|---|---|---|
| `search_book` | `research/tools/searchBooks.ts` | `search_books` |
| `search_web` | `webSearchService.webSearch` | `search_web` |
| `fetch_url` | `webReadService.readWebpage` | `read_page` |

护栏只限制行为，不替模型规划：精确重复调用会被拦截；搜索、读页、轮数与 token 达上限时注入强制
收口指令并把 `toolChoice` 设为 `none`。因护栏收口的答案标记为 `coverage='partial'`。

工具结果进入模型前先写候选证据登记簿。`src_N` 由数据库中的 `alias_ordinal` 分配；最终文本中的
`[[cite:src_N]]` 经 `exitCheck` 软校验，再由 `research/citationPromotion.ts` 晋升正式 Evidence，最后
由 `answer/renderAnswerV2.ts` 渲染为 `[C n]`。引用校验失败不会拦截答案交付。

## 持久化与恢复

- 每个任务只有一个生产 operation：`operationId(taskId, 'agent')`。
- 研究登记簿会话 id 为 `research:<taskId>`；研究状态、候选证据与最终 Evidence 仍按 task/session 落库。
- `recovery.ts` 先读 terminal state；没有终态时只检查 `agent` operation。operation 缺失或未完成回到
  `agent_running`，已完成且结果是 `FinalAnswer` 则进入 `completing`。
- 应用恢复同样只恢复 Agent operation，不会恢复 Probe、Direct 或待决策分支。
- v50 历史迁移创建的 `agent_pending_decisions` 仍物理存在，以遵守 append-only 迁移纪律；它是
  legacy/dead schema，当前生产链路没有读写者。删除会话时仍可清理该表的历史残留。

## 目录地图

| 路径 | 当前职责 |
|---|---|
| `appEntry.ts` | 应用入口：保存消息、冻结任务、启动 controller、runtime 事件转 UI 回调 |
| `controller.ts` | `startAgentTask` / `resumeAgentTask`，创建 xstate actor并暴露取消/订阅 |
| `workflowMachine.ts` | 单 `agent_running` 执行态与终态流转 |
| `agentAnswerActor.ts` | 召回摘要/近期轮次、组装运行计划、执行 Agent、晋升引用并渲染答案 |
| `agent/taskContract.ts` | 从原问题与冻结焦点机械生成 TaskContract |
| `agent/runPlan.ts` / `contextAssembly.ts` | 环境、书架、记忆与政策归一化为 `FrozenTaskPacket` |
| `agent/agentSystemPrompt.ts` | 稳定 system prompt；生产模板不含当前问题 |
| `agent/agentDriver.ts` | messages 组装与流式 tool loop |
| `agent/tools.ts` / `toolRuntime.ts` | 工具 schema、执行与候选证据登记 |
| `agent/guards.ts` / `limits.ts` | 去重、调用/轮数/token 预算与强制收口 |
| `conversationEnv.ts` | 环境标签生成与近期轮次的跨环境边界标注 |
| `research/` | 搜书、URL 规范化、资源解析、引用晋升与逐字校验等确定性能力 |
| `answer/` | 引用纯函数与 FinalAnswer 机械渲染 |
| `persistence/` | conversation/task/operation/registry/summary/terminal stores |
| `summary/` | 滚动摘要生成、CAS 更新、健康校验与可信 prior answer |
| `recovery.ts` / `appResume.ts` | 只依据 terminal + agent operation 断点恢复与交付 |
| `testing/` | 内存仓库与 fixtures |

已删除的 Probe、Direct、Decision 模块不属于生产地图；协议或迁移中为历史数据兼容而保留的类型/表，
也不得作为新状态或新调用链重新接线。

## 模型路由与 trace

生产循环使用 `llm/models.ts` 的 `agentResearch`，Agent Lab 使用 `agentLab`，滚动摘要使用 `summary`。
Agent Lab 是生产 `runAgentLoop` 的观测壳，不是平行实现。

Agent 驱动事件仍适配为既有 `research_*` runtime 事件，以保持 ChatPanel 进度与研究时间线兼容；这里的
“research”是 UI/trace 事件命名，不代表存在独立研究状态机。LLM trace label 为 `Agent 循环`。

## 阅读指引

| 要改什么 | 先读什么 |
|---|---|
| 状态流转 / 恢复 | `workflowMachine.ts` + `recovery.ts` + `appResume.ts` |
| 当前问题如何冻结 | `appEntry.ts` + `agent/taskContract.ts` |
| system prompt / 工具说明 | `agent/agentSystemPrompt.ts` + `agent/tools.ts` |
| 摘要、近期轮次、主题切换 | `agentAnswerActor.ts` + `conversationEnv.ts` + `persistence/conversationStore.ts` |
| messages 顺序 / 循环终止 | `agent/agentDriver.ts` + `agent/guards.ts` + `agent/limits.ts` |
| 检索与证据登记 | `agent/toolRuntime.ts` + `research/tools/searchBooks.ts` + `persistence/registryStore.ts` |
| 引用渲染 / 跳转 | `agent/exitCheck.ts` → `research/citationPromotion.ts` → `answer/renderAnswerV2.ts` |
| 进度 / 过程视图 | `appEntry.ts` → `ChatPanel/hooks/useChatStream.ts` → `ChatPanel/researchTimeline.ts` |
