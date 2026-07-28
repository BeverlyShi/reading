# Agent V2 trace 优化：P0/P1 四项修复方案

依据 2026-07-28 最新两条 chat-trace（11-16 / 11-27 会话）的根因分析。四项互相独立，可按序落地。

## 背景（每项改动的 trace 证据）

- **直读死亡螺旋**（t4/t5/t7/t9，11-27 会话）：BEV-377 短文档直读（`DIRECT_READ_MAX_CHARS=6000`）使 `search_books` 对短书任何 query 都返回同一批全文 chunk 候选 → registry 按 resultId 去重后连续轮次零新增候选 → `loopGuard` 的 `no_progress`（连续 2 轮）强制收口 → 模型全文在手如实提交 `coverage=complete` → `answerGate` 机械规则 `forced_closure_complete` 拒绝 → 白付一轮 repair，最终 partial/fallback。
- **收口指令自相矛盾**：`toolGate.ts` 的 `research_closure_only` 拒绝文案写着"coverage 取 complete 或 partial"，而闸门规则是强制收口必须 partial。模型照提示选 complete 必炸。
- **闸门逐轮挤牙膏**（t9）：`answerGate.runAnswerGate` 里结构性 issue（如 forced_closure_complete）短路了引用校验，第一次 mechanical_fail 只报 coverage 问题；repair 修完 coverage，第二次过闸才暴露 6 条 not_citable 引用，而 repairCount 已耗尽 → 直接 fallback。
- **repair 只会删不会换**（t10）：repair 的 allowlist 只有来源摘要不含内容节选，模型无法判断某条 citable 材料是否支持论断，只能删除带非法引用的论断 → 删成零引用 → `no_citations` fallback。
- **前提陷阱无出口**（t0，11-16 会话）：问题本身断言"作者认为开源模型毫无价值/欧洲没有任何行动"，原文没有这么极端的表述。研究/审查/修复三层都没有"指出前提与原文不符"的通路，review 反复报 fabricated_fact、repair 无解，最终 fallback。

---

## 改动一（P0-1）：直读命中时告知模型"全文在手，请直接提交"

目标：短书场景下模型第 2 轮就自愿 `submit_answer`（自愿提交走正常闸门，complete 合法），根本不触发 no_progress 强制收口。

1. `src/services/agentV2/protocol/researchProcess.ts` — `NormalizedSearchResult` 增加可选字段 `directRead?: boolean`（注释说明：BEV-377 短文档直读命中，整书全部 chunk 已一次性返回）。
2. `src/services/agentV2/research/tools/searchBooks.ts` — `toResult` 透传底层 hit：`...(hit.directRead ? { directRead: true } : {})`（`SemanticSearchHit.directRead` 已存在，见 `semanticSearchService.ts:117`）。
3. `SearchToolResult` 类型（在 protocol 下，与 `candidates`/`budgetRemaining`/`contextText` 同一接口）增加可选字段 `notice?: string`。
4. `src/services/agentV2/research/toolExecutor.ts` — `runExecuteEntry` 组装 `status: 'ok'` 结果时（约 336 行），若 `entry.tool === 'search_books'` 且 `outcome.results` 非空且**全部** `directRead === true`，附加：
   ```
   notice: '本次命中的书为短文档，已一次性返回其全部内容；继续对该书检索不会得到任何新结果。请立即基于已有材料调用 submit_answer 提交答案。'
   ```
   文案抽成本文件顶部常量。混合命中（部分直读部分检索）不加 notice——只有"再搜必然无新结果"时才下这个断言。
5. `src/services/agentV2/research/loopMessages.ts` — `renderSearchToolResult` 在 candidates 列表之后、budgetRemaining 之前渲染一行 `notice: ${result.notice}`（保持确定性渲染，注意头注释的前缀稳定性约束：只影响新产生的 tool_result，不改历史渲染逻辑分支）。

测试（`src/services/agentV2/research/__tests__/` 现有文件就近补）：
- searchBooks：directRead hit 透传到 NormalizedSearchResult；非直读不带该字段。
- toolExecutor：全部直读 → 带 notice；混合/非直读 → 不带。
- loopMessages：带 notice 的 SearchToolResult 渲染出该行，且同输入渲染结果逐字节稳定。

## 改动二（P0-2）：强制收口的指令与闸门对齐（必须 partial）

1. `src/services/agentV2/research/tools/toolGate.ts:192` — `research_closure_only` 文案改为：
   `'研究已结束，本轮只能调用 submit_answer 提交答案。本轮为强制收口：coverage 必须取 partial 并填写 limitations，声称 complete 会被系统拒绝。'`
2. `src/services/agentV2/research/toolDefinitions.ts` — 新增 `FORCED_SUBMIT_ANSWER_TOOL`：复制 `SUBMIT_ANSWER_TOOL`，仅 description 追加一段："（本轮为强制收口：coverage 必须取 'partial'，并在 limitations 里如实说明研究被截断的原因与未覆盖部分；声称 complete 会被系统拒绝。）" `forcedClosureTools()` 改为返回 `[FORCED_SUBMIT_ANSWER_TOOL]`。普通 `SUBMIT_ANSWER_TOOL` 不动。
3. `answerGate` 的 `forced_closure_complete` 规则保留不动（防线仍在，只是不再与提示矛盾）。

测试：`forcedClosureTools()` 返回的工具 description 含"必须取 'partial'"；`researchPhaseTools` 返回的 submit_answer description 不含该段。

## 改动三（P1-3）：闸门一次报全所有机械问题 + repair 能重映射引用

### 3a. 闸门合并报告

`src/services/agentV2/answer/answerGate.ts` `runAnswerGate`：现状是 `structuralIssues` 非空就完全跳过引用校验（短路理由是 `validateAndPromoteCitations` 会真实写入 agent_evidence）。改为：

- `invalid_session_state` 存在 → 维持完全短路（终态会话绝不能写库，理由不变）。
- 其余结构性 issue（missing_limitations / unexpected_limitations / forced_closure_complete）存在 → 仍执行引用校验但以 **dry-run** 模式（只校验不写库），把引用类 issue 合并进同一次 `mechanical_fail.issues`，让 repair 一次看到全部问题。
- 结构性 issue 为空 → 维持现状（正常校验并晋升）。

`src/services/agentV2/research/citationPromotion.ts` — 给 `validateAndPromoteCitations` 加 `options?: { dryRun?: boolean }`（或拆出纯校验函数，读代码后选侵入更小的方式）：dryRun 下跳过一切写入（evidence 落库/晋升），校验逻辑与报错形状完全一致。

### 3b. repair allowlist 带内容节选 + 重映射优先于删除

`src/services/agentV2/answer/repairServiceV2.ts`：

- `RepairAllowlistEntry` 增加 `excerpt: string`（该候选 snippet 的前 200 字；注释说明用途：供模型判断这条材料是否支持某论断，从而把非法引用**改挂**到合法别名，而不是只能删）。
- `REPAIR_SYSTEM_PROMPT_V2` 硬约束 2 修改，动作清单按优先级重排：
  1. 论断引用了非法别名、但 allowlist 中存在依据 excerpt 判断确实支持它的别名 → **改挂**到该别名（优先）；
  2. 删除无材料支持的句子/段落；收窄过于绝对的措辞；补引用；降级 partial（原有内容保留）。
- 新增一条硬约束："修复后的正文必须保留至少一条 [[cite:src_N]] 合法引用——零引用的答案无法发布。若删改后引用归零，保留 allowlist 中最有材料支持的核心论断并为其挂上引用。"

`src/services/agentV2/answerActorsV2.ts`（约 297 行）— 构建 allowlist 时补 `excerpt: candidate.snippet.slice(0, 200)`。

测试：
- answerGate：构造"forced_closure_complete + 引用非法别名"同时存在的提交 → 一次 `mechanical_fail` 的 issues 同时含两类 code；dryRun 路径断言未发生 evidence 写入（mock registry deps 断言写入函数未被调用）。
- repairServiceV2：allowlist 序列化进 payload 含 excerpt；system prompt 含"至少一条"与"改挂"关键词（若现有测试是关键词断言风格则对齐）。

## 改动四（P1-4）：给前提陷阱开出口

三层各加一条规则，全部是 prompt 文案改动：

1. `src/services/agentV2/research/researcherPrompt.ts` — `RESEARCHER_SYSTEM_PROMPT` 增加：
   `'若问题中预设的前提与工具结果不符（例如问题断言作者持有某观点，但原文表述明显更弱或不同），不要顺着前提作答：在答案开头用一两句指出原文的实际表述与问题前提的差异（挂上支持这一判断的引用），再回答问题真正想了解的内容。这类纠偏后的完整回答可以用 coverage="complete"。'`
2. `src/services/agentV2/answer/reviewSystemPromptV2.ts` — 「明确豁免」清单增加：
   `- 草稿指出"问题前提与证据原文不符"并给出纠偏说明——这是正确行为，不是编造；`
   并在 fabricated_fact 定义（第 1 条）后补一句：`注意：若不被证据支持的表述来自问题本身的前提、且草稿只是复述该前提来回答，应报告 fabricated_fact，analysis 中指明"问题前提与材料不符"，fixability 标 "fixable"（修复方向是改为指出前提差异，而非删除整个回答）。`
3. `src/services/agentV2/answer/repairServiceV2.ts` — `REPAIR_SYSTEM_PROMPT_V2` 允许动作增加：`当审查意见指出问题前提与材料不符时，可以在正文开头加入一段前提纠偏说明（说明原文实际表述与问题预设的差异，并挂上 allowlist 中支持该判断的别名）——这不算新增事实性主张。`

测试：prompt 常量的关键词断言（与现有 prompt 测试风格一致；若无此类测试则只保证 tsc/现有测试通过）。

---

## 统一验收标准

1. `npx tsc --noEmit`（或项目现有 typecheck script）零错误。
2. `pnpm vitest run src/services/agentV2` 全绿：新增测试覆盖上述各点，存量测试不回归（特别注意 `__tests__/loopDriver.test.ts` 的消息前缀稳定性用例）。
3. 不改任何与本方案无关的行为；不动 `loopGuard` 的判定参数与 `answerGate` 的 `forced_closure_complete` 规则本体。
4. 不启动预览 app、不跑 tauri dev（验证交由用户在预览环境重跑 eval 问题集）。
