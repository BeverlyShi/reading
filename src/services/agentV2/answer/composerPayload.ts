/**
 * answer/composerPayload.ts — 带标记数据块辅助函数（BEV-364；BEV-375 收窄）
 *
 * v1 Composer 的 payload 构造（taskBlock/findingsBlock/evidenceBlock/coverageBlock/
 * buildComposerPayload）随「作答环 v1 固定阶段链」下线一并移除；block() 单函数被
 * answer/reviewPayloadV2.ts 与 answer/repairServiceV2.ts 复用（同款"带标记数据块"格式），
 * 保留本文件承载它，不迁移文件名以免多处改 import 路径。
 */

export function block(name: string, value: unknown): string {
  return `<${name}>\n${JSON.stringify(value)}\n</${name}>`;
}
