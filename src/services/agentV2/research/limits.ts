/**
 * research/limits.ts — 研究环上限常量（BEV-363）
 *
 * 单独成文件而非塞进实现文件：上限是「跨多个研究环实现文件都要读」的共享口径，写在任一
 * 实现文件里都会让另一个反向依赖实现。同 probeAttempts.ts 的取舍。
 *
 * BEV-375 起 v1 固定阶段链（Planner/Scheduler/Supervisor 实现文件）整体删除，其专属的
 * payload 上限常量（MAX_SUPERVISOR_ROUNDS/MAX_RESEARCH_QUESTIONS/PAYLOAD_*）曾留作历史
 * 参照，P2-9 第二批确认无任何调用点后删除。本文件剩下的都是 v2 researcherLoop 链路
 * （research/toolExecutor.ts 等）在用的活常量。
 */

import type { ResearchBudget } from '../protocol';

/**
 * 一次研究的检索预算。searchCalls 按「每问题约两轮」定：5 个问题 × 2 轮 + 2 次回旋；
 * readCalls 是 web 摘要不足时补正文的次数。
 *
 * 这里不再有 timeMs：墙钟上限见 loopGuard.DEFAULT_LOOP_LIMITS.maxElapsedMs（唯一生效
 * 口径）。此前的 timeMs=120s 从来没有消费者，只和真正生效的 180s 互相矛盾。
 */
export const DEFAULT_RESEARCH_BUDGET: ResearchBudget = {
  searchCalls: 12,
  readCalls: 6,
};

/**
 * 延迟优化第二轮：coverage 任务的检索预算硬闸（BEV-368 骨架已覆盖结构信息后的追加约束）。
 * 实测概览题骨架注入后模型仍把 12 次预算烧光（8-9 轮、~60s 白耗），故 coverage 任务收紧到
 * 补搜 4 次。
 *
 * P0-4b（BEV-368 §8.5「批次预算」）：这个数字**不再含** bootstrap 消耗——coverage 会话
 * turn 0 的结构 bootstrap（loopDriver.ts run() 按 coverageTargets.slice(0,3) 逐目标发起，
 * 最多 3 次空 query 结构检索）独立计量、不占这份补搜预算（persistence/registryAttemptStore.ts
 * deriveBudgetState 的 spentSearchCalls 统计已排除它）。此前的注释「含 bootstrap 消耗的
 * 1 次」与实际最多 3 次的 bootstrap 早已脱节，此次一并订正语义而非只改数字（避免重蹈同一
 * 类注释与代码漂移）。
 *
 * 这个数字同时是 loopDriver.ts run() 建会话时写入 session.budgetLimits.searchCalls
 * （toolExecutor 据此硬性拒绝超预算调用）与 loopGuard.ts 的 guard 侧独立上限（触发强制收口）
 * 的唯一真值，两处都从这里导入，不各写一份数字。
 */
export const COVERAGE_SEARCH_CALLS_BUDGET = 4;

/**
 * 延迟优化第三轮：单点题（complexity=single_point）的检索预算硬闸。实测定义/单一事实类
 * 问题模型串行 6 轮近义改写检索（~45s），prompt 引导无效，故与 coverage 同一模式收紧——
 * 5 次同时是 loopDriver.ts run() 建会话时写入 session.budgetLimits.searchCalls 与
 * loopGuard.ts effectiveLimits() 的唯一真值，两处都从这里导入。coverage 优先级更高：
 * evidenceGoal==='coverage' 时 complexity 恒被 probe/normalize.ts 滤为 undefined，
 * 不会与 COVERAGE_SEARCH_CALLS_BUDGET 产生歧义。
 */
export const SINGLE_POINT_SEARCH_CALLS_BUDGET = 5;

/** 一批检索的并发上限。再高只会同时压向量库与联网供应商，换不来更快的收敛 */
export const MAX_BATCH_CONCURRENCY = 3;

/** 单条检索动作的超时。超时按失败记一次尝试，不拖垮整批 */
export const ACTION_TIMEOUT_MS = 20_000;

/** 单条书内检索取回的段数上限 */
export const BOOK_SEARCH_TOP_K = 6;

/**
 * BEV-370：v2 自由工具循环 transcript 逐轮持久化的注入尺寸上限。
 * 单条候选 snippet 的上限，登记候选时即裁剪（toolExecutor.claimCandidateForResult）。
 */
export const TRANSCRIPT_RESULT_MAX_CHARS = 2000;

/**
 * P0-3B（BEV-368 §8.4）：单条候选 contextNote 的截断上限，登记时即裁剪
 * （research/tools/searchBooks.ts toResult）。contextAnnotationService.ts 的真实产出目标
 * 是 50~100 字（中文），异常输出上限 500（中文）/800（英文）——本常量只是协议边界的保守
 * 上限，不是常态长度：宁短勿长，防止个别异常长注释单条吃穿交付预算。截断按码点（不保证
 * 完整句，见 sliceByCodePoints），真实分布统计与更精细的语义截断留给产品侧后续任务。
 *
 * 这道上限只管「登记进簿子的那一份」（含 raw_result / search_candidates.context_note 列，
 * 供 trace 与诊断）：运行时交付预算已由 NOTE_TOTAL_BUDGET_CHARS = 0 全额清零，模型看不到
 * note。两者是两件事，改这里不会让 note 重新出现在 tool_result 里。
 */
export const NOTE_MAX_CHARS_PER_CANDIDATE = 200;

/**
 * P0-3B：单条 tool_result 内 Σ candidates[].contextNote 的总预算，与
 * Σ candidates[].snippet / contextText 共享同一份 TRANSCRIPT_CALL_MAX_CHARS（见其头注释），
 * 但额外设一道独立上限——enforceCallBudget（toolExecutor.ts）先把 note 总量裁到这个上限
 * 以内，再参与整体记账；超限时从末位候选往前清 note（正文 snippet 优先保留）。
 *
 * 1200 → 0（RAG 可引用邻接扩展 P0）：这 1200 字符让给结构邻接候选的可引用正文。note 是
 * LLM 生成的 non-citable 导航说明，Gate 输入里本来就没有它（EvidenceCandidate 无此字段），
 * 拿它换「答案所在的前后块能不能拥有独立 alias」是明确划算的交换。上限为 0 意味着
 * enforceCallBudget 第一段循环会把全部模型可见 note 清空——这是**运行时交付**预算，
 * 不影响：登记簿 search_candidates.context_note 列（原值保留，供 trace/诊断）、
 * 索引侧 paragraph_chunks.context_text（embedding/FTS/rerank 照旧使用）。
 * 想恢复展示只需把这个数字调回非 0，链路本身不变。
 */
export const NOTE_TOTAL_BUDGET_CHARS = 0;

/**
 * B1-c：单条 tool_result 的模型可见文本上限（Σ candidates[].snippet + Σ candidates[].
 * contextNote + contextText，P0-3B 起 note 计入同一份预算——不计入的话装配阶段算出的
 * contextText 额度会偏乐观，note 一进来就静默超支）。
 *
 * 逐调用独立、零跨调用状态——这一点是刻意的：按整轮总量裁剪时，部分重放（只有未落
 * transcript 的调用会重跑）的批次更小，同一条 tool_result 两次执行会裁出不同结果，
 * 破坏 transcript 前缀稳定性。逐调用上限对「这一批里还有几条」免疫，天然稳定。
 *
 * 必须 > TOTAL_DELIVERY_BUDGET_CHARS（deliveryContext.ts）：交付层预算先于本上限生效，
 * 两者相等或倒挂会让 contextText 一进来就被这里截一刀。
 *
 * 4000 → 7000（候选交付修复）：4000 这个数与「6 命中 × (snippet + note)」的账**从来就
 * 对不上**，enforceCallBudget 每次都要从末位清起，实测 102 次书内检索里 99 次的结果完全
 * 一致——6 条 note 全清、末 2 条候选 snippet 全清。也就是说 BOOK_SEARCH_TOP_K=6 在交付层
 * 实际恒等于 4，而 contextNote 生成了、查库了、100% 没到过模型眼前。
 *
 * 新账（RAG 可引用邻接扩展 P0 重排；逐名次预算见 tools/searchBooks.ts SNIPPET_BUDGET_BY_RANK
 * 与 ADJACENT_CANDIDATE_SNIPPET_CHARS）：
 *   锚点 snippet 上界 1400+1000+1000+900+900+900 = 6100
 *   邻接候选 snippet  2 × 400                    =  800
 *   note             NOTE_TOTAL_BUDGET_CHARS = 0 =    0
 *   合计 6900 ≤ 7000
 * contextText 不再有保底席位（原 CONTEXT_TEXT_FLOOR_CHARS = 800 已删）：让位优先级是
 * **候选正文 > contextText > note**，contextText 在候选正文之外有多少空间用多少，可以被
 * 压到 0。保底若留着，6900 + 800 会冲破 7000，而 enforceCallBudget 兜底时清的是末位候选的
 * snippet——恰好是刚晋升的邻接候选。**任何已登记 alias 的候选都必须带得出正文**，
 * 「有别名没内容」的空壳候选是这条账本要杜绝的头号事故。
 *
 * 代价：单条 tool_result 的模型可见文本上界从 4000 涨到 7000 字符（约 1300 → 2300 token）。
 * 这是本次修复唯一的成本项，要调小就动这里和 SNIPPET_BUDGET_BY_RANK 两处。
 */
export const TRANSCRIPT_CALL_MAX_CHARS = 7000;
