/**
 * persistence/registryAttemptStore.ts — 检索认领（预算 claim）/ 候选证据别名登记 / 预算派生（BEV-370）
 *
 * 从 registryStore.ts 按话题拆出（守 400 行/文件惯例）；会话生命周期见 registrySessionStore.ts。
 *
 * 「预算 claim」即 insertAttempt：action_id 是确定性哈希（research/actionId.ts），同一动作
 * 重放只会命中 ON CONFLICT DO NOTHING，插入幂等就是扣费幂等，不需要额外的 claim/release
 * 状态机。登记簿全部字段代码独占，不暴露给任何 prompt/模型模块。
 */

import {
  type ResearchBudgetLimits,
  type ResearchBudgetState,
  type SearchAttemptRecord,
  type SearchAttemptStatus,
  type SearchCandidateRecord,
} from '../protocol';
import { agentDb, requireAgentDb, safeParse } from './agentDb';

// ── 检索认领（预算 claim）─────────────────────────────────────────────────

interface AttemptRow {
  action_id: string;
  research_session_id: string;
  turn_index: number;
  tool: string;
  query: string;
  query_fingerprint: string;
  target_refs: string;
  status: SearchAttemptStatus;
  error_code: string | null;
  /** P1-1：可空——只有携带非空 gapId 的调用才有值，见 SearchAttemptRecord.gapFingerprint 头注释 */
  gap_fingerprint: string | null;
}

function rowToAttempt(row: AttemptRow): SearchAttemptRecord {
  return {
    actionId: row.action_id,
    researchSessionId: row.research_session_id,
    turnIndex: row.turn_index,
    tool: row.tool,
    query: row.query,
    queryFingerprint: row.query_fingerprint,
    targetRefs: safeParse<string[]>(row.target_refs, []),
    status: row.status,
    errorCode: row.error_code ?? undefined,
    gapFingerprint: row.gap_fingerprint ?? undefined,
  };
}

/** action_id 身份三元组：判定「ON CONFLICT 没插进去」到底是幂等重放还是哈希碰撞 */
interface AttemptIdentity {
  researchSessionId: string;
  turnIndex: number;
  tool: string;
}

/**
 * B2-b：insertAttempt 撞上一条身份不同的既有行。action_id 是 32 位 FNV 哈希，理论上
 * 会碰撞；碰撞时旧代码只会静默返回 false（"这条调用早就跑过了"），本次调用于是去重放
 * 别人的终态结果——静默串号。改成显式抛错，让它冒泡到 loopDriver 显式失败：可观测的
 * 崩溃远好过一份混入他人材料的答案。
 *
 * 已知残余（留第三波复合主键根治）：args 不在行内，同 session 同轮同工具但 args 不同的
 * 碰撞这里比不出来，仍会被当成幂等重放。
 */
export class ActionIdCollisionError extends Error {
  constructor(
    readonly actionId: string,
    readonly identities: { existing: AttemptIdentity; incoming: AttemptIdentity },
  ) {
    const { existing, incoming } = identities;
    super(
      `ActionIdCollisionError: action_id ${actionId} 已属于另一条动作——`
      + `既有行 (session=${existing.researchSessionId}, turn=${existing.turnIndex}, tool=${existing.tool})，`
      + `本次写入 (session=${incoming.researchSessionId}, turn=${incoming.turnIndex}, tool=${incoming.tool})`,
    );
    this.name = 'ActionIdCollisionError';
  }
}

/**
 * B2-b：registerCandidate 撞上一条属于别的会话的 candidate_ref。同 ActionIdCollisionError
 * 的取舍——静默复用他会话的候选会让别名指向完全无关的材料，必须显式失败。
 */
export class CandidateRefCollisionError extends Error {
  constructor(
    readonly candidateRef: string,
    readonly identities: { existingSessionId: string; incomingSessionId: string },
  ) {
    super(
      `CandidateRefCollisionError: candidate_ref ${candidateRef} 已属于会话 `
      + `${identities.existingSessionId}，本次写入来自会话 ${identities.incomingSessionId}`,
    );
    this.name = 'CandidateRefCollisionError';
  }
}

/**
 * 插入即认领，这就是预算 claim 的全部机制：同 actionId 重放命中 ON CONFLICT DO NOTHING，
 * 返回是否为本次新插入——调用方据此判断这次调用要不要真的计入预算/触发执行。
 *
 * B2-b：碰撞判定收敛在这里，8 个调用点一个都不改（返回 false = 幂等重放；碰撞在 store 内
 * 抛错，自然冒泡到 loopDriver 显式失败）。没插进去时回查既有行的
 * (research_session_id, turn_index, tool)：三者全同才是合法重放，任一不同即 action_id
 * 哈希碰撞 → ActionIdCollisionError。status/errorCode 刻意不参与判定——「首跑被判 rejected、
 * 重放沿用那条旧行」是合法场景，把状态算进身份会把它误判成碰撞。
 */
export async function insertAttempt(record: SearchAttemptRecord): Promise<boolean> {
  const db = await requireAgentDb('insertAttempt');
  const now = Date.now();
  const result = await db.execute(
    `INSERT INTO agent_search_attempts
       (action_id, research_session_id, turn_index, tool, query, query_fingerprint,
        target_refs, status, error_code, gap_fingerprint, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(action_id) DO NOTHING`,
    [
      record.actionId,
      record.researchSessionId,
      record.turnIndex,
      record.tool,
      record.query,
      record.queryFingerprint,
      JSON.stringify(record.targetRefs),
      record.status,
      record.errorCode ?? null,
      record.gapFingerprint ?? null,
      now,
      now,
    ],
  );
  if (result.rowsAffected > 0) return true;

  const rows = await db.select<Array<{
    research_session_id: string;
    turn_index: number;
    tool: string;
  }>>(
    'SELECT research_session_id, turn_index, tool FROM agent_search_attempts WHERE action_id = ?',
    [record.actionId],
  );
  const row = rows[0];
  if (!row) {
    // 理论不可达：ON CONFLICT 没插进去就必然存在同 action_id 的行。不静默返回 false——
    // 那等于把「预算没扣、执行也不会跑」当成正常重放上报。
    throw new Error(`insertAttempt: action_id ${record.actionId} 未插入却也查不到既有行`);
  }
  if (
    row.research_session_id !== record.researchSessionId
    || row.turn_index !== record.turnIndex
    || row.tool !== record.tool
  ) {
    throw new ActionIdCollisionError(record.actionId, {
      existing: {
        researchSessionId: row.research_session_id,
        turnIndex: row.turn_index,
        tool: row.tool,
      },
      incoming: {
        researchSessionId: record.researchSessionId,
        turnIndex: record.turnIndex,
        tool: record.tool,
      },
    });
  }
  return false;
}

/**
 * running → 终态；WHERE 守卫防止已终态的 attempt 被二次覆盖（同守 setSessionStatusV2 口径）。
 *
 * B2-a：WHERE 额外加 research_session_id 谓词。action_id 是 32 位 FNV 哈希，跨会话碰撞概率
 * 非零；没有这道谓词时一次碰撞就能让 B 会话的 settle 改写 A 会话的行（"改写他人会话行"是
 * 本轮止血里危害最大的一种串号，故这一刀必须堵在 UPDATE 上，而不只是读侧过滤）。
 */
export async function settleAttempt(
  researchSessionId: string,
  actionId: string,
  status: Exclude<SearchAttemptStatus, 'running'>,
  errorCode?: string,
  rawResult?: unknown,
): Promise<boolean> {
  const db = await requireAgentDb('settleAttempt');
  const result = await db.execute(
    `UPDATE agent_search_attempts
        SET status = ?, error_code = ?, raw_result = ?, updated_at = ?
      WHERE action_id = ? AND research_session_id = ? AND status = 'running'`,
    [
      status,
      errorCode ?? null,
      rawResult === undefined ? null : JSON.stringify(rawResult),
      Date.now(),
      actionId,
      researchSessionId,
    ],
  );
  return result.rowsAffected > 0;
}

export async function attemptById(
  researchSessionId: string,
  actionId: string,
): Promise<SearchAttemptRecord | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<AttemptRow[]>(
      `SELECT action_id, research_session_id, turn_index, tool, query, query_fingerprint,
              target_refs, status, error_code, gap_fingerprint
         FROM agent_search_attempts WHERE action_id = ? AND research_session_id = ?`,
      [actionId, researchSessionId],
    );
    return rows[0] ? rowToAttempt(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] attemptById 失败:', e);
    return null;
  }
}

export async function rawResultOf(
  researchSessionId: string,
  actionId: string,
): Promise<unknown | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<Array<{ raw_result: string | null }>>(
      'SELECT raw_result FROM agent_search_attempts WHERE action_id = ? AND research_session_id = ?',
      [actionId, researchSessionId],
    );
    return rows[0] ? safeParse<unknown>(rows[0].raw_result, null) : null;
  } catch (e) {
    console.warn('[agentV2] rawResultOf 失败:', e);
    return null;
  }
}

/**
 * BEV-373：read_page 判重的定点查询——同会话内已成功读取（status='completed'）过同一
 * canonical URL 的 attempt。查不到（含 rejected/failed/empty/running）都算「没读过」，
 * 让模型能对同一 URL 重试——只有真正拿到过段落的一次 attempt 才值得复用。
 */
export async function completedReadPageAttemptByUrl(
  researchSessionId: string,
  canonicalUrl: string,
): Promise<SearchAttemptRecord | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<AttemptRow[]>(
      `SELECT action_id, research_session_id, turn_index, tool, query, query_fingerprint,
              target_refs, status, error_code, gap_fingerprint
         FROM agent_search_attempts
        WHERE research_session_id = ? AND tool = 'read_page' AND query_fingerprint = ? AND status = 'completed'
        ORDER BY created_at ASC LIMIT 1`,
      [researchSessionId, canonicalUrl],
    );
    return rows[0] ? rowToAttempt(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] completedReadPageAttemptByUrl 失败:', e);
    return null;
  }
}

// ── 候选证据别名登记 ──────────────────────────────────────────────────────

interface CandidateRow {
  candidate_ref: string;
  action_id: string;
  research_session_id: string;
  source_type: 'book' | 'web';
  citable: number;
  result_id: string | null;
  snippet: string;
  source_facts: string;
  alias_ordinal: number;
  /** BEV-378：'search'|'read_page'|NULL——存量行为 NULL，读出 undefined 按 'search' 语义处理 */
  origin: string | null;
  /** P0-3B：AI 生成的上下文注释，NULL=旧候选/无注释/web 候选，见 registry.ts SearchCandidateRecord.contextNote */
  context_note: string | null;
}

const CANDIDATE_COLUMNS = `candidate_ref, action_id, research_session_id, source_type, citable,
       result_id, snippet, source_facts, alias_ordinal, origin, context_note`;

function rowToCandidate(row: CandidateRow): SearchCandidateRecord {
  return {
    candidateRef: row.candidate_ref,
    actionId: row.action_id,
    researchSessionId: row.research_session_id,
    sourceType: row.source_type,
    citable: row.citable === 1,
    resultId: row.result_id ?? undefined,
    snippet: row.snippet,
    sourceFacts: safeParse<Record<string, unknown>>(row.source_facts, {}),
    aliasOrdinal: row.alias_ordinal,
    origin: row.origin === 'search' || row.origin === 'read_page' ? row.origin : undefined,
    contextNote: row.context_note ?? undefined,
  };
}

export async function candidateByRef(
  researchSessionId: string,
  candidateRef: string,
): Promise<SearchCandidateRecord | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<CandidateRow[]>(
      `SELECT ${CANDIDATE_COLUMNS} FROM agent_search_candidates
        WHERE candidate_ref = ? AND research_session_id = ?`,
      [candidateRef, researchSessionId],
    );
    return rows[0] ? rowToCandidate(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] candidateByRef 失败:', e);
    return null;
  }
}

/**
 * 别名 → 候选。查询异常一律上抛，不吞：唯一调用方是引用晋升（research/citationPromotion.ts），
 * 那里把 null 解释成「模型引用了不存在的别名」并丢弃这条引用——DB 抖一下就会静默交付一份
 * 无角标答案，还查不出原因。抛出去让 agentRun 落可重试失败，是比无声降级更诚实的收口。
 */
export async function candidateByAlias(
  researchSessionId: string,
  aliasOrdinal: number,
): Promise<SearchCandidateRecord | null> {
  const db = await agentDb();
  if (!db) return null;
  const rows = await db.select<CandidateRow[]>(
    `SELECT ${CANDIDATE_COLUMNS} FROM agent_search_candidates
      WHERE research_session_id = ? AND alias_ordinal = ?`,
    [researchSessionId, aliasOrdinal],
  );
  return rows[0] ? rowToCandidate(rows[0]) : null;
}

/**
 * BEV-376：Repair v2 的 allowlist 来源——同会话内全部 citable=true 的候选（不问是否已
 * 被引用/晋升）。Repair 只允许从"研究环真的检索到过、且获得引用资格"的材料里补引用，
 * 不能凭空造一个新别名；未获资格（citable=false，如无 CFI 的书内候选——BEV-378 起 web
 * 摘要恒 citable=true，不会再因"未读原文"落在这一档）的候选不进 allowlist。
 */
export async function citableCandidatesForSession(
  researchSessionId: string,
): Promise<SearchCandidateRecord[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<CandidateRow[]>(
      `SELECT ${CANDIDATE_COLUMNS} FROM agent_search_candidates
        WHERE research_session_id = ? AND citable = 1 ORDER BY alias_ordinal ASC`,
      [researchSessionId],
    );
    return rows.map(rowToCandidate);
  } catch (e) {
    console.warn('[agentV2] citableCandidatesForSession 失败:', e);
    return [];
  }
}

export async function candidatesByAction(
  researchSessionId: string,
  actionId: string,
): Promise<SearchCandidateRecord[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<CandidateRow[]>(
      `SELECT ${CANDIDATE_COLUMNS} FROM agent_search_candidates
        WHERE action_id = ? AND research_session_id = ? ORDER BY alias_ordinal ASC`,
      [actionId, researchSessionId],
    );
    return rows.map(rowToCandidate);
  } catch (e) {
    console.warn('[agentV2] candidatesByAction 失败:', e);
    return [];
  }
}

/**
 * alias 分配的实现取舍（评审已知的两条路都不理想，选相对最稳的一条）：
 *  - 「先占位插入再回填 alias_ordinal」需要一个哨兵值站住 UNIQUE(session, alias_ordinal)，
 *    多一次 UPDATE、且哨兵值本身要占一个真实 ordinal，反而更复杂；
 *  - 真正的显式事务（BEGIN IMMEDIATE...COMMIT）在 tauri-plugin-sql 的连接池模型下
 *    不保证同一逻辑事务落在同一物理连接上（v13_v20.ts 的 v19 注释已踩过这个坑）；
 *  - 故取「重试式插入」：SELECT MAX+1 → INSERT，撞 UNIQUE(session, alias_ordinal) 就重取
 *    MAX 再插，有限次退避重试。candidate_ref 是稳定业务键，重放先查一次直接短路，
 *    真正进入重试循环的只有并发首次登记这一种情况。
 */
export async function registerCandidate(
  record: Omit<SearchCandidateRecord, 'aliasOrdinal'>,
): Promise<SearchCandidateRecord> {
  const db = await requireAgentDb('registerCandidate');

  // 幂等重放：candidate_ref 已登记过，直接回原 alias，不重新分配（跨恢复稳定）
  const existing = await candidateByRef(record.researchSessionId, record.candidateRef);
  if (existing) return existing;

  const MAX_ATTEMPTS = 5;
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rows = await db.select<Array<{ next: number }>>(
      `SELECT COALESCE(MAX(alias_ordinal), 0) + 1 AS next
         FROM agent_search_candidates WHERE research_session_id = ?`,
      [record.researchSessionId],
    );
    const next = rows[0]?.next ?? 1;
    try {
      await db.execute(
        `INSERT INTO agent_search_candidates
           (candidate_ref, action_id, research_session_id, source_type, citable, result_id,
            snippet, source_facts, alias_ordinal, created_at, origin, context_note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(candidate_ref) DO NOTHING`,
        [
          record.candidateRef,
          record.actionId,
          record.researchSessionId,
          record.sourceType,
          record.citable ? 1 : 0,
          record.resultId ?? null,
          record.snippet,
          JSON.stringify(record.sourceFacts),
          next,
          Date.now(),
          record.origin ?? null,
          record.contextNote ?? null,
        ],
      );
      const after = await candidateByRef(record.researchSessionId, record.candidateRef);
      if (after) return after;
      // B2-b：scoped 查询查不到，先做一次**无谓词**回查——candidate_ref 同样是 32 位 FNV
      // 派生，这个 ref 可能已被别的会话占用（ON CONFLICT(candidate_ref) 静默吞掉了本次
      // 插入）。命中且会话不同即碰撞，显式抛错，不让别名指向他会话的材料。
      const collided = await db.select<Array<{ research_session_id: string }>>(
        'SELECT research_session_id FROM agent_search_candidates WHERE candidate_ref = ?',
        [record.candidateRef],
      );
      const owner = collided[0]?.research_session_id;
      if (owner && owner !== record.researchSessionId) {
        throw new CandidateRefCollisionError(record.candidateRef, {
          existingSessionId: owner,
          incomingSessionId: record.researchSessionId,
        });
      }
      // ON CONFLICT(candidate_ref) 没触发（这个 ref 本就不存在）却也没查到行——
      // 说明真正撞车的是 UNIQUE(session, alias_ordinal)，但这条路径下 SQLite 会直接抛错，
      // 走不到这里；留这个分支只是防御性收尾，不静默吞掉异常。
      throw new Error(`registerCandidate: insert 后未查到候选 ${record.candidateRef}`);
    } catch (e) {
      // 碰撞不是"并发抢 alias"那类可重试的失败：重试多少次这个 ref 都还是别人的，直接上抛
      if (e instanceof CandidateRefCollisionError) throw e;
      lastError = e;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`registerCandidate: alias 分配重试耗尽 (${record.candidateRef})`);
}

/** upgradeCandidateSnapshot 允许改写的三列：快照本身，不含身份与别名 */
export interface CandidateSnapshotUpgrade {
  snippet: string;
  sourceFacts: Record<string, unknown>;
  origin?: 'search' | 'read_page';
}

/**
 * 快照升级：同一材料先被搜索摘要登记（origin='search'）、随后被读页展开原文时，把候选行的
 * 快照换成原文。candidate_ref 是 (会话, resultId) 派生的稳定业务键，这种情况下走
 * registerCandidate 只会命中幂等短路原样返回旧行，抓到的全文被丢弃。
 *
 * 只改 snippet / source_facts / origin 三列，alias_ordinal 与 action_id 一律不动：alias 是
 * 模型引用与作答渲染的唯一钥匙，编号一漂，模型已经写下的 src_N 就指向别的材料了；action_id
 * 留在首次登记它的那次动作上（预算按 attempt 计，读页那次调用自己已认领过一条 attempt）。
 *
 * 不回写 agent_evidence：晋升只发生在出口（引用即晋升），工具阶段这条候选不可能已有晋升
 * 记录，所以「evidence.payload 还留着旧摘要」的情况在本方法的调用时机下不存在。
 *
 * 行不存在返回 null（调用方据此回落到 registerCandidate），不抛错——首次读一个新 URL 本来
 * 就没有候选行可升级。
 */
export async function upgradeCandidateSnapshot(
  researchSessionId: string,
  candidateRef: string,
  snapshot: CandidateSnapshotUpgrade,
): Promise<SearchCandidateRecord | null> {
  const db = await requireAgentDb('upgradeCandidateSnapshot');
  const result = await db.execute(
    `UPDATE agent_search_candidates
        SET snippet = ?, source_facts = ?, origin = ?
      WHERE candidate_ref = ? AND research_session_id = ?`,
    [
      snapshot.snippet,
      JSON.stringify(snapshot.sourceFacts),
      snapshot.origin ?? null,
      candidateRef,
      researchSessionId,
    ],
  );
  if (result.rowsAffected === 0) return null;
  return candidateByRef(researchSessionId, candidateRef);
}

// ── 预算派生 ──────────────────────────────────────────────────────────────

/**
 * elapsedMs 之外全部现算：spentSearchCalls/spentPageReads 数 agent_search_attempts 里
 * 非 rejected 的行，turnCount 取 agent_research_transcript 的 MAX(turn_index)+1。
 * 不落独立计数表——计数表本身就是又一份要保持同步的状态，COUNT 现算才是唯一真值。
 *
 * P0-4b（BEV-368 §8.5「批次预算」）：spentSearchCalls 排除 coverage 会话 turn 0 的结构
 * bootstrap（loopDriver.ts run() 按 coverageTargets.slice(0,3) 发起的空 query search_books，
 * 恒在 turn 0）——bootstrap 独立计量，不占模型自主补搜的预算。「coverage 会话的 turn 0」
 * 是可靠判据而非近似：run() 只在 turn 0 播种 bootstrap 调用，coverage 会话的 turn 0 不会
 * 混入其它 search_books/search_web 调用（非 coverage 会话的 turn 0 首批检索则正常计入，
 * 那是模型自己发起的检索，不是系统 bootstrap）。选用「session 关联 + turn_index 过滤」
 * 而非新增标记列：无需 schema 迁移、无需改 SearchAttemptRecord 形状/8+ 处写入点，判据本身
 * 又已经是稳定事实，是本次改动里最小的实现。
 */
export async function deriveBudgetState(researchSessionId: string): Promise<ResearchBudgetState> {
  const db = await requireAgentDb('deriveBudgetState');
  const sessionRows = await db.select<Array<{
    budget_limits: string | null;
    elapsed_ms: number | null;
    contract: string | null;
  }>>(
    'SELECT budget_limits, elapsed_ms, contract FROM agent_research_sessions WHERE research_session_id = ?',
    [researchSessionId],
  );
  const sessionRow = sessionRows[0];
  const limits = sessionRow
    ? safeParse<ResearchBudgetLimits | null>(sessionRow.budget_limits, null)
    : null;
  if (!sessionRow || !limits) {
    throw new Error(`deriveBudgetState: 找不到 v2 研究会话 ${researchSessionId}`);
  }
  const contract = safeParse<{ evidenceGoal?: string } | null>(sessionRow.contract, null);
  const isCoverageSession = contract?.evidenceGoal === 'coverage' ? 1 : 0;

  const searchRows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM agent_search_attempts
      WHERE research_session_id = ? AND tool IN ('search_books', 'search_web') AND status != 'rejected'
        AND NOT (tool = 'search_books' AND turn_index = 0 AND ? = 1)`,
    [researchSessionId, isCoverageSession],
  );
  const pageRows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM agent_search_attempts
      WHERE research_session_id = ? AND tool = 'read_page' AND status != 'rejected'`,
    [researchSessionId],
  );
  const turnRows = await db.select<Array<{ maxTurn: number | null }>>(
    'SELECT MAX(turn_index) AS maxTurn FROM agent_research_transcript WHERE research_session_id = ?',
    [researchSessionId],
  );

  return {
    limits,
    spentSearchCalls: searchRows[0]?.n ?? 0,
    spentPageReads: pageRows[0]?.n ?? 0,
    turnCount: turnRows[0]?.maxTurn == null ? 0 : turnRows[0].maxTurn + 1,
    elapsedMs: sessionRow.elapsed_ms ?? 0,
  };
}
