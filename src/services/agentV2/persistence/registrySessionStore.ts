/**
 * persistence/registrySessionStore.ts — v2 研究会话生命周期持久化（BEV-370）
 *
 * 从 registryStore.ts 按话题拆出（守 400 行/文件惯例，同 protocol/researchProcess.ts
 * 拆分理由）：会话创建/查询/终态迁移是一类关注点，检索认领/候选证据/预算派生是另一类
 * （见 registryAttemptStore.ts）。两者都从 registryStore.ts 桶导出，import 路径不受影响。
 *
 * v1 研究环的 researchStore.ts（agent_research_state/agent_evidence 旧路径）已随 BEV-368
 * review 一并删除（无消费者）；agent_research_sessions 表本身与本模块共用，不受影响。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  closureReasonForGuardDimension,
  submissionOriginFromColumn,
  submissionOriginToColumn,
  type ClosureReason,
  type ResearchBudgetLimits,
  type ResearchSessionStatus,
  type ResearchSessionV2,
  type ResearchSessionV2Init,
  type SubmissionOrigin,
  type TaskContract,
} from '../protocol';
import { agentDb, requireAgentDb, safeParse } from './agentDb';

export type { ResearchSessionV2Init };

interface SessionRow {
  research_session_id: string;
  task_id: string;
  conversation_id: string;
  status: string;
  contract: string | null;
  budget_limits: string | null;
  elapsed_ms: number | null;
  termination_reason: string | null;
  pending_decision_ref: string | null;
  closure_reason: string | null;
  submission_origin: string | null;
}

const SESSION_COLUMNS = `research_session_id, task_id, conversation_id, status, contract,
       budget_limits, elapsed_ms, termination_reason, pending_decision_ref,
       closure_reason, submission_origin`;

/** 旧（v1）建的行没有 contract/budget_limits，二者任一缺失就不是一个可用的 v2 会话 */
function rowToSession(row: SessionRow): ResearchSessionV2 | null {
  const contract = safeParse<TaskContract | null>(row.contract, null);
  const budgetLimits = safeParse<ResearchBudgetLimits | null>(row.budget_limits, null);
  if (!contract || !budgetLimits) return null;
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: row.research_session_id,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    status: row.status as ResearchSessionStatus,
    contract: { ...contract, evidenceGoal: contract.evidenceGoal ?? 'relevance' },
    budgetLimits,
    elapsedMs: row.elapsed_ms ?? 0,
    terminationReason: row.termination_reason ?? undefined,
    // P0-4a：两列新增前创建的老会话恒 NULL → undefined，消费方（当前只有透传）不因此崩溃。
    closureReason: (row.closure_reason as ClosureReason | null) ?? undefined,
    // WP-12：列里存的仍是旧字面量 'researcher'，在这里映射成领域值 legacy_researcher
    // （不迁移数据，见 protocol/registry.ts submissionOriginFromColumn）。
    submissionOrigin: submissionOriginFromColumn(row.submission_origin),
    pendingDecisionRef: row.pending_decision_ref ?? undefined,
  };
}

/** 创建幂等：撞 id 不覆盖，与 researchStore.createResearchSession 同款 ON CONFLICT DO NOTHING */
export async function createResearchSessionV2(init: ResearchSessionV2Init): Promise<void> {
  const db = await requireAgentDb('createResearchSessionV2');
  const now = Date.now();
  await db.execute(
    `INSERT INTO agent_research_sessions
       (research_session_id, task_id, conversation_id, status, created_at, updated_at,
        contract, budget_limits, elapsed_ms)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?, 0)
     ON CONFLICT(research_session_id) DO NOTHING`,
    [
      init.researchSessionId,
      init.taskId,
      init.conversationId,
      now,
      now,
      JSON.stringify(init.contract),
      JSON.stringify(init.budgetLimits),
    ],
  );
}

export async function loadResearchSessionV2(
  researchSessionId: string,
): Promise<ResearchSessionV2 | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<SessionRow[]>(
      `SELECT ${SESSION_COLUMNS} FROM agent_research_sessions WHERE research_session_id = ?`,
      [researchSessionId],
    );
    return rows[0] ? rowToSession(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] loadResearchSessionV2 失败:', e);
    return null;
  }
}

/** 部分唯一索引 idx_agent_research_sessions_active 保证同一 task 至多一条 active/answer_pending 行 */
export async function findActiveSessionByTask(taskId: string): Promise<ResearchSessionV2 | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<SessionRow[]>(
      `SELECT ${SESSION_COLUMNS} FROM agent_research_sessions
        WHERE task_id = ? AND status IN ('active','answer_pending') LIMIT 1`,
      [taskId],
    );
    return rows[0] ? rowToSession(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] findActiveSessionByTask 失败:', e);
    return null;
  }
}

/**
 * 最近的 v2 研究会话列表，供 Prompt 实验台（services/__evals__/researchPromptLab.ts）挑一个
 * 真实会话当输入底稿——实验台要的是「跑到一半的真实 transcript」，手搓不现实。
 *
 * 只读、只在 dev 的评测链路里用；contract/budget_limits 缺失的老 v1 行由 rowToSession 判 null
 * 后原地滤掉（与 loadResearchSessionV2 同口径），不向调用方暴露半残会话。
 */
export async function listResearchSessionsV2(limit = 30): Promise<ResearchSessionV2[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<SessionRow[]>(
      `SELECT ${SESSION_COLUMNS} FROM agent_research_sessions
        ORDER BY updated_at DESC LIMIT ?`,
      [limit],
    );
    return rows.map(rowToSession).filter((s): s is ResearchSessionV2 => s !== null);
  } catch (e) {
    console.warn('[agentV2] listResearchSessionsV2 失败:', e);
    return [];
  }
}

/**
 * 终态只读：WHERE 守卫只放行 active/answer_pending → *，终态行更新影响 0 行时返回 false
 * （不抛，由调用方决定如何处理——多数情况下这只是「已经收口了」的正常重放）。
 */
export async function setSessionStatusV2(
  researchSessionId: string,
  status: ResearchSessionStatus,
): Promise<boolean> {
  const db = await requireAgentDb('setSessionStatusV2');
  const result = await db.execute(
    `UPDATE agent_research_sessions SET status = ?, updated_at = ?
      WHERE research_session_id = ? AND status IN ('active','answer_pending')`,
    [status, Date.now(), researchSessionId],
  );
  return result.rowsAffected > 0;
}

/** 跨进程累计墙钟：只加不归零，重启续跑不会让计时器重新起跳 */
export async function addElapsedMs(researchSessionId: string, deltaMs: number): Promise<void> {
  const db = await requireAgentDb('addElapsedMs');
  await db.execute(
    `UPDATE agent_research_sessions
        SET elapsed_ms = COALESCE(elapsed_ms, 0) + ?, updated_at = ?
      WHERE research_session_id = ?`,
    [deltaMs, Date.now(), researchSessionId],
  );
}

/**
 * BEV-375：终态迁移 + 终止原因持久化。status 限定为真正的终态——'active'/'answer_pending'
 * 之间的中转仍走 setSessionStatusV2，不是"终止"。WHERE 守卫同 setSessionStatusV2：终态只读，
 * 只从 active/answer_pending 迁移。
 *
 * reason 是不透明字符串，调用方自行决定编码（loopDriver.ts 对 blocked 用 JSON
 * `{reasonCode,message}`，供 resume() 还原成 ResearcherLoopOutcome.blocked 的完整原因）。
 */
export async function setSessionTermination(
  researchSessionId: string,
  status: Extract<ResearchSessionStatus, 'blocked' | 'completed' | 'partial' | 'cancelled'>,
  reason: string,
): Promise<boolean> {
  const db = await requireAgentDb('setSessionTermination');
  const result = await db.execute(
    `UPDATE agent_research_sessions SET status = ?, termination_reason = ?, updated_at = ?
      WHERE research_session_id = ? AND status IN ('active','answer_pending')`,
    [status, reason, Date.now(), researchSessionId],
  );
  return result.rowsAffected > 0;
}

/**
 * BEV-375：Loop Guard 强制收口时的持久化标记——与 setSessionTermination 的区别是 session
 * 状态不变（still active，模型仍要在收口轮尝试 submit_answer），只把「本次研究曾被强制收口」
 * 这一事实钉进 termination_reason，供 answerGate.stats.forcedClosure 读真值、跨恢复不丢失。
 * 格式 `forced_closure:<dimension>`，dimension 见 research/loopGuard.ts 的触发维度取值。
 *
 * P0-4a（BEV-368 §8.5）：同一次 UPDATE 附带写 closure_reason（dimension 映射结果，见
 * protocol/registry.ts closureReasonForGuardDimension）——这是「事实记录」而非「语义变更」：
 * termination_reason 前缀读取方（loopDriver.ts forcedClosureMarked / answerActorsV2.ts
 * forcedClosureOf）原样不动，closure_reason 只是新增的正交事实，暂无消费方读它做判定。
 * dimension 映射不出时（理论上不该发生）closure_reason 落 NULL，不影响 termination_reason
 * 前缀本身的落库。
 */
export async function markForcedClosure(researchSessionId: string, dimension: string): Promise<void> {
  const db = await requireAgentDb('markForcedClosure');
  const closureReason = closureReasonForGuardDimension(dimension);
  await db.execute(
    `UPDATE agent_research_sessions SET termination_reason = ?, closure_reason = ?, updated_at = ?
      WHERE research_session_id = ? AND status = 'active'`,
    [`forced_closure:${dimension}`, closureReason ?? null, Date.now(), researchSessionId],
  );
}

/**
 * P0-4a（BEV-368 §8.5/§9.7）：submit_answer 落 answer_pending 的同一原子 UPDATE 里写
 * submission_origin——两个字段必须在进入 answer_pending 前完成持久化，否则崩溃窗口仍会
 * 产生来源不明的答案（见文档「持久化与恢复是改 Gate 前的硬前提」）。取代 loopLand.ts
 * landSubmitAnswer 原先调用的通用 setSessionStatusV2('answer_pending')——这里专用于该唯一
 * 落点，WHERE 守卫沿用 setSessionStatusV2 的终态只读语义（同样放行 active/answer_pending，
 * 与既有行为保持一致，不收紧）。
 */
export async function markAnswerPending(
  researchSessionId: string,
  submissionOrigin: SubmissionOrigin,
  /**
   * P0-3（BEV-368 §8.5 两条 semantic_sufficient 落库路径之一）：模型 submit_answer 时若随附
   * 的 Evidence Assessment 判定 sufficient_*，随本次 UPDATE 原子落 closureReason。COALESCE
   * 保证不覆盖 Guard 已经落过的机械维度（预算/轮次/墙钟）——那些收口事实优先于模型自己的
   * 事后语义判断。
   */
  closureReason?: ClosureReason,
): Promise<boolean> {
  const db = await requireAgentDb('markAnswerPending');
  const result = await db.execute(
    `UPDATE agent_research_sessions
        SET status = 'answer_pending', submission_origin = ?,
            closure_reason = COALESCE(closure_reason, ?), updated_at = ?
      WHERE research_session_id = ? AND status IN ('active','answer_pending')`,
    // WP-12：写回落库字面量（legacy_researcher → 'researcher'），列取值保持向后兼容。
    [submissionOriginToColumn(submissionOrigin), closureReason ?? null, Date.now(), researchSessionId],
  );
  return result.rowsAffected > 0;
}

/**
 * P0-3（BEV-368 §8.5 两条 semantic_sufficient 落库路径之二）：模型的 Evidence Assessment
 * 显示全部 required 维度已 supported，却仍请求继续检索——工具闸门拒绝该调用（research/tools/
 * toolGate.ts all_required_supported）时落此标记。与 markForcedClosure 的区别：session 仍
 * active，不切换收口轮工具集，下一轮模型仍能正常从全量工具集里选择 submit_answer（而不是
 * 被强制换成只剩 submit_answer 的收口工具集）——这是「系统拦截了一次多余的检索请求」，不是
 * 「预算/轮次耗尽被迫停下」。COALESCE 同 markAnswerPending，不覆盖 Guard 已落的机械维度。
 */
export async function markSemanticSufficientClosure(researchSessionId: string): Promise<void> {
  const db = await requireAgentDb('markSemanticSufficientClosure');
  await db.execute(
    `UPDATE agent_research_sessions
        SET closure_reason = COALESCE(closure_reason, 'semantic_sufficient'), updated_at = ?
      WHERE research_session_id = ? AND status = 'active'`,
    [Date.now(), researchSessionId],
  );
}
