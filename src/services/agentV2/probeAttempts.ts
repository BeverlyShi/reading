/**
 * probeAttempts.ts — 探测重试上限（BEV-361）
 *
 * 此前 clarify / restricted 都能无限转圈：模型每轮判 ambiguous、用户每次点候选，
 * probeAttempt 一路递增，而 workflowMachine 与 recovery 都没有任何守卫。
 * 触顶后落 blocked 而不是继续问——多次澄清仍确定不了范围时，再问一次也问不出来。
 *
 * 单独成文件而非写进 workflowMachine.ts：后者已 384 行，加进去会越过单文件 400 行上限，
 * 而为腾地方去搬 BEV-367 的既有代码不值得（改坏没坏的东西）。
 */

import type { AgentBlocked } from './protocol';

export const MAX_PROBE_ATTEMPTS = 3;

export const EXHAUSTED_PROBE: AgentBlocked = {
  reasonCode: 'required_material_missing',
  message: '多次澄清后仍无法确定这个问题的对象或范围，请补充说明后重新提问。',
  retryable: false,
};
