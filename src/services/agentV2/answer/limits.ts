/**
 * answer/limits.ts — 作答环上限常量（BEV-364）
 *
 * 硬切阶段 4：兜底摘要（FALLBACK_SUMMARY_*）与定向修复额度（MAX_ANSWER_REPAIRS /
 * LLM_REPAIRABLE_ISSUE_CODES）随 Gate/Compose 管线一并删除，只剩引用别名前缀这一项——
 * citations.ts 的 v1 evidenceLedger 别名派发仍在用它。
 */

/**
 * 引用标记别名前缀。别名由代码按 evidenceLedger 顺序派发（ev_1…ev_n），模型只见别名、
 * 只输出别名，真实 Evidence ID（含冒号、URL）从不进 [[cite:...]] 语法（BEV-364 决策一）。
 */
export const CITATION_ALIAS_PREFIX = 'ev_';
