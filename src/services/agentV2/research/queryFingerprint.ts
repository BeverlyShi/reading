/**
 * research/queryFingerprint.ts — 检索 query 归一（BEV-363）
 *
 * 两处共用同一口径，必须同源：
 *  - planValidation：判同一问题下的 initialActions/nextActions 是否重复；
 *  - ResearchAttempt.queryFingerprint：让 Supervisor 看出「这个方向搜过且没收获」。
 * 两边若各写一份归一逻辑，判重结果会在大小写/空白上分叉。
 */

/** 折叠空白 + 转小写。不做分词与去停用词——那是检索侧的事，这里只求可比 */
export function fingerprintQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase();
}
