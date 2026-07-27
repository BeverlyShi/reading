/**
 * research/actionId.ts — 检索动作认领 id（BEV-370）
 *
 * agent_search_attempts.action_id 是「预算 claim」的唯一凭据：同一 (sessionId, turnIndex,
 * tool, args, ordinal) 无论重放多少次都算出同一个 actionId，insertAttempt 的
 * ON CONFLICT(action_id) DO NOTHING 才能真正做到「插入幂等即扣费幂等」。
 *
 * 哈希算法沿用 summary/summarizer.ts 的 computeSourceHash 同款 FNV-1a——仓库已有的
 * 「确定性字符串哈希」写法，不再引入 node:crypto（浏览器/webview 运行时不便用）。
 */

/** 键排序后的稳定 JSON 序列化：对象键顺序不同不能产生不同指纹 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

/** 导出供 research/toolExecutor.ts（BEV-371）派生 candidateRef 复用同一套哈希 */
export function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** 工具调用参数的指纹：键排序 JSON 后走同一哈希，避免同参数不同键序被判不同动作 */
export function argsFingerprint(args: Record<string, unknown>): string {
  return fnv1a(stableStringify(args));
}

/**
 * actionId = hash(sessionId, turnIndex, tool, argsFingerprint(args), ordinal)。
 * ordinal 约定：assistant 消息 toolCalls 数组内的 1-based 位置（0 留给 assistant 自身，
 * 与 agent_research_transcript.ordinal 同一口径），供恢复重放按位置反推同一 actionId。
 */
export function actionIdFor(
  sessionId: string,
  turnIndex: number,
  tool: string,
  args: Record<string, unknown>,
  ordinal: number,
): string {
  return fnv1a(`${sessionId}:${turnIndex}:${tool}:${argsFingerprint(args)}:${ordinal}`);
}
