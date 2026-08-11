/**
 * agent/agentSession.ts — agent 循环的研究会话生命周期（硬切阶段 4）
 *
 * 会话行本身仍是登记簿的锚：attempt / candidate / evidence 三张表全部按 researchSessionId
 * 外键挂载，agent 循环只是换了驱动方式，没有换存储。所以这层只做两件事——建（幂等）与收口，
 * 不再有旧 loopDriver 那套 resolveCoverageScope / attachResourceLanguages 的契约富化：
 * 那些字段服务的是 Gate 协议，agent 形态下没有消费者。
 */

import type { ResearchSessionV2, TaskContract } from '../protocol';
import { registryStore } from '../persistence';
import { MAX_PAGE_READS, MAX_SEARCH_CALLS } from './limits';

/** 一个 task 对应一个研究会话，id 由 taskId 派生——重放拿到同一个 id，建表恒幂等 */
export function researchSessionIdFor(taskId: string): string {
  return `research:${taskId}`;
}

export interface EnsureAgentSessionInput {
  taskId: string;
  conversationId: string;
  /** freezeContract 之后的冻结契约，原样存一份快照 */
  contract: TaskContract;
}

/**
 * 建会话并读回。createResearchSessionV2 是 ON CONFLICT DO NOTHING，崩溃重放时不会覆盖
 * 既有行；读回失败（非 Tauri 环境 agentDb 恒 null）时抛错——没有会话就没有 alias 分配，
 * 整条证据链无从谈起，静默继续只会产出一份没有出处的答案。
 */
export async function ensureAgentSession(
  input: EnsureAgentSessionInput,
): Promise<ResearchSessionV2> {
  const researchSessionId = researchSessionIdFor(input.taskId);
  await registryStore.createResearchSessionV2({
    researchSessionId,
    taskId: input.taskId,
    conversationId: input.conversationId,
    contract: input.contract,
    budgetLimits: { searchCalls: MAX_SEARCH_CALLS, pageReads: MAX_PAGE_READS },
  });
  const session = await registryStore.loadResearchSessionV2(researchSessionId);
  if (!session) throw new Error(`agentSession: 研究会话创建后读取失败 ${researchSessionId}`);
  return session;
}

/**
 * 收口：终态行更新影响 0 行只说明「已经收口过」（重放），不是错误，故不看返回值。
 */
export async function closeAgentSession(
  researchSessionId: string,
  status: 'completed' | 'partial' | 'blocked' | 'cancelled',
): Promise<void> {
  await registryStore.setSessionStatusV2(researchSessionId, status);
}
