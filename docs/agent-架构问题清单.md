# Agent 架构问题清单

本文档来源于 2026-08-03 基于 `src/` 实际代码的一次架构通读。总体结论：正确性防线扎实——幂等、断点恢复、引文验真、兜底链条完整；问题集中在**延迟体验**、**质量退化无监控**、**单点依赖**三块。

文档用途：逐条讨论修复方案，讨论出结论后更新对应问题的「讨论结论」小节与总览表的「讨论状态」列。

## 问题总览

| 编号 | 标题 | 严重度 | 类别 | 讨论状态 |
|------|------|--------|------|----------|
| P0-1 | 全程无流式 + 串行 LLM 调用堆叠，最坏路径用户干等 3-5 分钟 | P0 | 体验/延迟 | 已合入 main（PR #550，2026-08-03） |
| P0-2 | 全线降档 flash 但没有自动化质量哨兵 | P0 | 质量风险 | 第一层已合入 main（PR #551，2026-08-03）；07-31 全量降档已撤销（commit 6077f91，随 PR #550 合入） |
| P1-3 | DeepSeek 单供应商无 failover | P1 | 健壮性 | 已定向（兜底供应商），本期不实施 |
| P1-4 | 滚动摘要静默降级无出口 | P1 | 健壮性/可观测 | 已合入 main（PR #552，2026-08-03） |
| P1-5 | 恢复结果只落库不上屏 | P1 | 体验 | 已合入 main（PR #552，与 P1-4 同支） |
| P1-6 | probe 单点承压，错路由无防线 | P1 | 质量风险 | 待讨论 |
| P2-7 | token 预算全靠字符估算 | P2 | 正确性边缘 | 待讨论 |
| P2-8 | 文档与代码不一致（5 条） | P2 | 维护性 | 已合入 main（PR #553，2026-08-03） |
| P2-9 | V1 遗留文件仅服务遗留恢复 | P2 | 维护性 | 已合入 main（PR #553，与 P2-8 同支；'complete' 已随 DB 迁移 v61 归一） |

---

## P0-1 全程无流式 + 串行 LLM 调用堆叠，最坏路径用户干等 3-5 分钟

**类别**：体验/延迟

### 现象

- `answer_stream` 协议与消费端都在，但全代码库没有发射点，答案一次性上屏。
- 研究环墙钟预算 180s，且 `addElapsedMs` 把模型调用延迟也计入预算——API 慢时预算被延迟烧掉，强制收口的实际原因是「网络慢」而非「查够了」。
- 收口后闸门 compose 无条件执行：即使低风险草稿也要过净室重写；`needs_review` 再追加 review / repair / 复验，每一步都是一次 flash 串行调用。
- 全过程 UI 只有「查阅书籍内容中」一个指示。
- 最坏路径：probe + 8 轮研究 + compose + review + repair + 复验 ≈ 12+ 次串行 LLM 调用。

### 证据

- `src/services/agentV2/protocol/runtime.ts:75`、`src/services/agentV2/appEntry.ts:356-357` — answer_stream 协议与消费端在，无发射点
- `src/services/agentV2/research/loopDriver.ts:361` — `addElapsedMs` 把模型调用延迟计入墙钟预算
- `src/services/agentV2/composeServiceV2.ts:160` — compose 无条件执行净室重写

### 影响

最坏路径用户干等 3-5 分钟且无任何中间反馈，是当前体验的最大短板。

### 修复方向（草案）

优先不是接 answer_stream（finalize 是机械渲染，流式收益有限），而是把研究环中间进展实时推给 UI——已有 `research_progress` 事件和逐轮 transcript（`traceAdapter.ts`），把「正在查什么、查到几条」上屏，改动小、体验杠杆大。另可考虑两个取舍：墙钟预算扣除模型调用延迟；低风险路径跳过净室 compose。

### 讨论结论

2026-08-03 讨论定案，拆为四个子决策：

1. **研究进展实时上屏——做**。`appEntry.ts:350-354` 已在消费 runtime 事件但压缩成布尔信号；改为把 `onToolCall` 回调升级为带结构的进展事件（查询词、命中数，数据在工具执行处现成），ChatPanel 在占位消息里渲染轻量时间线。不碰研究环/状态机/持久化，纯接线 + UI。
2. **墙钟预算计入模型延迟——维持现状**（修正清单原判断）。180s 墙钟的设计意图是限制用户等待时间，计入模型延迟是正确的；扣除延迟反而让慢 API 时用户等更久。「慢 API 导致 partial」的感知问题由子决策 1 缓解。
3. **低风险路径跳过净室 compose——挂起，待 P0-2**。省一次串行调用（约 10-20s），但 compose 兼任「草稿→最终文体」重写，跳过后可读性是否下降无数据支撑；等 P0-2 的评测哨兵建起后再做取舍。
4. **并行化——轮内已做，跨轮不可行，多臂并行记为远期选项**。轮内多工具调用已 `Promise.allSettled` 并行（`toolExecutor.ts:15`）；跨轮与闸门链（compose→review→repair）是数据依赖，第 N+1 轮输入依赖第 N 轮输出，无法并发。真正的跨调用并行只有「多臂并行研究」（拆子问题开多个 researcher loop 再合并），属架构级改动且近似已退役的 Planner/Supervisor 路线回魂，仅对多部分问题有收益——待单循环质量指标（P0-2）稳定后再评估。

**第 0 步实测数据（2026-08-03，trace 全量分析，脚本可重跑）**：flash 段 research 路由 n=6（样本偏少，结论以 p50 为主；pro 段 n=205 对照）。

- 端到端 p50 48.6s / p90 67.3s；阶段占比：研究环 42%、闸门 27%、probe 4%、非 LLM 本地开销约 6-8s/run。
- **compose 是最大单笔延迟**：p50 10.8s、输出 ~1100 token，占端到端 ~22%——「低风险跳过 compose」的收益有了实数。
- **flash 收不了口**：6 个 research run 里 5 个强制收口、4 个系统代提交（pro 段 274 个里系统代提交仅 5 个）；轮数 p50 5 轮 vs pro 段 3 轮（pro 47% 的 run 1-2 轮收口）。flash 单轮调用反而更快（3.1s vs 4.0s），总时长没降是轮数变多所致。
- **reviewer 疑似形同虚设**：flash 段 review 输出 token p50 = 7（pro 段 151），1.7s 即返回——审查大概率在盖章放行，与 P0-2 的担忧互为印证。
- 结论修订：延迟问题与质量问题在数据上收敛为同一根因——**降档伤到了 researcher 收口与 reviewer 审查两个关键环节**。下一步最高杠杆动作是把 researcher（或 + reviewer）单独升回 pro 跑评测对比（models.ts 一行改动），同时推进 P0-2 哨兵指标；「跳过 compose」维持挂起但收益已量化（~10s）。

**实施方案（2026-08-03 定稿，分支 `p0-1-agent-latency`）**：

- **改动 A：researcher + answerReviewer 提档回 pro**。`models.ts` 两行改 PRO（常量已在，evalJudge 在用），头注释与任务行注释补记 2026-08-03 实测依据（4/6 系统代提交、review 输出 p50 7 token）；其余任务维持 flash 结论不变。answerComposer 不动（flash 下 compose 工作正常、0 fallback）。
- **改动 B：研究进展实时上屏**。协议事件全部现成（`research_loop_started/turn_started/tool_started/tool_finished/forced_closure/answer_pending`，loopLand/loopDriver 已发射，uiSink 现在忽略）。改动：① `research_tool_finished` 协议加可选 `hits`（新增候选数），发射处带 `result.candidates.length`；② `SendMessageCallbacks` 加可选 `onProgress`，appEntry 把事件翻译成中文进展行（抽纯函数便于单测）；③ useChatStream 维护 transient `progressLines`（不落库），ChatPanel 在 AuroraPill 下渲染最近几行时间线，完成即消失。
- 验收：worktree 内 tsc + test 全绿；不碰研究环逻辑/状态机/持久化 schema；UI 效果由用户 `pnpm sw` 切分支人肉验收。

---

## P0-2 全线降档 flash 但没有自动化质量哨兵

**类别**：质量风险

### 现象

2026-07-31 全部 20 个任务统一降到 deepseek-v4-flash，回滚锚点只是注释。reviewer material 检出率基线 66% 是 pro 时代测的，降档后是否滑坡到需回滚的 ~30% 水平，目前没有任何自动评测在盯。闸门里最依赖模型判断力的 reviewer 语义审查、composer 净室重写，恰是 flash 最可能露怯的地方，且失败模式是静默的——review 放过不该放的答案，用户看到的仍是格式正常、引文验真通过的回答。

### 证据

- `src/services/llm/models.ts:12-18` — 全任务降档 flash，回滚锚点仅为注释

### 影响

质量滑坡不会以报错形式暴露，等发现时可能已积累大量劣质回答；降档决策的前提（质量可接受）无人验证。

### 修复方向（草案）

已有评测平台和 trace 关联键（BEV-368），缺的是把 reviewer 检出率、fallback 触发率、系统代提交触发率做成定期跑的仪表盘——异常即降档翻车信号，触发对应单任务升回 pro。

### 讨论结论

2026-08-03 定案并已实施第一层（分支 `p0-2-metrics-dashboard`）：

- **第一层（运行时比率仪表盘）——已实施**。`scripts/agentMetricsDashboard.mjs`（`pnpm agent:dashboard`，支持 `--dir/--since/--md`），六板块：总览 / 模型使用 / 路由分布 / 收口健康（轮数分布、强制收口率、系统代提交率）/ 闸门健康（fallback/salvage 率、repair 率、blocked 明细）/ 端到端时延。
- **已集成进评测平台（commit 4dc97c0）**：聚合逻辑抽 `scripts/agent-metrics-core.mjs`（CLI 与平台共用），server 加 `GET /api/agent-metrics?since=`，平台顶栏新增「哨兵」视图——降档后/全部/自定义筛选 + 五张阈值告警卡（系统代提交率>10%、强制收口率>30%、fallback+salvage>20% 超标红，review 输出 token<30 偏低红，阈值在 `SENTINEL_THRESHOLDS` 常量）+ 六张明细表。浏览器实测渲染正常，告警卡按实时数据正确标红。
- **模型显示**：usage trace 记录新增可选 `model` 字段（llmClient 解析出的实际模型名随 ChatResult 透传落盘），仪表盘按 label×model 分行——提档前后对比的核心视图。存量 trace 无此字段，显示「未记录」。
- **第二层（reviewer 检出率标注集评测）——按用户决定暂缓**，后续需要时再造带缺陷答案集。
- 附注：P0-1 的 researcher/reviewer 提档效果验证方式 = 提档版跑一批后 `pnpm agent:dashboard --since <提档日>`，对比系统代提交率（当前 flash 段 67%）与 review 输出 token（当前 p50=7）。

---

## P1-3 DeepSeek 单供应商无 failover

**类别**：健壮性

### 现象

`llmClient` → `providers/deepseek.ts` 是唯一路径，`aiFetch` 的 429/5xx 退避只能扛抖动；DeepSeek 整体故障或限流时，整个 agent（含探测环）全线不可用，没有任何降级路径。

### 证据

- `src/services/agentV2/llm/llmClient.ts` → `src/services/agentV2/llm/providers/deepseek.ts` — 唯一 provider 路径
- `aiFetch` 的 429/5xx 退避逻辑 — 只覆盖瞬时抖动

### 影响

供应商级故障 = 产品核心功能全灭，且用户端无解释、无替代。

### 修复方向（草案）

至少留一个手动开关级别的备用 provider（映射表已经是任务→模型结构，加 provider 维度不难）。对单人产品而言，全自动 failover 可能是过度设计。

### 讨论结论

2026-08-03 讨论：方向确认为「兜底供应商」而非同供应商换模型（DeepSeek 整体故障时 flash/pro 一起死）。形态：手动开关级别的备用供应商（OpenAI-compatible adapter + 独立 Key），只保 agent 主链路降级可用，不做自动 failover、不承诺同等质量。**本期暂不实施。**

---

## P1-4 滚动摘要静默降级无出口

**类别**：健壮性/可观测

### 现象

摘要生成失败标 `failed` 后降级为只用近期原文、绝不阻塞提问——方向正确。但若持续失败（例如 SummaryPatch schema 与模型输出漂移），长对话的上下文质量会悄悄变差且无任何信号浮出。trace 里有记录，但无人看等于没有——与 CLAUDE.md 记载的「CI 红 12 次没人发现」是同类问题。

### 证据

- `src/services/agentV2/appEntry.ts:207-215`、`src/services/agentV2/summary/maintenance.ts` — 失败标 failed 后静默降级

### 影响

持续性失败会长期隐形，长对话质量退化找不到原因。

### 修复方向（草案）

连续 N 次摘要失败时浮出信号：dev 环境从 `console.warn` 升级为 UI 提示，或接入评测平台指标。

### 讨论结论

2026-08-03 已定：不动 DB，内存计数连续 3 次 `failed`（`skipped` 透明、成功清零）即在 ChatPanel header 浮出「记忆降级」pill（dev/prod 一致），悬停展示最后失败原因，成功自动消失；失败详情仍以 console/trace 为准，不接评测平台指标。实现见 `docs/P1-4-摘要降级信号-实施方案.md`，分支 `p1-4-summary-degrade-signal`，已实现待验收。

---

## P1-5 恢复结果只落库不上屏

**类别**：体验

### 现象

App 启动时 `resumeUnfinishedAgentTasks` 续跑的任务完成后，用户无任何感知——答案躺在库里，等下次打开对应会话才可见。「提问后关 app」这个场景存在体验断层。

### 证据

- `src/App.tsx:73`、`src/services/agentV2/appResume.ts` — 恢复完成后无任何 UI 通知

### 影响

断点恢复机制本身做对了，但用户感知不到成果，等于白做了一半。

### 修复方向（草案）

恢复完成后发一个应用内通知，或在对应会话上标未读。

### 讨论结论

2026-08-03 已定：按用户当时看着哪里分流——同会话面板开着 → 答案原地上屏（带会话期「续跑完成」标记，不强制滚动打断阅读，不弹通知）；面板没开（含开着别的会话）→ 应用内 toast（sonner，已有基建），点击跳转对应画布工作台。仅 completed/partial 的真实答案弹通知；blocked/failed/cancelled 的说明文案只对开着的面板原地上屏。不做假流式回放、不做未读体系。实现见 `docs/P1-5-恢复结果上屏-实施方案.md`，分支 `p1-4-summary-degrade-signal`（与 P1-4 同支验收）。

---

## P1-6 probe 单点承压，错路由无防线

**类别**：质量风险

### 现象

指代消解、scope 解析、路由、首批检索规划全压在一次 1600 maxTokens 的 flash 调用里。一旦错路由（该走 research 的判成 direct），后面所有防线都救不回来——闸门只管答案质量，不管路由对错。

### 证据

- `src/services/agentV2/probeService.ts:37-47` — 单次 flash 调用承担四项职责

### 影响

路由错误是上游错误，下游质量闸门天然覆盖不到，错一次就是一次完整的劣质回答。

### 修复方向（草案）

评测平台单独盯 probe 路由准确率；必要时该任务单独升 pro（映射表改一行）。

### 讨论结论

_待讨论_

---

## P2-7 token 预算全靠字符估算

**类别**：正确性边缘

### 现象

CJK 按 1 token/字、其余按 4 字符/token 估算。中英混排、代码片段场景误差不小，2000/2400 等预算数字的实际含义是漂的。

### 证据

- `src/services/agentV2/llm/tokens.ts:41-50` — 字符估算规则

### 影响

预算触发时机不准，可能导致摘要触发过频或过迟等难排查的怪现象。

### 修复方向（草案）

低优先级。若发现摘要触发过频/过迟等怪现象，先怀疑此处。可选接一个轻量 tokenizer 校准估算系数。

### 讨论结论

_待讨论_

---

## P2-8 文档与代码不一致（5 条）

**类别**：维护性

### 现象

1. `docs/architecture/agent-v2.md` 的 Planner/Supervisor 研究环一节已过时——BEV-375 起唯一路径是 researcherLoop（`src/services/agentV2/appEntry.ts:406-410`）。
2. `agent-v2.md` 的模型档位描述过时（现已全线 flash）。
3. `docs/architecture/services-ai.md` 的 V1 相位链描述已随 BEV-379 退役。
4. 逻辑图提炼路径 2026-07-29 已退役，文档未清理。
5. answer_stream 未接线——此条文档与代码一致记载，仅作提醒。

### 证据

- `docs/architecture/agent-v2.md`、`docs/architecture/services-ai.md` — 对照 `src/services/agentV2/appEntry.ts:406-410` 等现状

### 影响

单人项目文档腐化没人纠偏，且当前工作流里 AI 辅助开发经常先读这些文档——过时文档会污染后续判断。

### 修复方向（草案）

一次性文档更新提交。

### 讨论结论

2026-08-03 已定：以代码为准一次性纠偏前 4 条（researcherLoop 唯一路径、全线 flash、V1 相位链退役、逻辑图路径清理），第 5 条 answer_stream 文档与代码一致仅确认不改。实现见 `docs/P2-8-9-文档纠偏与V1清理-实施方案.md`，分支 `p2-8-9-doc-v1-cleanup`（与 P2-9 同支验收）。

---

## P2-9 V1 遗留文件仅服务遗留恢复

**类别**：维护性

### 现象

`src/services/agentV2/research/researchService.ts` 等 V1 研究环文件仍在，仅为遗留任务恢复服务；遗留恢复窗口过后就是全局搜索噪音。

### 证据

- `src/services/agentV2/research/researchService.ts` 等 V1 研究环文件

### 影响

增加全局搜索与阅读代码时的噪音，误导对现行架构的理解。

### 修复方向（草案）

确认存量未终态 V1 任务清零后删除。

### 讨论结论

2026-08-03 已定并修正事实：`researchService.ts` 等 V1 文件在 BEV-375/379 时已删，真正残余是「遗留任务恢复读旧数据」的兼容分支（workflowActors/answerActors/recovery/registry 的 `'complete'` 等）。可删除性论证：恢复窗口 72h（`RESUME_MAX_AGE_MS`），V1 退役至今远超窗口，V1 时代未终态任务只会被 expireTask 过期取消、不进恢复执行，故兼容分支不可达。执行口径：逐个论证后删，论证不出的保留；`'complete'` 走 DB 迁移 v61 归一为 `'completed'` 后删兼容。实现见 `docs/P2-8-9-文档纠偏与V1清理-实施方案.md`，已随 PR #553 合入 main（2026-08-03）。

**实施中发现的遗留后续**（超出本次授权范围，未动，留待后续评估）：

- `services-ai.md` 106-158/226-390 行仍有大段引用已删 V1 phase 文件（`researchPhase.ts`/`gatePhase.ts` 等）的描述，属大段重构，建议单独清理；
- `answerActors.ts` 的 `summarizeEvidence` + `workflowMachine.ts` 的 `summarizing_evidence` 状态：recovery.ts 的 v1 fallback 删除后已论证 100% 无生产触达路径，但彻底清理需动 workflowMachine.ts，本次按「宁可少删」保留（recovery.ts/registry.ts 注释里有记录）；
- `research/limits.ts` 的 v1 专属常量（`MAX_SUPERVISOR_ROUNDS` 等）与 `testing/fixtures.ts` 的 `completedResearch`/`researchOutput` 已无引用，属死代码。
