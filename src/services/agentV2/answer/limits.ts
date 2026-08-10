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

/**
 * P0-4：单次作答流程内，LLM Repair（repairServiceV2）总共允许触发的次数上限。此前
 * （BEV-360）是 2，trace 复盘发现第二次修复基本不产生增量——第一次已经把 allowlist 范围内
 * 能修的都修了，第二次要么原样返回、要么继续踩同样的坑，多花一次模型往返时间，却换不来
 * 更高的过闸率。answerGate.ts 用它判断 mechanical_fail 是否还能再进一次 Repair；recovery.ts
 * 不读它——恢复计划只回放 operations 表里已记录的结果，不重新校验是否合规。
 */
export const MAX_ANSWER_REPAIRS = 1;

/**
 * P0-4：四类「代码修不了、必须靠 LLM 改写」的机械失败码——answerGate.ts 的准入判断用它筛：
 * 只有当本轮 issues 里至少含其中一个码时，mechanical_fail 才值得再耗一次 LLM Repair 额度；
 * issues 全部由这四类之外的码组成（如 unknown_alias/source_forbidden/quote_too_short/
 * web_required_missing/malformed 系）时，Repair 在 allowlist 约束下要么改不动、要么不该动
 * （比如 unknown_alias 本就没有对应材料可换），直接判 fallback 更省一次无意义的模型调用。
 * 混合形状（四类 + 其他码并存）仍进 Repair——修复输入携带全部 issues，不做筛选。
 */
export const LLM_REPAIRABLE_ISSUE_CODES = [
  'quote_unverified',
  'not_citable',
  'quote_missing',
  'no_citations',
] as const;

export type LlmRepairableIssueCode = typeof LLM_REPAIRABLE_ISSUE_CODES[number];
