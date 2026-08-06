# Review: agent-latency-opt

main...HEAD（工作区未提交改动，分支上无新提交）· 11 files + 1 untracked, +657/-162 · 2026-08-04 · sonnet/high

范围：agent v2 问答链路延迟优化的四项改动——
A. answerActorsV2.ts 净室 compose 通道收紧（研究环草稿降级为要点大纲，compose 成为唯一成文环节，gate dry-run 预判被删）；
B. researcherPrompt.ts / toolDefinitions.ts 并发检索文案；
C. coverageBooks.ts 逐章骨架交付物（三层判定 + loadChapterFirstParagraphs SQL + skeletonInformative 启发式）；
D. reviewServiceV2.ts 解析失败改轻量 fix 调用（answerReviewFix，flash）。

## 审查计划

用户已给出四个明确方向，逐一对应派发：

- **compose/gate 安全通道**（correctness，answerActorsV2.ts + composeServiceV2.ts）：怀疑点——compose 调用失败的降级分支在"草稿=要点大纲"的新前提下是否还安全；`composeEligible` 判定是否有遗漏分支。
- **coverageBooks 骨架**（correctness + efficiency，coverageBooks.ts + toolExecutor.ts）：怀疑点——`loadChapterFirstParagraphs` 的 SQL 正确性、`skeletonInformative` 启发式边界、>30 章截断、与 `enforceCallBudget` 预算裁剪的交互。
- **reviewServiceV2 fix 路径**（correctness，reviewServiceV2.ts）：怀疑点——fix 输出是否真的过二次校验、fix 调用自身失败/截断的处理是否完整。
- **幂等/恢复**：本轮由编排者直接读码验证（`operation.ts` / `operationStore.ts` / `citationPromotion.ts` insertEvidenceV2 的 upsert 语义），未见异常，详见"未发现问题的角度"。

B（纯文案）、测试专项角度未单独派发——B 经编排者直接核对与实际并发上限常量（`MAX_BATCH_CONCURRENCY=3`）一致，风险低；测试覆盖缺口已随各角度一并核实，直接并入对应发现。

## 发现

### 1. compose 失败时把「要点大纲」原样当作成文发布，无任何降级标记 `CONFIRMED`
**位置**：`src/services/agentV2/answerActorsV2.ts:340-364`（catch 块本身是存量代码，字节级未被本次 diff 改动；但其触发后果因研究环 `submit_answer` 草稿收窄为要点大纲——见 `toolDefinitions.ts` `SUBMIT_ANSWER_DESCRIPTION`——而发生质变）

**问题**：`composeFn(...)` 抛错（`composeServiceV2.ts` 内部已重试一次 `finishReason==='length'` 后仍失败，或网络/模型错误连续两次）时，catch 分支直接把 `notes.answerDraft`（研究环提交的、明确"不是面向用户的成文回答""不要把要点连缀成完整段落"的要点大纲原文）包装成 `AnswerRepairOutput` 返回，并被当作真实 `answer_compose` 幂等 operation 结果落库（367 行 `submission = submissionFrom(outcome, composed)`），随后唯一一次 `runAnswerGate`（372-374 行）直接对这份大纲文本判定，很可能因为 compose 前已做过 `sanitizeNotesCitations` 净化引用而直接判 `low_risk` 一步到位终审。

**后果**：用户看到的最终答案是分条罗列、无导语无过渡段的要点大纲，而不是设计意图中"唯一负责成文"的净室产物——与本次改动的核心设计前提直接冲突。且这个被污染的 `answer_compose` operation 记录会被后续所有 repair 轮次（`repairAnswer` line 472-474 附近经 `loadComposedIfAny` 读回）、finalize、以及崩溃重放全部复用，不是一次性偶发：一旦触发，任务余生都在这份"伪成文"上打转，重放也不会重新尝试 compose。且没有对等于 `SemanticReviewResult.degraded` 的标记体现在 `limitations` 或 trace 里，运维只能靠 `console.warn` 人工排查。

**必修**：是。这是与本次改动核心安全前提（"研究环大纲不可直接发布"）直接矛盾的路径，且触发条件（LLM 超时/网络错误/连续两次非法 JSON）在生产环境现实可达，目前也没有任何测试覆盖这条 catch 分支（对照 `answerPipelineV2.test.ts` 里 compose 相关用例，均未 mock `composeFn` 抛错的场景）。建议至少：catch 分支不应把大纲原文当作合法"成文"提交，应视同 compose 不可用，走类似 `reviewServiceV2` 的 `degraded` 语义或直接进入 fallback 摘要路径。

### 2. reviewServiceV2 的轻量 fix 调用复用了本文件自证不足的 maxTokens，很可能高频再次失败 `CONFIRMED`
**位置**：`src/services/agentV2/answer/reviewServiceV2.ts:63-73`（`defaultFixCompletionV2`，`maxTokens: 2000`）

**问题**：同文件 `defaultCompletionV2`（49-58 行）的注释明确写道："2000 曾在正常审查场景下就被输出顶爆导致截断，提到 4000 与研究环 submit_answer 对齐"——即针对**同一份 checks 数组**这种内容形状，2000 tokens 在正常场景下已被证明不够。而 `fix()` 的任务恰恰是要求模型完整重新吐出这份 checks 数组（只修 JSON 语法、内容不变，`buildFixMessages` 要求输出 `{"checks":[...]}` 全量），却把预算设成了同一份代码里刚刚证明不够用的 2000。`fix()` 的返回值也从未检查 `finishReason==='length'`（对照 `callOnce()` 143 行显式处理截断），截断只会体现为 `parse()` 抛错，落入 178-182 行的 `catch (fixError)` 直接 `degraded: true`。

**后果**：`degraded:true` 会路由到既有 fallback 证据摘要编排、跳过真正的语义审查（文件头注释原文）。对于 checks 较多、原本就是本次优化想覆盖的"高频出现"场景，fix 调用大概率又被同一 token 预算顶爆，导致语义审查被系统性跳过而不是"轻量修正后正常通过"——直接削弱了这次优化本应带来的收益，且现有测试（`reviewServiceV2.test.ts` 88-118 行新增用例）全部只用几字节的 trivial JSON 字符串 mock `fix`，没有一条用接近真实体量（多条 checks + analysis 文本）的内容验证 fix 在 2000 tokens 下是否够用。

**必修**：建议修——不要求立刻改代码，但至少应把 `maxTokens` 提到与已知会话内容体量匹配的水平（比如复用或参考 4000 这个已验证够用的值），并补一条用真实体量 checks 数组验证 fix 输出不被截断的测试。当前状态下这个优化很可能在它最想覆盖的场景里退化成"总是 degraded"。

### 3. 骨架 contextText 从头部截断，尾部的 skeletonGuidance 收敛指引在常见书籍规模下就会被裁掉 `CONFIRMED`
**位置**：`src/services/agentV2/research/toolExecutor.ts:665-681`（`enforceCallBudget`，预算裁剪逻辑本身未被本次 diff 改动）× `src/services/agentV2/research/tools/coverageBooks.ts:230-233`（`contextText: \`${tocText(structure)}\n\n${skeletonGuidance()}\``，骨架分支新增代码）

**问题**：`enforceCallBudget` 对超预算的 `contextText` 用 `sliceByCodePoints(contextText, room)` 截断，`sliceByCodePoints`（`tokens.ts:133-143`）取的是**前** N 个码点（`text.slice(0, index)`），而骨架分支把 `skeletonGuidance()`（"必须结合 search_books 补做定向检索，不得仅凭章节标题与首段作答""结尾允许少量综合句，但须明确标注为综合概括"）拼在 `tocText` **之后**。`TRANSCRIPT_CALL_MAX_CHARS=4000`；30 条骨架候选的 snippet 合计即可达 ~3000+ 字符（每条 header+摘要上限 110 字符），使 `room = max(800, 4000-snippetTotal)` 经常被压到 800 字符的地板值——而仅 30 行目录（`tocText`）本身就常常超过 800 字符，遑论其后的 `skeletonGuidance`。

**后果**：只要触发骨架分支的书籍章节数接近或达到 `SKELETON_MAX_CHAPTERS=30`（这正是骨架功能设计要覆盖的主力场景，不是极端边界），`skeletonGuidance` 的收敛指引就会被整体裁没，模型看到的只是半截目录，"不得仅凭骨架作答""综合句须标注"这类护栏文案对模型不可见。虽然证据本身（citable 引文）仍然真实，不会导致编造，但骨架功能设计上要求的"有限综合、缺口需补检索"的行为约束在常见场景下形同虚设。

**必修**：建议修——至少应让 `enforceCallBudget` 优先保留 contextText 尾部的指引文案（或把 skeletonGuidance 放在预算裁剪之外单独处理），而不是无差别从头部截断固定长度。

### 4. 骨架候选 snippet 被预算裁剪清空后，citable 标记未同步失效 `PLAUSIBLE`
**位置**：`src/services/agentV2/research/toolExecutor.ts:678-681`

**问题**：`enforceCallBudget` 超预算时从候选数组末尾开始把 `candidate.snippet` 清空为 `''`，但不改动同一候选的 `citable` 字段。骨架分支产出的候选 `citable = Boolean(firstParagraph?.cfiStart)`（`coverageBooks.ts` 187 行附近），与 `snippet` 是否被清空无关。

**后果**：模型在工具结果里可能看到若干"citable=true 但 snippet 为空"的候选。若模型据此引用，`quoteVerification` 会用登记簿里未截断的 `sourceFacts.text` 核对，大概率因为模型看不到摘要而编不出匹配引文，判定 `quote_unverified`，多打一轮可避免的 repair 往返；若模型索性不引用，则该候选纯粹占用了本轮宝贵的字符预算却不产生任何价值。

**是否必修**：非必修，但建议顺手修——被清空 snippet 的候选应同步降级为不可引用（或在 snippet 清空时一并处理该候选），避免"可引用但无信息"的死条目。

### 5. loadChapterFirstParagraphs 无条件查询全书章节，只用前 30 章，与延迟优化目标相悖 `CONFIRMED`
**位置**：`src/services/agentV2/research/tools/coverageBooks.ts:230`（调用点，`loadFirstParagraphs(parsed.id)`）与 `:452-475`（默认 SQL 实现，`WHERE c.book_id = $1`，无按章节数量的 LIMIT）；`buildSkeletonResults`（约 290 行）随后只消费 `contentChs.slice(0, SKELETON_MAX_CHAPTERS)`

**问题**：SQL 会为全书**所有**章节（含被 `NON_CONTENT_PATTERN` 过滤掉的封面/目录/版权等非正文章节）都做 `LEFT JOIN` + 相关子查询取首段全文并通过 IPC 传回 JS 层，但骨架结果只用前 30 章。

**后果**：章节数越多的书（本功能主要针对的长书场景）浪费越大——一本几百章的长篇小说，SQL 与序列化开销中 90%+ 属于白做，这与本次改动"延迟优化"的目标方向相反。

**是否必修**：非必修（不是正确性问题，是效率问题，且骨架分支本身相对稀有），但建议后续在 SQL 或调用处按 `contentChs.slice(0, 30)` 对应的章节 id 集合做过滤/LIMIT。

### 6. skeletonInformative 启发式漏判"回/卷/篇"类章回体标题 `PLAUSIBLE`
**位置**：`src/services/agentV2/research/tools/coverageBooks.ts:205-224`（`skeletonInformative`），依赖的 `NUMBERED_CHAPTER_PATTERN`（约 37 行）只匹配"第…章"

**问题**：`NUMBERED_CHAPTER_PATTERN` 正则只识别"第 N 章"这一种序数前缀，不识别"第 N 回/卷/篇/节/讲"等同样常见的中文章节量词（如章回体小说"第一回""第二回"）。若一本书正文标题恰好都是纯"第N回"这类无实质信息的序数标题，`stripped`（剥离前缀后的标题）因正则不匹配而保持原样（长度=3，"第"+数字+"回"），导致 `avgLen>=3`、`numberedCount=0`、`uniqueCount/total=1` 全部通过阈值检查，被误判为"目录信息量达标"，实际却和"第一章/第二章"这种应该降级的纯序数标题没有本质区别。

**后果**：这类书会被交出一批标题模式重复（"第N章 第N回"）、首段内容与标题脱节的低价值骨架候选，而不是正确地降级到"引言/首章样本"分支（该分支至少会提示模型"目录标题信息量低，需补定向检索"）。不会导致编造或错误引用（citable 判定不受影响），是骨架质量的隐性下降，不是安全问题。

**是否必修**：非必修，建议顺手把 `NUMBERED_CHAPTER_PATTERN`（或 `skeletonInformative` 内部单独维护一份）扩展到"回/卷/篇/讲"等常见量词。

## 未发现问题的角度

- **gate 语义变化对引用晋升/幂等恢复的影响**：编排者直接读码验证。`answerGate.ts` 的 `forceDryRun` 选项虽已不再被 `answerActorsV2.ts` 传入（调用点删除了该参数），但选项定义本身仍在、且 `issues.length>0` 分支仍会触发 dry run，不是死代码，未见破坏性影响。写库路径 `citationPromotion.ts` 的 `insertEvidenceV2` 是 `ON CONFLICT(id) DO UPDATE`（幂等 upsert），即便崩溃重放导致 `runAnswerGate` 被重复调用也不会产生重复/半套 Evidence 行。`composedPrior` 每次 `validateAnswer` 调用时都通过 `loadComposedIfAny` 从库重新读取，若嵌套的 `answer_compose` operation 已完成，重放时 `composeEligible` 会自然为 `false`，直接复用已落库的成文，不会重复调用模型或产生分叉结果。未发现该角度下的新增缺陷。
- **loadChapterFirstParagraphsDefault SQL 的 MIN(seq) 关联正确性**：`paragraph_chunks.id` 由 `makeParagraphChunkId(chapterChunkId, seq)` 派生（`chunkingService.ts:51`），天然保证同一 `chapter_chunk_id` 下 `seq` 唯一，`MIN(seq)` 子查询不会一对多、不会取错段。`WHERE c.book_id = $1` 过滤存在（不是缺失）。未发现问题。
- **reviewServiceV2 fix 输出是否绕过协议校验**：`fix()` 的返回值与首次调用共享同一个 `parse()` 闭包（`parseSemanticReviewResultV2` + `allowedCodes`），没有旁路。所有失败分支（截断二次失败 / fix 失败 / complete 抛错重试仍失败）返回的 `degraded` 结构完全一致。未发现问题（但见发现 2，fix 本身大概率因 maxTokens 不足而频繁失败）。
- **B（researcherPrompt.ts / toolDefinitions.ts 并发检索文案）**：文案声称"每轮最多可并发提交 3 个工具调用"，与实际常量 `MAX_BATCH_CONCURRENCY=3`（`limits.ts:28`）一致，未发现文案与实现不符。
- **answerComposer 模型档位注释变化（pro→flash）**：核对 `models.ts`，`answerComposer` 在 main 上已经是 `FLASH`，本次 diff 只是修正了 `composeServiceV2.ts` 头注释里一处过时的"（pro）"描述为"（flash）"，不是实际行为变更。
