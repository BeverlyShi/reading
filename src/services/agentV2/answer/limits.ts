/**
 * answer/limits.ts — 作答环上限常量（BEV-364）
 *
 * 同 research/limits.ts 的取舍：跨 citations / codeValidation / fallbackSummary 都要读的
 * 共享口径，单独成文件避免互相反向依赖。
 */

/**
 * 引用标记别名前缀。别名由代码按 evidenceLedger 顺序派发（ev_1…ev_n），模型只见别名、
 * 只输出别名，真实 Evidence ID（含冒号、URL）从不进 [[cite:...]] 语法（BEV-364 决策一）。
 */
export const CITATION_ALIAS_PREFIX = 'ev_';

/**
 * 兜底证据摘要（summarizing_evidence，纯代码渲染）最多展示的 finding 条数。
 * 研究环单次最多 MAX_RESEARCH_QUESTIONS=5 个问题，此处留一点余量而非直接复用该常量——
 * 兜底展示的是 findings 的可展示子集，理论上不会超过问题总数。
 */
export const FALLBACK_SUMMARY_MAX_FINDINGS = 8;

/**
 * 兜底证据摘要里"已查到的证据"清单最多展示的条数——一条 finding 都不可展示、
 * 只能退一步列 evidenceLedger 时用（evidenceLedger 没有条数上限，正文不能无限长）。
 */
export const FALLBACK_SUMMARY_MAX_EVIDENCE = 8;

/**
 * v2 兜底摘要从登记簿 citable 候选直接渲染时（Evidence 表为空，见 answer/fallbackSummaryV2.ts
 * buildFallbackSummaryV2FromCandidates，BEV-368 E3）每条候选摘取的正文长度上限，同
 * research/loopDriver.ts systemForcedSubmit 的 SYSTEM_FORCED_SUBMIT_SNIPPET_MAX_CHARS 取值。
 */
export const FALLBACK_SUMMARY_CANDIDATE_SNIPPET_MAX_CHARS = 200;

// ── v2 作答闸门（BEV-376）───────────────────────────────────────────────────

/** Risk Gate 判 low_risk 允许的最少/最多引用条数（含端点） */
export const ANSWER_GATE_LOW_RISK_MIN_CITATIONS = 1;
export const ANSWER_GATE_LOW_RISK_MAX_CITATIONS = 3;

/** Risk Gate 判 low_risk 允许的最大轮次（研究环 turnCount，含端点） */
export const ANSWER_GATE_LOW_RISK_MAX_TURNS = 2;

/** Risk Gate 判 low_risk 允许的正文最大字符数——超过则转语义复核，不假设"越短越对" */
export const ANSWER_GATE_LOW_RISK_MAX_ANSWER_LENGTH = 2400;
