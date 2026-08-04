/**
 * protocol/primitives.ts — 校验原语的唯一真值（BEV-363）
 *
 * 全仓有两套校验层，它们的**错误约定与返回约定不同，但「什么算合法」必须只有一份**：
 *
 *  - 断言层（protocol/validation.ts）：`asserts value is T`，只判不改。被 recovery /
 *    persistDecision 复用，拿不到上下文，也不允许改写入参——它校验的往往是我们自己
 *    刚构造出来的产出（如 assertResearcherLoopOutcome），改写等于掩盖上游的 bug。
 *  - 解析层（research/parse.ts）：判完返回**已 trim 的值**。它读的是模型原始输出，
 *    `" q1 "` 与 `"q1"` 必须归一成同一个 key，否则 questionId 对不上、去重也失效。
 *
 * 此前两层各写了一份 record / string / stringArray，谓词已经开始漂移。谓词收在这里，
 * trim 只发生在解析层——这是刻意的差异，不是遗漏。
 */

export type JsonRecord = Record<string, unknown>;

/** 普通对象（排除 null 与数组——JSON 里这两样也是 typeof 'object'） */
export function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 非空字符串。纯空白等于没填，两层一致按非法处理 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
