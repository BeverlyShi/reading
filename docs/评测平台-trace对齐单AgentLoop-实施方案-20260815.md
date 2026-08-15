# 评测平台 Trace 对齐单 Agent Loop — 实施方案（2026-08-15）

> 背景：`docs/architecture/agent-v2.md` 描述的生产链路已经是**单 Agent Loop**——没有 Probe、
> Direct、Decision、Gate、Compose、Review、Repair。而 `tools/eval-platform/index.html` 的 trace
> 视图仍按那套已删除的多阶段流水线组织，同时新链路最关键的一批诊断埋点一条都没接。

## 一、诊断：现在坏在哪

### 1. `agent_loop` 埋点完全没有渲染（最严重）

产端 `traceAdapter.ts` 的 `AgentLoopTraceInfo` 有七个 stage，落盘 kind 为 `agent_loop`。
评测平台代码里 `agent_loop` 一次都没出现，全部掉进 `sectionOfEvent` 的 `default → 'other'`，
显示为 `traceSummary` 默认分支的 120 字截断 JSON。

| stage | 回答的问题 | 现状 |
|---|---|---|
| `task_scope` | 本轮能搜哪些书？模型报的 id 哪些被验真丢弃？有没有降级？ | 截断 JSON |
| `context_manifest` | prompt 装了什么？谁被预算砍了（`dropped_budget`）、谁被范围筛了（`filtered_scope`）、谁没通过可信度（`filtered_untrusted`）？ | 截断 JSON |
| `tool_context_compacted` | 哪几组工具原文被压成回执了？压前压后多少 token？ | 截断 JSON |
| `recent_turns_trimmed` | 近期原文窗口砍掉了几轮、砍了哪几条消息？ | 截断 JSON |
| `guard` | 第几轮被护栏拦了、拦的什么？ | 截断 JSON |
| `exit_check` | 零引用？非法别名？引用对不上原文？ | 截断 JSON |
| `citation_promotion` | 晋升了几条、剥掉了哪些（alias + code）？ | 截断 JSON |

这七条恰好覆盖今天 agent 答得差时的全部归因路径：**范围定歪了 / 记忆没注入 / 原文被压掉了 /
护栏掐早了 / 引用是编的**。现在一条都查不了。

### 2. 流程图画的是已删除的架构

`FLOW_NODES` 硬编码 `探测 → 直接作答 · 研究环 → 净室撰写 → 审查 → 修复 → 终局`。
7 个节点里 6 个在生产链路中已不存在，8 条边里 6 条恒为灰虚线。用户看到「大部分没走」，
但真相是「这些环节被删了」——**错的图比没有图更误导**。

### 3. 六环节分组已塌成一格

`探测 / 审查 / 修复` 恒空，实质内容全挤进「研究」。分组不再起分组作用。

### 4. 轮次链的预算条永远不显示

它解析 `begin_research` 工具返回文本里的「剩余预算：搜索 N 次，读页 N 次」，再配
`research_tool_gate` 的 `remainingBudget`。前者已删（`toolDefinitions.test.ts` 断言工具表里
没有 `begin_research`），后者已无生产写入点（`traceV2ToolGate` 随硬切阶段 4 删除）。

### 5. 唯一的写操作是隐形的

`import_to_bookshelf` 是循环里唯一改用户数据的工具。它的 `books_imported` runtime 事件不在
`RUNTIME_RESEARCH_TYPES` / `RUNTIME_PROBE_TYPES` / `RUNTIME_TERMINAL_TYPES` 任一集合里
→ 落 `other`；又不在 `RUNTIME_KEEP_TYPES` 里 → 被降噪规则默认隐藏。
**取材做错了不留痕，写操作做错了必须留痕**——现在恰好反着。

### 6. 工具回执在 trace 里是空的（产端埋点缺口）

`agentRunEventAdapter` 落 transcript 的 `tool_result.content` 取的是
`event.evidenceAliases.join('、')`。于是**凡是没产出证据的工具返回，trace 里就是一个空字符串**：

- `scope_denied`（bookId 越过检索沙箱）
- `import_denied`（来源不在导入沙箱里）
- 参数缺失、检索零命中、导入失败等一切错误回执

这些正是最需要看到的回执，而模型真正读到的那段文字一个字都没落盘。这是**产端缺口，不是 UI
缺口**——UI 再怎么改也变不出没落盘的数据。

### 7. 最终答案提取走的是备用路径

`ANSWER_LLM_LABELS`（直接作答 / 净室终稿撰写 / 作答定向修复）三个 label 都已不存在，
目前靠 `answer_finalize.answerBody` 兜住能显示，但「来源」标注是死代码。

### 非问题（确认无需改）

对话列表按 `conversationId` 分组，而新架构里 **Session 就是 conversation**
（`sessionId` 直接复用 `agent_conversations.id`），这一层天然对齐。

## 二、改造方案

组织轴从「预设的六个环节」换成循环的真实形状：**一次冻结 → N 轮循环 → 一次收口**。

### A. 环节重组（`SECTION_ORDER` / `SECTION_LABEL` / `sectionOfEvent`）

新增两个环节，保留旧环节仅供历史归档回放（无事件时自动不渲染）：

```
probe（探测·历史） → setup（开局：冻结与上下文） → research（循环）
  → closing（收口与交付） → answer/review/repair（历史） → finalize（终局） → other
```

`agent_loop` 按 stage 路由：

| stage | 归入 |
|---|---|
| `task_scope` / `context_manifest` / `recent_turns_trimmed` | `setup` |
| `guard` / `tool_context_compacted` | `research`（带 round，进对应轮卡片） |
| `exit_check` / `citation_promotion` / `final` | `closing` |

**轮次口径**：驱动器的 `round` 从 1 起，轮卡片用的 `turnIndex` 从 0 起
（见 `agentRunEventAdapter.adaptDriverEvent` 头注释）。`attachResearchRounds` 里必须
`_round = info.round - 1`，否则护栏与压缩会整体错位一轮。

### B. 七个 stage 的结构化渲染（`eventDetailHtml` + `traceSummary`）

不再是截断 JSON，每个 stage 按自己的语义渲染。重点：

- **`task_scope`**：模式（中文）+ 指名资源 + 沙箱书数/联网 + **降级标红** + 验真丢弃的 id + reason 原文。
- **`context_manifest`**：预算 used/limit + 按 provider 的 token 分布；条目表按 status 分组，
  `dropped_budget` / `filtered_scope` / `filtered_untrusted` **三档分开显示**——排查失忆时这三件事
  的处置完全不同，混成一句「被排除 N 段」等于没记。
- **`tool_context_compacted`**：round + `before→after` token（含节省比）+ 回执表
  （工具名 / 证据别名 / 摘要 / 是否可捞回）。
- **`exit_check`**：零引用、非法别名、对不上原文三种问题标红；干净时给一句「全部通过」。
- **`citation_promotion`**：晋升数 + 剥离明细（alias + code + message）。
- **`recent_turns_trimmed`** / **`guard`** / **`final`**：结构化一行。

### C. 流程图改成真实轮次链

删掉固定拓扑，改成从事件推导的真实链路：

```
冻结（范围·上下文） → 第1轮（工具名×n） → 第2轮 → … → 收口（引用校验） → 终态
```

节点全部由事件推导，不预设任何不存在的分支。每个节点显示该段的调用数/耗时/token，
异常（护栏、强制收口、压缩、写操作、终态非 completed）出徽章。点节点跳到对应环节/轮卡片。

### D. 写操作与沙箱拒绝可见化

1. **UI**：`books_imported` 加进 `RUNTIME_KEEP_TYPES`（不再被降噪隐藏），并给它专门的渲染
   （处理了几项、落地了哪几本）。轮次徽章增加「导入」。
2. **产端补埋点**（本方案唯一的 `src/` 改动）：`AgentRunEvent.tool_result` 增加
   `resultPreview`（`outcome.toolMessageContent` 的截断预览），`agentRunEventAdapter` 落
   transcript 时用它，而不是只落证据别名。这一条把 `scope_denied` / `import_denied` /
   零命中 / 参数错误等**所有回执**一次性补进 trace，不需要为每种拒绝码单独加字段。
3. **UI 据此出徽章**：轮卡片检测回执文本里的 `scope_denied` / `import_denied` → 「沙箱拒绝」。

### E. 顶部归因面板

在最终作答面板之上摊四盏灯，覆盖大部分初筛：

| 灯 | 数据源 |
|---|---|
| 本轮范围 | `task_scope`：模式 + 沙箱书数 + 是否降级 |
| 上下文 | `context_manifest`：进了几段 / 砍了几段 / 筛了几段 |
| 循环 | `guard` + `research_forced_closure`：护栏是否触发、转了几轮 |
| 引用 | `exit_check` + `citation_promotion`：是否全部验真通过 |

### F. 清理（只清死逻辑，不清历史兼容）

- 删掉轮次链的预算条（依赖已删除的 `begin_research` 与 `research_tool_gate`）。
- `SECTION_LABEL` 里给已删除环节的标签加「（历史）」后缀。

**硬约束：历史归档不能读崩。** 平台里那些「仅为历史 trace 保留」的分支一律不删，改法一律是
「新数据走新渲染，旧 kind 保留原样兜底」。

## 三、排期

| 优先级 | 内容 |
|---|---|
| P0 | B（七个 stage 渲染）、A（环节重组 + 轮次口径对齐）、D（写操作可见 + 产端 `resultPreview`） |
| P1 | C（流程图改轮次链）、轮次徽章扩展 |
| P2 | E（归因面板）、F（清理死逻辑） |

## 四、验收

- 用一条新 trace（app 里跑一轮带检索的提问）打开评测平台「对话」tab：
  - 开局区能看到本轮沙箱几本书、上下文哪几段被砍/被筛；
  - 循环区每轮能看到工具调用与**回执原文**（含 `scope_denied` 这类拒绝）；
  - 收口区能看到引用校验与晋升结果；
  - 流程图是真实轮次链，没有灰掉的假节点。
- 用一条历史归档 trace 打开：旧环节照常分组渲染，不报错、不空白。
- `pnpm tsc --noEmit` + `pnpm test` 绿（产端 `resultPreview` 改动需补单测）。
