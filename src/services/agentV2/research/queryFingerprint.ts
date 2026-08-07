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

/**
 * BEV-371：v2 工具闸组合指纹——query + 工具 + 收窄后的目标范围。同 query 换工具、
 * 或同 query/工具换 targetRefs 都算不同方向，不该被判重（v1 的 fingerprintQuery 只管
 * query 本身，无法区分「同一句话搜不同书」）。targetIds 排序后拼接，保证顺序无关。
 */
export function attemptFingerprint(tool: string, query: string, targetIds: string[]): string {
  return `${fingerprintQuery(query)}|${tool}|${[...targetIds].sort().join(',')}`;
}

/**
 * P1-1（BEV-368 §8.7）：evidence-gap 组合指纹——gapId + 工具 + 目标范围，与
 * attemptFingerprint 正交的另一条判重轴：后者按 query 原文判「完全重复调用」，这条按
 * 「同一证据缺口 + 同工具 + 同范围」判「换了措辞但没有实质推进」，见
 * research/tools/toolGate.ts 新增闸门与 docs/agent-v2-retrieval-trace-issues-20260806.md
 * §8.7「推荐方案」。只在调用携带非空 gapId 时才由调用方计算并使用——不带 gapId 的调用
 * （老会话/降级）完全不受这条判重影响，继续只走 attemptFingerprint。
 *
 * #10「Probe 入口契约」：指纹成分不变，变的是**计数单位**——从「调用数」改为「占用过该组合的
 * 不同研究轮数」（persistence/registryAttemptStore.ts consumedGapFingerprints 按 turn_index
 * 聚合）。同一轮多条不同 query 共用一次，跨轮最多占两轮，第三轮才 duplicate_evidence_gap；
 * 完全相同的 query 仍由 attemptFingerprint 拦下。
 */
export function gapFingerprint(gapId: string, tool: string, targetRefs: string[]): string {
  return `${gapId.trim()}|${tool}|${[...targetRefs].sort().join(',')}`;
}
