# Evidence Sufficiency Gate Trace 展示技术实施蓝图

> 目标：测评平台的单题 Trace 能直接看到 Evidence Sufficiency Gate 经生产协议校验后的判断结果、引用维度、补搜 query 和实际动作，而不是让使用者从通用 `llm_output` 原始 JSON 中自行推断。

## 1. 功能定义与成功标准

可以把现有 Trace 看成医院里的原始检查单：模型原文已经落盘，但平台没有医生签字后的“诊断结论”。本功能新增的不是第二份模型输出，而是一条由生产代码确认有效的结构化判定记录。

```text
DeepSeek 原始输出
      │  仍保留 context / timing / usage / llm_output
      ▼
parseSufficiencyGateResult（生产协议校验）
      │
      ├─ 校验失败 ───────────────→ 原有 fail-open；不伪装成正式判定
      │
      └─ 校验成功
             ▼
      sufficiency_gate_io
             │
             ├─ sufficient   → submit_answer_only
             └─ insufficient → auto_search / continue_researcher
                                      │
                                      ▼
                              测评平台“研究”环节判定卡
```

成功标准：

1. 新产生的 Gate 模型调用仍保留原始 `llm_output`，并额外落一条经过严格校验的专用事件。
2. 专用事件明确包含 source turn、verdict、decisionReason、dimensions、nextQueries 和实际 action。
3. 测评平台将 Gate 输入/输出相关模型事件与专用判定卡归入“研究”环节，并归到对应 source turn。
4. 页面无需展开“原始 JSON”即可看清每个 checklist 项的 supported/missing、引用 alias 和新 query。
5. 旧 Trace 不含新 kind 时保持现有展示；`/api/trace` 无需改协议。
6. Gate 校验失败时不能显示为正式 sufficient/insufficient；继续沿用原模型失败 trace 与 fail-open 行为。

## 2. 范围与非目标

本期包含：单题 Trace 和“对话”页共用详情组件中的结构化展示。

本期不包含：

- 不新增测评聚合指标或质量分数；
- 不修改 `agentV2TraceEvaluator.ts` 的离线终局评分；
- 不新增数据库表或迁移；
- 不修改 `server.mjs`，因为它会透明转发新的 NDJSON 字段；
- 不在前端解析 `llm_outputContent` 来猜测 JSON。

## 3. 数据契约

新增 trace kind：`sufficiency_gate_io`，固定 `phase='research'`。

```ts
export interface SufficiencyGateTraceInfo {
  operationId: string;
  sourceTurn: number;
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: Array<{
    id: string;
    status: 'supported' | 'missing';
    supportingAliases: string[];
    analysis: string;
  }>;
  nextQueries: Array<{
    gapId: string;
    query: string;
    queryLanguage: 'zh' | 'en';
    rationale: string;
  }>;
  action: 'submit_answer_only' | 'auto_search' | 'continue_researcher';
}
```

`TraceRecord` 增加：

```ts
kind: /* existing */ | 'sufficiency_gate_io';
sufficiencyGateSourceTurn?: number;
sufficiencyGateInfo?: SufficiencyGateTraceInfo;
```

设计约束：

- 只记录 `parseSufficiencyGateResult` 已通过的结果；模型原始文本继续由 `llm_output` 保留。
- `action` 由 `loopDriver` 在 query 映射结果已知后确定：充分为 `submit_answer_only`；不足且映射成功为 `auto_search`；不足但无法安全映射为 `continue_researcher`。
- 不重复保存候选正文；实际模型输入已在同次 `context` 事件中，专用事件只保存小型判定结果。
- 专用事件在幂等 operation 的 fresh `execute` 路径落一次；恢复读取缓存结果不重复制造“模型又调用了一次”的假象。

## 4. 分层与文件变动

### 生产 Trace 契约层

修改 `src/services/aiChatTraceSink.ts`：

- 扩展 `TraceRecord.kind` 和专用字段；
- 新增 `sinkSufficiencyGateIO(researchSessionId, info)`；
- 复用 `appendLine` 的 correlation、observer 和 NDJSON 写入，不创建第二条落盘链路。

修改 `src/services/agentV2/traceAdapter.ts`：

- 定义 `SufficiencyGateTraceInfo`；
- 新增 `traceV2SufficiencyGate`，负责人读 console 摘要与 sink 适配；
- adapter 不做 verdict 推导，不解析模型文本。

### 研究编排层

修改 `src/services/agentV2/research/loopDriver.ts`：

- 在 Gate fresh operation 内完成严格解析后，复用 `searchCallsFromNextQueries` 计算实际 action；
- 调用 `traceV2SufficiencyGate`；
- 不改变现有 Gate 判定、fail-open、幂等 operation 和检索执行语义。

修改 `src/services/agentV2/research/sufficiencyGate.ts` 或 `src/services/aiChatTrace.ts`：

- 让标签“证据充分性判定”明确归到 research phase；优先在 `phaseForLabel` 增加精确规则，保留现有显示名称。

### 测评平台视图层

修改 `tools/eval-platform/index.html`：

- `LABEL_SECTION` 将“证据充分性判定”归为研究；
- `RESEARCH_KINDS` 加入 `sufficiency_gate_io`；
- `attachResearchRounds` 使用 `sufficiencyGateSourceTurn` 精确归轮；
- `traceSummary` 展示 `verdict → action`；
- `eventDetailHtml` 输出结构化卡片：整体理由、维度状态与 aliases、nextQueries、实际 action；
- 所有动态文本继续经过 `esc`，不引入 HTML 注入面。

### 测试与文档

修改 `src/services/agentV2/__tests__/aiChatTraceSinkV2.test.ts`：验证专用 sink 字段和 correlation。

修改 `src/services/agentV2/__tests__/traceAdapterV2.test.ts`：验证 adapter 的结构化透传与 console 摘要。

修改 `src/services/agentV2/__tests__/loopDriver.test.ts`：验证 sufficient、auto_search、无法映射三种 action；缓存恢复不重复代表模型调用的专用 trace。

修改 `docs/architecture/agent-v2.md`：补充 Gate 专用 trace 契约与平台显示落点。

## 5. 通信链路

1. Gate 完成 DeepSeek 调用，通用 trace 继续记录 context/timing/usage/llm_output。
2. `parseSufficiencyGateResult` 验证 checklist、alias、verdict、query 和语言。
3. `loopDriver` 计算真实后续动作。
4. `traceV2SufficiencyGate` 将已验证结果交给 `sinkSufficiencyGateIO`。
5. `appendLine` 自动补齐 runId/questionId/taskId/conversationId 后写入现有 NDJSON。
6. `server.mjs` 的 `/api/trace` 原样返回事件。
7. `index.html` 将事件放入研究环节对应 source turn，并渲染判定卡。

## 6. 资源与兼容策略

- 无 3D、图片、字体或其他静态资产，不存在加载与 dispose 问题。
- 单条事件只增加小型 JSON；候选正文不复制，避免 trace 膨胀。
- 新字段全部可选，旧 NDJSON 和旧测评结果保持可读。
- trace 仍是旁路、fire-and-forget，不允许阻塞研究主循环。
- 若 trace sink 关闭，Gate 行为完全不变。

## 7. 原子任务与验证

1. 扩展 TraceRecord 与 sink。验证：observer 捕获的 kind/phase/session/sourceTurn/result/action 正确。
2. 增加 Agent V2 typed adapter。验证：console 摘要可读，sink 收到完整结构。
3. 在 loopDriver fresh Gate operation 接线。验证：三种 action 正确，恢复不虚构第二次模型判断。
4. 修正模型标签的 research phase。验证：context/timing/usage/llm_output 的 phase/分组正确。
5. 增加平台卡片。验证：旧事件无回归，新事件无需展开 raw JSON 即可读。
6. 更新架构文档。验证：文档描述与实际字段、触发时点一致。
7. 收尾：运行定向 vitest、Agent V2 全量测试、`pnpm tsc --noEmit`、`git diff --check`；启动 eval platform 做一次浏览器视觉验证。

## 8. 工程优雅度审计

- **DRY**：复用 `appendLine`、trace correlation、现有 `/api/trace` 和统一详情渲染，不新建 API/存储。
- **单一职责**：Gate 负责判断；loopDriver 决定动作；trace adapter 只适配；平台只渲染。
- **防腐层**：UI 读取已校验契约，不依赖 DeepSeek 原始字符串格式。
- **命名**：使用 `sufficiency_gate_io`、`SufficiencyGateTraceInfo`、`submit_answer_only` 等业务语义名。
- **最小改动**：不碰 evaluator 聚合、不引入新 schema、不扩展本期需求。
- **Gotcha**：`llm_output` 是“模型说了什么”，专用事件是“生产系统认可了什么”；两者不能合并，否则协议失败的 JSON 会被误显示为正式裁决。

## 9. 开发规范说明

技能指定的 `/Users/shiboyang/Desktop/AI_studio/.claude/rules/开发规范.md` 当前不存在。本方案改以仓库根目录 `AGENTS.md`、`docs/architecture/agent-v2.md` 和现有 Trace 代码约定为执行依据。
