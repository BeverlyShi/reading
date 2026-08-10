/**
 * answer/limits.ts — 作答环上限常量（BEV-364）
 *
 * 同 research/limits.ts 的取舍：跨 citations / codeValidation / fallbackSummaryV2 都要读的
 * 共享口径，单独成文件避免互相反向依赖。
 */

/**
 * 引用标记别名前缀。别名由代码按 evidenceLedger 顺序派发（ev_1…ev_n），模型只见别名、
 * 只输出别名，真实 Evidence ID（含冒号、URL）从不进 [[cite:...]] 语法（BEV-364 决策一）。
 */
export const CITATION_ALIAS_PREFIX = 'ev_';

/**
 * 兜底证据摘要（summarizing_evidence_v2，纯代码渲染）最多展示的证据条数——已晋升
 * Evidence（或退一步的 citable 候选）没有条数上限，正文不能无限长。
 */
export const FALLBACK_SUMMARY_MAX_EVIDENCE = 8;

/**
 * v2 兜底摘要从登记簿 citable 候选直接渲染时（Evidence 表为空，见 answer/fallbackSummaryV2.ts
 * buildFallbackSummaryV2FromCandidates，BEV-368 E3）每条候选摘取的正文长度上限，同
 * research/loopDriver.ts systemForcedSubmit 的 SYSTEM_FORCED_SUBMIT_SNIPPET_MAX_CHARS 取值。
 */
export const FALLBACK_SUMMARY_CANDIDATE_SNIPPET_MAX_CHARS = 200;
