# Agent V2 优化清单（2026-08-07）

> 状态：讨论稿  
> 目的：汇总当前 `main` 上仍值得推进的 Agent V2 优化点，作为后续方案评审与实施排序的入口。  
> 边界：本文不重复已经落地的检索收口修复，也不直接规定数据库字段或代码接口；专题设计仍以对应文档为准。

## 一句话判断

Agent V2 当前最需要优化的，不是继续增加 Prompt、搜索次数或模型调用，而是让系统先识别问题的性质，再选择正确的工作原语：确定性结构问题由代码查表，范围明确的问题直接读取，位置未知的问题才进入检索，长任务只向模型投影当前必要状态。

## 当前实施焦点（P0）

当前优先推进第 10 项“Probe 入口契约”：将 Probe System Prompt、首轮 Tool Description、
Turn 0 初始证据缺口与初始 Evidence Assessment 作为一个完整闭环设计和验收。该项的实施优先级为
P0；下文既有 P0 项仍表示独立的正确性风险，不因当前焦点而降级。

## 类比：图书馆里的三种工作

- 用户问“第二部分包含哪些章”，应由目录管理员查目录卡，这是确定性查表。
- 用户问“第二部分主要讲什么”，应把已确定的章节或章节摘要取出来阅读，这是有界读取与归纳。
- 用户问“作者在哪些地方讨论压力与睡眠的关系”，答案位置未知，才需要检索员跨章节搜索。

如果三类问题都交给检索员用关键词找，系统即使更勤奋，也可能在错误范围里消耗完预算。

```text
用户问题
   |
   v
Probe：只识别意图、约束与范围类型
   |
   v
代码解析真实范围
   |
   +-- 结构事实 ----------> TOC / 元数据读取
   |
   +-- 范围明确 ----------> 章节读取 / 章节摘要归纳
   |
   +-- 位置未知 ----------> 语义检索 / Web 检索
                              |
                              v
                    Evidence Assessment
                              |
                              v
                 Submit -> Gate -> Finalize
```

## 已有基础：继续保留，不重复建设

当前主干已经完成或基本完成以下能力，后续优化应建立在它们之上：

- Coverage bootstrap 去噪，结构骨架与正文证据不再混用；
- 显式目标语言、自然 semantic query 与 lexical query 分离；
- Evidence Assessment 结构化自评与 evidence-gap 去重；
- `closureReason` 与 `submissionOrigin` 分离，预算耗尽不再自动等于 `partial`；
- context note 与正文证据分栏，并限制 context note 被误引；
- 检索 lineage、Researcher delivery 与收口 trace；
- 无可执行动作时确定性切换到 submit-only；
- 引文逐字验真、Answer Gate、Review/Repair 与确定性 fallback。

这些能力解决的是“如何把检索与收口做得更可靠”。下面的优化重点解决“是否应该检索”“上下文是否可信”和“失败后是否在有效收敛”。

## 按工作流分类

后续新增优化项先归入对应阶段，再在标题中标注 `[P0]` / `[P1]` / `[P2]`。优先级表示实施
紧急度，不再作为文档的主目录。

### 1. Probe：理解、约束与路由

- `[P0]` Probe 入口契约：System Prompt、首轮 Tool Description、初始 evidence gap 与首轮检索意图（原第 10 项）；
- `[P0]` 不猜测书籍结构：只输出结构意图，交由代码基于 TOC 解析真实范围（原第 1 项）；
- `[P1]` Router 工作原语选择：区分查结构、读取已知范围与搜索未知位置（原第 9 项）。
- 

### 2. Research 启动与 Turn 0

- `[P0]` 将每个 relevance 初始 gap 绑定到 1–3 条必要的 `search_books` 或 `search_web` 调用，
  并由 Researcher Loop 以 Turn 0 执行（原第 10 项）；
- `[P1]` 为范围已经解析的问题选择直接读取，而不是概率性语义检索（原第 6 项）。

### 3. Research Loop：证据、完成度与恢复

- `[P0]` Probe 在 Turn 0 建立全 missing 的初始 Evidence Assessment，Researcher 后续只更新其证据状态，
  决定继续检索或 `submit_answer`（原第 10 项）；
- `[P1]` 章节摘要能力与论断粒度匹配的结构/摘要/正文证据（原第 7、8 项）；
- `[P0]` 研究恢复与首次执行等价（原第 3 项）。

### 4. Answer：直接交付与修复

- `[P0]` Direct 路径复用 Probe 已生成的最终正文，消除第二次模型调用（原第 5 项）；
- `[P0]` Repair 不收敛检测，避免在相同问题上空转（原第 4 项）。

### 5. 跨阶段：上下文与质量保障

- `[P0]` Compaction 的覆盖、stale 与重建状态正确性（原第 2 项）；
- `[P2]` Token 遥测与按需的 Research Projection（原第 11 项）；
- `[P1]` 覆盖主要题型的持续评测闭环（原第 12 项）。

## 详细优化项（按优先级）

### P0：正确性与状态一致性

### 1. Probe 不再猜测书籍结构

**问题**

Probe 在看不到 TOC 的情况下，可能把“第二部分”改写成模型猜测的章节范围，再冻结进任务契约。下游即使完全忠实，也是在执行错误任务。

**建议**

- Probe 只输出结构意图，例如 section ordinal、chapter ordinal 或命名章节；
- 代码读取 TOC 后解析真实成员，结构事实不得由模型补全；
- 用户说法与书籍结构冲突时，答案中显式纠偏；
- 无法解析结构时保留原始用户表述，并降级到现有检索路径，不伪造范围。

**验收**

- “第二部分”始终解析到 TOC 的真实范围；
- Probe 输出中不再出现无数据依据的章节编号补全；
- 解析失败时不污染 FrozenTask；
- 崩溃恢复前后得到同一结构范围。

### 2. 修复会话 Compaction 的状态正确性

**问题**

现有滚动摘要具备增量更新和 stale 状态，但覆盖游标、固定窗口与重建逻辑仍可能产生缺口、重叠、误判 stale，或在长会话中丢失早期有效约束。

**建议**

- `coveredThroughMessageId` 与版本游标由代码设置，不采信模型抄写结果；
- stale 检测不依赖固定 60 条历史窗口；
- 维护流程优先响应持久化的 stale 状态；
- 合法重建不得用 `prev=null` 无声丢弃窗口外已归纳状态；
- 删除会话时同时删除对应摘要，避免幽灵记忆。

**验收**

- 任意多次 compaction 后，“已覆盖段 + 最近原文窗口”无缺口、无重叠；
- 超过 60 条消息且没有编辑时，不会每轮误重建；
- 编辑早期消息后能 stale、停止注入并正确恢复；
- 删除会话后，Probe 不再收到旧 memory。

### 3. 保证研究恢复与首次执行等价

**问题**

研究 transcript、候选、预算与 tool result 虽已持久化，但部分重放可能因候选顺序、整批裁剪或同轮去重状态不同，生成与首次执行不一致的模型上下文。

**建议**

- 以持久化的 raw result 顺序重建候选；
- 预算裁剪结果必须随首次执行固化，恢复时不得重新按不同批次计算；
- 同轮“全文只附一次”等去重状态应可确定性恢复；
- 对 transcript 行做形状校验，区分坏 JSON、缺失 assistant 行和缺失 tool result 行。

**验收**

- 在每个持久化边界模拟崩溃，恢复后的模型可见消息逐字节一致；
- 候选 alias、预算余额、Evidence Assessment 与提交来源保持不变；
- 畸形 transcript 不会静默进入模型上下文。

### 4. 增加 Repair 不收敛检测

**问题**

结构性引用错配无法靠改写解决时，Review 与 Repair 可能重复命中同一问题，而修复稿正文没有实质变化，造成额外模型调用和延迟。

**建议**

- 对 repair 前后草稿做规范化 hash 或结构化 diff；
- 同一 blocking issue 集合且草稿无实质变化时，停止下一轮同构 Repair；
- 根据现有可引用证据选择删减论断、降级摘要或明确证据不足；
- 记录 `repair_no_progress` trace，区分模型失败与证据粒度不匹配。

**验收**

- 相同问题与相同草稿不会连续空转两轮；
- 跳过 Repair 不会绕过 Answer Gate；
- 用户拿到的是收窄后的可支持答案，或如实的证据不足说明。

### 5. Direct 路径复用 Probe 答案，取消第二次模型调用

**问题**

`answer_direct` 已要求 Probe 生成完整 `answerDraft`，但当前状态机进入 `answering_direct` 后会忽略这份内容，再调用一次 Direct Answer 模型重新生成答案。对“你好”这类寒暄尤其明显：Probe 已经给出可交付回复，第二次调用只增加延迟、成本和表达漂移。

**建议**

- `answer_direct` 的答案字段定义为可直接展示给用户的最终正文，不再称为仍需改写的“草稿”；
- 保留 direct operation 与终态持久化，但将 `answering_direct` 改为零模型转换：把 Probe 答案包装成 `FinalAnswer`；
- 保留幂等、崩溃恢复、`outputRef`、完成事件和终态落库，不直接从 Probe 绕过持久化；
- 删除失去职责的 Direct Answer 模型调用与相关空输出重试；
- 对寒暄、短改写、翻译、整理、创作及 `keep_restricted` 证据边界分别建立回归用例；
- 观察较长 transformation 是否受 Probe 输出上限影响，再决定是否需要独立的“无需检索但需要长生成”路径。

**已确认的 `answer_direct` Tool Definition**

新协议使用 `answer` 表示会原样交付给用户的最终正文，不再使用带有“仍需加工”含义的
`answerDraft`。`evidence_boundary` 只用于用户已经在决策卡确认保持不检索后的回收路径；用户
首次禁止检索、但问题仍需要新证据时，继续调用 `report_restricted`，不得用 direct 绕过决策卡。

```json
{
  "type": "function",
  "function": {
    "name": "answer_direct",
    "description": "直接作答，不检索新证据。answer 中的文本会原样发送给用户，不再经过任何改写，因此必须写成完整、自然的 Markdown 成文回答，不得写成草稿或提纲，不得包含 [[cite:src_N]] 引用标记——本路径没有检索证据可引。\n适用：寒暄/感谢/告别或谈论当前对话；翻译/改写/压缩/调整格式；只解释或整理用户已提供或选中的文本；头脑风暴与非事实性创作；用户已确认保持不检索后说明证据边界。\n不得仅因为你记得或认为自己知道答案就调用——只要回答依赖需要验证的事实、书籍具体内容或最新信息：允许检索时改用 begin_research，用户禁止检索时改用 report_restricted。\n不得与 search_books / search_web 同轮调用。",
    "parameters": {
      "type": "object",
      "properties": {
        "basis": {
          "type": "string",
          "enum": ["evidence_boundary", "transformation", "provided_text", "creative", "conversation"],
          "description": "先归类再作答，多项匹配时按本列表从上往下取第一个：\nevidence_boundary=用户已在决策卡确认保持不检索，只说明能确定的部分与缺少的证据，不得新增事实性断言；\ntransformation=改变已有内容的表达形式（翻译/改写/压缩/润色）；\nprovided_text=只解释或整理用户已提供或选中的文本，不做形式转换；\ncreative=头脑风暴、创作等非事实性产出；\nconversation=寒暄、感谢、告别或谈论对话本身。\n示例：「谢谢」→ conversation；选中文字「翻译成英文」→ transformation；「解释这段的论证结构」→ provided_text。"
        },
        "answer": {
          "type": "string",
          "minLength": 1,
          "description": "发给用户的最终 Markdown 回答。不得描述路由、工具调用或内部状态。basis=evidence_boundary 时只写能确定的内容与证据缺口。"
        }
      },
      "required": ["basis", "answer"],
      "additionalProperties": false
    }
  }
}
```

**代码修改范围**

1. `research/toolDefinitions.ts`
   - 用上述定义替换生产 `answer_direct`；
   - 新模型调用只暴露 `answer`，不再暴露 `answerDraft`；
   - 新 basis 集合固定为 `evidence_boundary | transformation | provided_text | creative |
     conversation`，不再向模型暴露 `system_context`。
2. `probe/normalize.ts`
   - `buildDirect` 从 `raw.answer` 读取非空最终正文并写入新决策字段；
   - 普通首轮只接受 `transformation | provided_text | creative | conversation`；
   - 仅 `task.pendingDecision.selectedOption.id=keep_restricted` 时由代码钉死
     `basis=evidence_boundary`，防止首次受限问题绕过 `report_restricted`；
   - 拒绝包含 `[[cite:src_N]]` 的 direct 正文，使 Probe 的既有协议修复重试有机会纠正；
   - 保留 `answer_direct` 与 `search_books/search_web` 不得同轮调用的机械校验。
3. `protocol/probe.ts` 与 `protocol/validation.ts`
   - direct 决策新增 `answer`，新运行结果必须写入该字段；
   - `answerDraft` 暂时保留为 deprecated 可选字段，只用于恢复旧 operation result；
   - 校验器对新结果校验 `answer`，恢复路径允许读取旧 `answerDraft`；
   - `system_context` 仅保留为旧落库决策的兼容值，不再出现在新工具 schema 或模型可选集合中。
4. `answer/directService.ts`、`answer/answerService.ts` 与 `answerActors.ts`
   - 删除正常 direct 路径中的 `chatComplete('answerDirect')`、专用 System Prompt 和空输出重试；
   - `answering_direct` operation 继续保留，负责幂等、恢复、`outputRef` 与终态持久化；
   - 纯代码读取 `decision.answer ?? decision.answerDraft`，包装为
     `FinalAnswer { body, evidenceIds: [], coverage: 'complete' }`，正文不得改写、trim 或重新生成；
   - 若恢复到既没有 `answer` 也没有旧 `answerDraft` 的历史 direct 决策，返回明确的可重试协议错误，
     不得静默恢复第二次模型调用。
5. `probe/probeService.ts`、测试夹具与相关单测
   - 将注释、fixture 与首轮 tool-call 样例从 `answerDraft` 更新为 `answer`；
   - `toolDefinitions.test.ts` 校验 required 字段为 `basis + answer`、basis 枚举和
     `additionalProperties=false`；
   - `probeNormalize.test.ts` 覆盖新字段、非法 basis、伪引用、首次受限与 `keep_restricted`；
   - `answerDirectAndService.test.ts` 改为断言零模型调用、正文逐字相等和旧 `answerDraft` 恢复；
   - 工作流集成测试统计 direct 全链路只有 Probe 一次 LLM 调用。
6. `docs/architecture/agent-v2.md`
   - 更新 direct 路径职责：`answering_direct` 是零模型持久化/包装 operation，不再是第二次作答；
   - 刷新“最后核实”日期，并明确研究环的 `answerDraft` 不在本次改名范围内。

**兼容边界**

- 禁止全局替换 `answerDraft`：Researcher、Answer Gate、Review/Repair 中的 `answerDraft` 仍表示
  带证据的研究答案草稿，与 direct 路径无关；
- 新 Probe 决策只写 `answer`，旧 `answerDraft` 只读不写；
- 已完成的 direct operation 继续直接重放既有 `FinalAnswer`，不重新包装也不重新生成；
- 本次不增加数据库 migration，兼容逻辑位于协议解析与 direct operation 执行层。

**验收**

- `answer_direct` 的最终正文逐字等于 Probe 提交的答案字段；
- Direct 路径只发生一次 LLM 调用，Trace 不再出现“直接作答”第二次模型请求；
- Probe 完成后、direct operation 落库前模拟崩溃，恢复后仍交付同一答案；
- direct operation 已完成后恢复，不重复生成或重复写入；
- `keep_restricted` 仍保持 `evidence_boundary` 语义；
- 首次遇到“问题需要证据 + 用户禁止检索”时仍走 `report_restricted`，不被
  `answer_direct(evidence_boundary)` 抢路由；
- 新工具调用使用 `answer`，旧 `answerDraft` operation result 仍可恢复；
- direct 正文含 `[[cite:src_N]]` 时协议拒绝，不会把伪引用原样交付；
- 长文本被截断时能被协议校验发现，不静默交付残缺正文。

## P1：工具选择、证据粒度与质量

### 6. 为范围明确的问题增加“直接读取”路径

**问题**

当 TOC 已经确定目标是第 5–9 章时，继续按章节发语义 query，会把确定性范围问题变成概率检索问题。固定搜索次数也无法覆盖任意数量的章节。

**建议**

- 增加结构范围解析后的读取策略，不新增通用文件工具；
- 读取成本按字符数/token 预算控制，而不是按搜索调用次数控制；
- 小范围可读取原文，大范围优先读取章节摘要；
- 范围过大或内容缺失时，再退回语义检索补洞。

**验收**

- “第 N 章讲什么”不依赖随机语义命中；
- “第二部分讲什么”覆盖范围内全部章节；
- 不会因章节数大于搜索预算而让尾部章节零证据；
- 无摘要的旧书可以平滑降级。

### 7. 建立章节摘要能力

**问题**

当前 chunk context note 适合局部召回，但不能稳定支撑章节级概括。章节级论断配点句级引文，容易触发 citation mismatch。

**建议**

- 在索引阶段生成可版本化的章节摘要，并保留章节边界与来源；
- 摘要是派生数据，可由章节原文重建，不替代原文真值；
- 首次只服务章节/section 概览，不扩展成通用知识缓存；
- 对已有书籍提供按需回填，避免强制一次性重建全部书库。

**验收**

- 每个目标章节都有可追溯摘要或明确的缺失状态；
- 摘要版本变化可触发失效与重建；
- 章节概览不再依赖若干散落 chunk 反推主旨；
- 摘要生成失败不阻塞导入或普通阅读。

### 8. 引入与论断粒度匹配的证据类型

**问题**

TOC 结构事实当前缺乏可引用载体；章节级主张也缺乏章节级证据。模型只能不引用，或把点句引用硬套到结构/章节主张上。

**建议**

- 区分正文证据、章节摘要证据与结构证据；
- structural evidence 锚定 TOC/书籍结构，不伪装成正文 chunk；
- chapter-summary evidence 同时携带摘要版本与原文范围；
- Answer Gate 按证据类型校验允许支撑的主张粒度。

**验收**

- “第二部分包含第 5–9 章”可引用结构证据；
- “第 5 章主要讨论……”可引用章节摘要证据；
- 结构证据不能被用于支持正文事实，摘要证据不能伪装成逐字引文。

### 9. 明确 Router 的工作原语选择

**问题**

当前 Probe 的核心分支仍偏向 direct 或 investigate，无法明确表达“查结构”“读取已知范围”和“搜索未知位置”的差异。

**建议**

- 第一阶段不急于增加新的状态机大分支，可先由 investigate 内部代码策略选择读取或搜索；
- 将选择依据做成确定性输入：结构范围是否已解析、范围大小、摘要可用性、是否要求外部最新信息；
- 只有离线评测证明路由稳定后，再考虑把 read 变成独立工作流状态。

**验收**

- Trace 能解释本次为什么选择 direct read 或 search；
- 同一冻结任务在恢复后保持相同策略；
- 代码策略失败时有明确降级顺序，不由模型临时发明工具链。

### 10. Probe 入口契约：Prompt、首轮工具与 Turn 0 证据缺口

**问题**

当前 Probe 已可在 `begin_research` 同轮给出 1–3 条 `search_books` / `search_web` 调用，
Researcher Loop 会将其作为 Turn 0 执行。新方案要求 Probe 同时建立“回答需要哪些证据”的初始
`assessment`：由于尚未看到材料，所有 required 维度必须为 `missing`，`supportingAliases` 必须为空，
整体结论必须为 `insufficient`。这不是证据充分性结论，而是后续研究环要持续更新的初始检查表。

当前阻塞点在去重语义：`gapFingerprint = gapId + tool + targetRefs`，并且执行器在同一轮内按调用
逐条递增计数。因此，多部分枚举题若用三条不同 query 共同覆盖一个自然 gap，第二、三条会被
`duplicate_evidence_gap` 拒绝；若为了绕开门禁虚构三个维度，又违反“不要为了完整凑维度”的约束。
需要把 gap 去重从“调用级”改为“研究轮级”，同时继续用 query 指纹阻止完全相同的检索。

**建议**

#### 10.1 Probe System Prompt 优化

- 保留一个唯一的 `resolvedQuestion`，不得把它拆成彼此独立的任务；
- 对 `relevance` 研究，Probe 显式识别回答所需的稳定证据维度，并在 `begin_research` 同轮直接
  给出 1–3 条最关键的 `search_books` / `search_web` 检索意图；多条 query 可以共同服务同一 gap；
- Probe 同轮给出完整且一致的初始 `assessment`，但不得声称任何维度已被证据支持；
- `coverage` 保持现有代码 bootstrap：由已冻结的书/章节范围构造结构读取，不要求 Probe 生成
  gap、query 或 assessment。

#### 10.2 首轮 Tool Description 优化

- 每条检索意图包含稳定 `gapId`、query、工具和目标范围；每条调用只绑定一个 gap，但同一 gap
  可由同轮多条互不重复的 query 并发覆盖；
- `assessment` 每次搜索调用必填。同轮并发调用必须携带完全相同的 assessment；Turn 0 的初始
  assessment 只描述证据需求，所有维度均为 missing，不把未知状态伪装成已评估结果；
- `attemptFingerprint(query + tool + targetRefs)` 负责阻止完全重复的 query；
  `gapFingerprint(gapId + tool + targetRefs)` 只统计占用过该 gap 的不同研究轮，不按同轮调用数计数；
- 同一 gap 同一轮允许多条不同 query，跨轮最多尝试两轮；第三个不同研究轮再次检索同一 gap 时
  才返回 `duplicate_evidence_gap`。

##### 10.2.1 已确认的 `begin_research` Tool Definition

`begin_research` 对模型暴露扁平的 `refs` 与 `sourceMode`，不再要求模型组装内部协议对象
`resolvedScope` / `sourceConstraint`。`no_retrieval` 不属于本工具的合法来源模式：问题需要证据但
用户禁止检索时必须调用 `report_restricted`。

```json
{
  "type": "function",
  "function": {
    "name": "begin_research",
    "description": "当回答需要新证据、且用户未禁止检索时调用，启动研究。本轮附带行为由 evidenceGoal 决定：coverage 时首批结构读取（目录/引言/章节/全文）由代码执行，本轮不得附带任何检索调用，也不得提前猜后续 query；relevance 时必须同轮附带 1～3 个最关键的 search_books / search_web 调用——按「当前缺什么独立证据」组织，不要把问题里的名词机械拆成检索，单跳问题默认 1 个。只发起首批缺口，后续留给研究环下一轮，不要预测总轮数、不要穷举子问题。",
    "parameters": {
      "type": "object",
      "properties": {
        "evidenceGoal": {
          "type": "string",
          "enum": ["coverage", "relevance"],
          "description": "判据一句话：问题把书当**对象**（问这本书整体长什么样）还是当**来源**（问书里某个内容）？coverage=前者，仅限指向全书/全章结构脉络的问题（讲了什么/概括/主要内容/目录/结构）；relevance=后者，查找最相关的事实、原因、观点或数据。判例：「核心观点/主要主张是什么」→ relevance（问的是主张，不是结构）；「书里关于X怎么讲」「作者对X的看法」→ relevance（主题指向）；措辞带「这本书」不改变判定。「这本书讲了什么，重点说下方法论」→ coverage，且把「方法论」这个具体诉求原样保留进 resolvedQuestion，不得丢掉概览诉求。"
        },
        "complexity": {
          "type": "string",
          "enum": ["single_point", "multi_part"],
          "description": "可省略，缺省 multi_part；coverage 任务忽略本字段。single_point=单一概念定义或单一事实查询（「什么是X」「Y的作者是谁」）；枚举/比较/综合类诉求或拿不准时一律 multi_part——误判成 single_point 会让研究预算过早收紧。"
        },
        "resolvedQuestion": {
          "type": "string",
          "description": "指代消解后的独立问题：用真实对象名替换「它/这本书/上面第二点」等指代，写明用户明确提出的来源限制，使问题脱离聊天记录仍可独立理解；不得补充用户未提出的分析维度、前提或子问题。"
        },
        "refs": {
          "type": "array",
          "items": { "type": "string" },
          "description": "限定研究范围的资源 ref，只能取自 available_refs；不限定范围时给空数组。"
        },
        "sourceMode": {
          "type": "string",
          "enum": ["none", "book_only", "web_required"],
          "description": "用户明确提出且仍有效的来源限制：none=未提出；book_only=只根据书内；web_required=必须联网。"
        },
        "answerRequirements": {
          "type": "array",
          "description": "题面明确写出的作答要求（可选，没有则省略）：只做结构化转录，不得发明题面没有的要求。",
          "items": {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "enum": ["language", "format", "length", "depth", "structure", "source", "time"],
                "description": "structure=明确要求的结构（比较维度/分项/框架/时间线）；source=来源等级限制；time=时间口径或截止时间；language/format/length/depth=语言/格式/篇幅/深度。"
              },
              "value": { "type": "string", "description": "保留题面原文措辞。" }
            },
            "required": ["type", "value"]
          }
        }
      },
      "required": ["resolvedQuestion", "refs", "sourceMode", "evidenceGoal"]
    }
  }
}
```

##### 10.2.2 已确认方向的 `search_books` Tool Definition

以下版本采用“Turn 0 即建立初始 assessment”的方案，并修正同一段描述中两个容易误导模型的点：
`targetRefs` 既然是 required，就明确规定“不额外限定时传空数组”；保留 `queryLanguage` 用于 trace
和评测观测，但实际语言合法性仍由 query 文本与目标资源语言校验，不能只相信模型自报值。

```json
{
  "type": "function",
  "function": {
    "name": "search_books",
    "description": "在书籍正文中做语义检索，取回与查询相关的原文片段。只能与 begin_research 同轮调用，或在研究已经开始后使用。部分结果附带 context_note [non-citable]：AI 生成的导航说明，只用于判断命中是否相关、覆盖了什么内容（定义/原因/方案等），不是书籍原文——禁止从 context_note 生成 citationQuotes 或事实性主张，citation quote 与事实主张只能取自候选正文本身。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "query": {
          "type": "string",
          "description": "用一个完整自然短句描述当前尚缺的那份证据。先想清楚『我现在还不知道什么』，再把缺口写成一句检索请求，不要机械复述用户问题或堆叠名词。定义、原因、论证、观点、比较类问题保留疑问词；只有查专名、数字、逐字出处定位时才使用紧凑关键词串。同一证据缺口的多个侧面可在同一轮用多条互不重复的 query 并发覆盖并共用 gapId；互不重叠的独立缺口使用不同 gapId。多部分枚举题一轮并发覆盖不同部分，至多两轮取齐后收口。query 语言必须与目标书籍正文语言一致；未标注时使用用户问题语言。"
        },
        "targetRefs": {
          "type": "array",
          "items": { "type": "string" },
          "description": "限定检索范围的书籍或章节 ref，只能取自冻结研究上下文允许的 refs；不需要进一步限定时传空数组。"
        },
        "queryLanguage": {
          "type": "string",
          "description": "本条 query 实际使用的语言代码，用于 trace 与评测观测；必须与 query 文本一致，不能替代代码对 query 文本和目标资源语言的校验。"
        },
        "gapId": {
          "type": "string",
          "description": "本次检索针对的证据缺口，必须等于本次 assessment.answerDimensions 中某个 necessity=required 且 status=missing 的维度 id。同轮多条不同 query 可以指向同一维度；完全相同的 query 仍会被拒绝。全部 required 维度均 supported 时不要再检索，应调用 submit_answer。"
        },
        "assessment": {
          "type": "object",
          "additionalProperties": false,
          "description": "结构化自评，每次调用必填，表示本次调用时点的完整证据状态，不是增量 diff。首轮与 begin_research 同轮时，基于问题列出回答所需维度，全部 status=missing、supportingAliases=[]、verdict=insufficient。此后维度集合保持稳定，只更新状态和来源；不要为了看起来完整而凑维度。同轮并发调用必须携带完全相同的 assessment。",
          "properties": {
            "answerDimensions": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "id": { "type": "string", "description": "跨轮保持稳定、供 gapId 引用的维度标识。" },
                  "label": { "type": "string", "description": "维度的人类可读说明。" },
                  "necessity": { "type": "string", "enum": ["required", "optional"] },
                  "status": { "type": "string", "enum": ["supported", "missing"] },
                  "supportingAliases": {
                    "type": "array",
                    "items": { "type": "string", "pattern": "^src_\\d+$" },
                    "description": "已支持该维度的 src_N 别名；Turn 0 必须为空数组。"
                  }
                },
                "required": ["id", "label", "necessity", "status", "supportingAliases"]
              }
            },
            "verdict": {
              "type": "string",
              "enum": ["sufficient_complete", "sufficient_partial", "insufficient"],
              "description": "任一 required 维度 missing 时为 insufficient；required 全 supported 且只有可选项或真实边界缺失时为 sufficient_partial；必需主张均有证据时为 sufficient_complete。搜索调用必然仍有 required+missing，因此必须为 insufficient。"
            }
          },
          "required": ["answerDimensions", "verdict"]
        }
      },
      "required": ["query", "targetRefs", "gapId", "assessment"]
    }
  }
}
```

##### 10.2.3 已确认方向的 `search_web` Tool Definition

`search_web` 与 `search_books` 共用相同的 gap、assessment、同轮一致性和轮级去重规则，但不复制
书籍工具的 `targetRefs` 与正文语言约束。Web 没有书籍范围，因此其 gap 指纹自然等价于
`gapId + search_web + []`；时效和领域由 `freshness` / `topic` 表达。

```json
{
  "type": "function",
  "function": {
    "name": "search_web",
    "description": "联网检索，取回与当前证据缺口相关的网页结果。只能与 begin_research 同轮调用，或在研究已经开始后使用。检索结果摘要可以用于判断来源是否相关；当摘要被截断、语义不完整，或需要核对复杂论断的上下文时，再对相应结果调用 read_page。\nquery 中不得使用『昨天/昨日/今天/最新/近期/yesterday/today/latest』等相对时间词。涉及时间时，必须根据 task.currentDate 或已解析的 resolvedQuestion 换算成明确日期或时间范围；需要宽泛的近期过滤时可同时使用 freshness。\n行情、股价和财务数据查询必须设置 topic=finance，并在 query 中使用英文公司名或股票代码；时事新闻设置 topic=news；其他问题使用 general 或省略 topic。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "query": {
          "type": "string",
          "description": "用一个完整、自然的检索语句描述当前仍缺少的证据，不要机械复述用户原问题或堆叠关键词。query 应包含必要的主体、关系和已解析的绝对时间范围，使其脱离聊天记录仍可理解。\n同一证据缺口需要从多个不同角度取证时，可以在同一轮提交多条互不重复的 query，并共用同一个 gapId；互不重叠的独立缺口使用不同 gapId。完全相同或只有无意义措辞变化的 query 不得重复提交。\nquery 语言应根据目标网页来源选择：中文来源优先使用中文，英文或国际来源优先使用英文；不要因为当前书籍是英文，就强制所有网页检索使用英文。"
        },
        "freshness": {
          "type": "string",
          "enum": ["day", "week", "month", "year"],
          "description": "可选的结果时效过滤。仅在问题确实要求近期信息时使用。freshness 是宽泛过滤条件，不能替代 query 中已经明确要求的具体日期或时间范围。"
        },
        "topic": {
          "type": "string",
          "enum": ["general", "news", "finance"],
          "description": "可选的结果领域。finance=行情、股价和财务数据；news=新闻事件及近期报道；general=其他网页资料。没有明确领域时省略或使用 general。"
        },
        "queryLanguage": {
          "type": "string",
          "description": "本条 query 实际使用的语言代码（ISO 639-1，例如 en、zh），用于 trace 和评测观测。必须与 query 文本一致，但不替代代码对 query 内容的检查。"
        },
        "gapId": {
          "type": "string",
          "description": "本次检索针对的证据缺口，必须等于本次 assessment.answerDimensions 中某个 necessity=required 且 status=missing 的维度 id。同轮多条不同 query 可以指向同一维度；完全相同的 query 仍会被拒绝。全部 required 维度均 supported 时不得继续检索，应调用 submit_answer。"
        },
        "assessment": {
          "type": "object",
          "additionalProperties": false,
          "description": "本次调用时点的完整证据状态，不是相对上一轮的增量 diff。首轮与 begin_research 同轮时，基于用户问题列出回答所需的证据维度；所有维度必须 status=missing、supportingAliases=[]，verdict=insufficient。此后维度集合保持稳定，只更新 status 和 supportingAliases。同轮并发的所有 search_books / search_web 调用必须携带完全相同的 assessment。",
          "properties": {
            "answerDimensions": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "id": { "type": "string", "description": "跨轮保持稳定、供 gapId 引用的维度标识。" },
                  "label": { "type": "string", "description": "维度的人类可读说明。" },
                  "necessity": { "type": "string", "enum": ["required", "optional"] },
                  "status": { "type": "string", "enum": ["supported", "missing"] },
                  "supportingAliases": {
                    "type": "array",
                    "items": { "type": "string", "pattern": "^src_\\d+$" },
                    "description": "已支持该维度的 src_N 别名；Turn 0 必须为空数组。"
                  }
                },
                "required": ["id", "label", "necessity", "status", "supportingAliases"]
              }
            },
            "verdict": {
              "type": "string",
              "enum": ["sufficient_complete", "sufficient_partial", "insufficient"],
              "description": "任一 required 维度 missing 时为 insufficient；required 全部 supported、但存在真实证据边界时为 sufficient_partial；必需主张均有证据时为 sufficient_complete。调用搜索工具时必须仍存在 required+missing 维度，因此 verdict 必须为 insufficient。"
            }
          },
          "required": ["answerDimensions", "verdict"]
        }
      },
      "required": ["query", "gapId", "assessment"]
    }
  }
}
```

两种搜索工具的边界如下：

| 项目 | `search_books` | `search_web` |
|---|---|---|
| 范围 | 必填 `targetRefs`；空数组表示不进一步收窄 | 不使用 `targetRefs` |
| query 语言 | 必须匹配目标书正文语言 | 根据目标网页来源选择 |
| 时效 | 通常不需要 | 绝对日期 + 可选 `freshness` |
| 领域 | 无 | 可选 `general` / `news` / `finance` |
| gap / assessment | 使用共享协议 | 使用共享协议 |
| 同 gap 并发 | 允许不同 query | 允许不同 query |

常见误区：`freshness=week` 只是搜索引擎的宽泛过滤器，不是精确日期条件。用户要求明确时间范围时，
绝对日期仍须写入 query，`freshness` 只能辅助召回。

#### 10.3 Turn 0 执行与后续 Assessment 更新

- Probe 只生成工具调用意图，不直接执行检索。实际调用、预算、门禁、候选登记与引用验证仍由
  Researcher Loop 以 `turnIndex=0` 执行，不得绕过研究会话；
- Probe 在 Turn 0 建立 Evidence Assessment 的维度集合；首轮所有状态必须是 missing，不允许引用
  尚未登记的 `src_N`；
- Turn 0 返回真实材料后，Researcher 沿用相同维度 id，在下一次动作前把有证据的维度更新为
  supported 并登记 supportingAliases；仅对 required+missing 的 gap 继续检索；
- 同一轮多条调用若携带不同 assessment，整批在执行前以 `assessment_mismatch` 拒绝，避免并发调用
  对同一证据状态各说各话；
- 同一 gap 可以在下一研究轮更换 query、范围或工具继续补证，但同一个
  `gapFingerprint(gapId + tool + targetRefs)` 最多占用两个不同的 `turnIndex`；全部 required 维度
  supported 后只能 `submit_answer`。

```text
Probe / Turn 0
  初始 assessment（required 全 missing）
        |
        +-- query A --+
        +-- query B --+--> 同一 gap、同一研究轮，只计 1 次 gap 尝试
        +-- query C --+
                         |
                         v
Researcher 下一轮：登记 src_N，更新 supported / missing
        |
        +-- 仍缺证据 --> 第 2 个研究轮可重试该 gap
        +-- 已充分 ----> submit_answer
        +-- 第 3 轮再试 -> duplicate_evidence_gap
```

常见误区：允许同轮共享 `gapId` 不等于关闭去重。完全相同的 query 仍由 `attemptFingerprint`
拦截；放宽的只是“同一个真实证据缺口需要同轮从多个不同角度取证”的合法并发。

#### 10.4 代码修改范围与兼容策略

采用边界适配，不把 Agent 内部协议一并扁平化：模型输出 `{ refs, sourceMode }` 后，由 Probe
归一化器继续生成内部 `resolvedScope` / `sourceConstraint`。因此 TaskContract、Research
Session、Research Loop、持久化结构和恢复协议保持不变，不增加数据库 migration。

1. `research/toolDefinitions.ts`
   - 用 10.2.1 的定义替换生产 `begin_research`；
   - required 字段改为 `resolvedQuestion + refs + sourceMode + evidenceGoal`；
   - `toolDefinitions.test.ts` 的消费字段清单同步改为 `refs` / `sourceMode`。
2. `probe/normalize.ts`
   - 新协议从 `raw.refs` 读取范围，从 `raw.sourceMode` 读取来源限制；
   - 将合法 refs 继续转换成内部 `UnambiguousScope`，将 sourceMode 转换成内部
     `SourceConstraint`；
   - 迁移期兼容旧候选工具的 `resolvedScope.refs` / `sourceConstraint.mode`，使 Prompt Lab
     仍可对新旧 Tool Definition 做 A/B；新生产工具只写新字段；
   - 新协议严格要求 refs 为数组，sourceMode 必须是 `none | book_only | web_required`；缺失、
     非法值或 `no_retrieval` 均触发 Probe 协议修复，不得静默回落；
   - `allow_once` / `keep_restricted` 仍由代码钉死，模型自报值不得覆盖既成决定。
3. `probe/payload.ts`
   - 模型输入末尾的合法 ref 提示从
     `resolvedScope.refs / candidateRefs / targetRefs` 改为
     `refs / candidateRefs / targetRefs`，避免继续诱导旧字段。
4. Probe 测试
   - `probeNormalize.test.ts` 覆盖空 refs、合法/编造 refs、三种 sourceMode、非法
     `no_retrieval`、会话级来源约束、allow_once 和旧外形兼容；
   - `probeService.test.ts` 的 begin_research tool-call fixture 改用新外形；
   - `probePayload.test.ts` 断言用户消息不再出现 `resolvedScope.refs`；
   - `toolDefinitions.test.ts` 校验新 schema、required 字段与 consumed fields。
4b. Probe System Prompt
   - 删除「问题拆分」独立职责（与 10.1 唯一 `resolvedQuestion` 冲突），替换为 relevance
     的证据维度识别与初始 assessment 职责（全 missing / verdict=insufficient / aliases 空，
     gapId 指向 required+missing 维度）；
   - 约束识别的落点改为扁平 `sourceMode` / `answerRequirements`，不再出现
     `resolvedScope` / `sourceConstraint` 等内部对象名；
   - `answer_direct.answerDraft` 表述保持现状（第 5 项改名不在本次范围）；
   - coverage 分支（不附带搜索、不生成 gap/query/assessment）保留。
5. `research/toolDefinitions.ts` 与 assessment 协议
   - 分别用 10.2.2 / 10.2.3 更新 `search_books` / `search_web`，并使用相同的 assessment 生命周期；
   - 保留可选的 `queryLanguage` 观测字段，`targetRefs` 改为必填数组，空数组表示不进一步收窄；
   - `search_web` 不新增没有执行语义的 `targetRefs`；继续使用现有 `freshness` / `topic`，不在本次
     方案中预测性增加 domains 等尚未接线的参数；
   - relevance Turn 0 也要求 assessment；coverage bootstrap 不调用搜索工具，因此不受此规则影响；
   - `protocol/researchAssessment.ts` 的生命周期说明改为“Probe 建立维度，Researcher 更新状态”，
     并增加 Turn 0 初始状态校验。
6. `research/queryFingerprint.ts`、`research/tools/toolGate.ts` 与 `research/toolExecutor.ts`
   - 保留 query 级 `attemptFingerprint`，同批完全相同的 query 仍然拒绝；
   - gap 指纹不增加 query，但其计数单位改为不同 `turnIndex`，同轮多条不同 query 共用一次；
   - 执行整批调用前校验 assessment 规范化结果完全一致，不一致返回新的
     `assessment_mismatch` 协议错误；
   - 不再在同一批处理中为每条调用递增本地 gap 轮次；批次通过门禁后只登记当前 turn 一次。
7. `persistence/registryAttemptStore.ts`
   - `consumedGapFingerprints` 从按记录数统计改为按 `COUNT(DISTINCT turn_index)` 统计；
   - 不新增表或 migration，已有调用记录仍可按 turn_index 重算轮级次数；
   - 恢复时必须得到与未中断执行相同的 gap 轮次，避免 crash 后把同轮并发误算成多轮。
8. 搜索门禁与恢复测试
   - 同轮相同 gap、不同 query：全部允许且 gap 轮次只增加 1；
   - 同轮相同 gap、完全相同 query：第二条由 attempt 指纹拒绝；
   - 同轮 assessment 不一致：执行任何搜索前整批拒绝；
   - 同一 gap 第二个研究轮允许，第三个研究轮拒绝；
   - Turn 0 assessment 出现 supported、非空 aliases、非 insufficient 或 gapId 未指向
     required+missing 时拒绝；
   - 持久化恢复、同轮跨 `search_books` / `search_web`、书内不同 targetRefs，以及 Web 空范围指纹
     的边界分别覆盖；
   - Web 相对时间词、绝对日期、freshness/topic 和 queryLanguage 透传分别覆盖。
9. Prompt Lab 与架构文档
   - Prompt Lab 动态读取生产 Tool Definitions，无需新增专用协议；归一化器的双外形兼容保证
     旧候选仍可参与 A/B；
   - 生产接线完成后更新 `docs/architecture/agent-v2.md` 的 Probe 工具边界并刷新最后核实日期。

#### 10.5 实施前补充说明（2026-08-07 代码核对后评审）

以下四点由对照 `main` 现状代码的评审补充，实施时按此执行：

1. **“两轮上限”是有意放宽，不只是计数口径修正。** 当前语义是每个
   `gapFingerprint` 只允许成功尝试 1 次（`toolGate` 中 `priorCount > 0` 即拒），本方案
   改为“最多占用 2 个不同研究轮”，等于把每个 gap 的跨轮重试预算翻倍。这是显式决策：
   接受放宽，由既有总搜索预算兜底，不另设新预算。
2. **轮级上限只对同 `(gapId, tool, targetRefs)` 组合生效，存在跨工具/跨范围逃逸面。**
   同一真实 gap 换工具或换 targetRefs 会得到新指纹、重置计数。这是继承自现有语义的
   已知边界，本次不修，靠总搜索预算兜底；文档记录在案即可，不为此新增机制。
3. **Turn 0 严格校验被拒后的恢复路径。** Turn 0 检索调用来自 Probe，任务已冻结，走不了
   Probe 协议修复；初始 assessment 非法（出现 supported、非空 aliases、非 insufficient、
   gapId 未指向 required+missing）时按普通协议错误拒绝，拒绝结果进入研究 transcript，
   由 Researcher 在 Turn 1 重新发起检索补救。现有的一次性防死锁豁免
   （`priorAssessmentViolation`）不扩展到 Turn 0。验收补充：Turn 0 全部检索被拒时研究
   会话不得死锁，Researcher 能在下一轮正常重发检索。
4. **assessment“每次必填”的实际改动面比字面小。** `search_books` / `search_web` 的
   schema 层 assessment/gapId 已是 required（Turn 0 与后续轮共用同一工具对象），本次真正
   要改的是：把执行器硬闸从 `requireAssessment: turnIndex >= 1` 收紧到含 Turn 0（仅
   relevance；coverage bootstrap 不走搜索工具不受影响），并新增 Turn 0 初始状态校验
   （全 missing / verdict=insufficient / supportingAliases 为空）。`submit_answer` 的
   assessment 仍为 schema 可选，收口调用不在本次“必填”范围内。

**验收**

- 新 `begin_research` 只向模型暴露 `refs` / `sourceMode`，内部冻结结果仍为既有
  `resolvedScope` / `sourceConstraint`；
- `sourceMode=no_retrieval` 或必填字段缺失时协议拒绝，并引导选择 `report_restricted`；
- Prompt Lab 可同时归一化旧外形与新外形，支持同输入 A/B；
- 模型输入中的合法 ref 路径提示与新 schema 一致；
- Probe 的 relevance Turn 0 `search_books` / `search_web` 参数包含同一份合法的初始 Evidence
  Assessment，全部 required 维度为 missing 且 aliases 为空；
- 每条 relevance Turn 0 检索都可追溯到稳定 gap；同一 gap 可以由同轮多条不同 query 覆盖，
  不要求把枚举题人为拆成多个维度；
- 同轮同 gap 的多条调用只消耗一次 gap 轮次，完全重复 query 仍被拒绝；第二轮补证允许，第三轮拒绝；
- Turn 0 完成后，Researcher 沿用而非重建 assessment，并能说明每个初始 gap 的状态与下一步理由；
- 用户要求“必须联网”时，至少一个 required gap 在 Turn 0 使用 `search_web`，且最终答案仍须满足
  既有 web evidence gate；
- Web query 不含未解析的相对时间词；明确日期范围写入 query，`freshness` 不替代精确日期；
- 崩溃恢复后保留相同的 gap、query、工具、目标范围、绑定关系及后续评估状态；
- 单点问题不会为凑数量虚构多个 gap；复杂问题首轮最多 3 条搜索调用，而不是强制 3 个 gap；
- Turn 0 全部检索被拒时研究会话不死锁，Researcher 能在下一轮重新发起检索。

## P2：上下文成本与可观测性

### 11. 先建立 token 遥测，再决定 Research Projection

**问题**

研究环完整回灌 transcript 有硬预算上限，暂不能仅凭直觉认定必须压缩；但长 tool result、修复消息和 schema 累积仍可能挤压有效证据。

**建议**

- 分别统计 system、FrozenTask、tool schema、transcript、候选正文和 context note 的 token；
- 观察 p50/p90/p99、截断率、首 token 延迟与答案质量；
- 只有数据证明全量回灌成为瓶颈时，才启用 `权威状态投影 + 最近 1–2 轮原文`；
- 原始 transcript 始终保留用于审计与恢复，Projection 只是派生模型视图。

**验收**

- 能定位每次模型调用的 token 构成；
- 能区分“模型思考慢”和“上下文过长”；
- Projection 上线必须通过恢复一致性与离线质量回放；
- 不增加通用记忆工具或任意笔记 API。

### 12. 将 Agent 优化变成可持续评测闭环

**问题**

单个 trace 可以发现问题，但容易针对某一本书、某一种 TOC 或某个模型输出过拟合。

**建议**

- 建立结构题、概览题、概念题、跨章关联题、无证据题和 Web-required 题的固定集合；
- 每类同时覆盖中英文、短书/长书、清晰 TOC/弱结构、旧书无摘要等场景；
- 指标同时观察正确性、证据覆盖、搜索次数、模型调用次数、token、延迟和恢复一致性；
- 每个优化点先跑离线回放，再进入主链。

**验收**

- 每个 PR 能指出改善的指标与不能退化的指标；
- Trace 可关联到具体路由、检索、交付、Gate、Repair 与终态；
- 不以单次答案“看起来不错”代替协议与状态验收。

## 建议实施顺序

```text
第一波：正确性止血
  10 Probe 入口契约：Prompt、首轮工具与 Turn 0 证据缺口（当前实施焦点）
  1 Probe 结构意图化
  2 会话 Compaction 正确性
  3 研究恢复一致性
  4 Repair 无进展检测
  5 Direct 复用 Probe 答案并零模型持久化

第二波：结构化阅读能力
  6 章节摘要
  7 已知范围直接读取
  8 章节/结构证据类型
  9 Router 原语选择收口

第三波：数据驱动优化
 11 Token 遥测与可选 Projection
 12 持续评测矩阵
```

第一波内部可以按代码归属拆分，但涉及同一持久化契约的修改必须一起验收。第二波建议先做章节摘要，再做读取路径；否则读取大章节原文时会很快重新遇到上下文预算问题。

## 暂不建议做的事

- 单纯提高搜索次数或研究轮数；
- 继续堆叠“请仔细判断证据是否充足”类 Prompt；
- 为每一轮研究常驻增加独立 Judge 模型调用；
- 因个别失败样本整体升级更昂贵模型；
- 增加通用文件系统、任意笔记或自由修改记忆的工具；
- 在没有 token 遥测前重写整个 Research transcript compaction；
- 把章节摘要当作原文真值，或允许它生成逐字引用。

## 常见误区

最容易犯的错误，是把所有 Agent 失败都理解为“模型不够聪明”。当前样本反而说明：模型可以在错误的冻结范围内非常认真地工作，并忠实地产生错误结果。优化重点应是让代码负责确定性事实、让协议限制动作空间、让模型只处理真正需要归纳和判断的部分。

## 相关专题文档

- `docs/agent-v2-structural-scope-issues-20260807.md`：结构范围范畴错误与章节级证据问题；
- `docs/agent-v2-retrieval-trace-issues-20260806.md`：检索、Evidence Assessment、收口与 trace；
- `docs/agent-v2-compaction-design.md`：长上下文连续性方案；
- `docs/reviews/agent-v2-compaction-design-评审.md`：Compaction 方案与现有代码专项评审；
- `docs/agent-v2-compaction-implementation-plan.md`：Compaction 修缮实施拆分；
- `docs/architecture/agent-v2.md`：Agent V2 当前架构地图。
