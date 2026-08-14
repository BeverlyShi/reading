/**
 * summary/maintenance.ts — 滚动摘要生产接线编排（P1-6）
 *
 * 定位：summarizer.ts 只负责「给定移出轮生成/应用补丁」的纯编排；本文件负责「什么时候该
 * 触发、该增量还是该重建、移出轮怎么切」——把 appEntry 的接线点收窄成一次函数调用。
 * 触发/回落/失效语义完全沿用 summarizer.ts 既有设计（shouldTriggerSummary/isSummaryStale/
 * updateRollingSummary/rebuildRollingSummary），本文件不重新设计。
 *
 * 降级底线：摘要维护绝不阻塞用户提问——调用方（appEntry）以 fire-and-forget 方式触发；
 * 本模块内部任何失败（模型/解析/校验/DB）都被捕获，返回 'failed'，绝不向上抛出。
 */

import { trimRecentTurns } from '../context/conversationMemory';
import type { ConversationTurn, MemoryScope, RollingSummary, SummaryPriorAnswer } from '../protocol';
import { TOKEN_BUDGET, clampText, estimateStateTokens, estimateTurnTokens } from '../tokens';
import { traceV2SummaryMaintenance, type SummaryMaintenanceTraceInfo } from '../traceAdapter';
import {
  saveRollingSummaryWithRetry,
  type SummarySaveOutcome,
  type SummaryVersionExpectation,
} from './casSave';
import type { ApplyPatchResult, SummaryPatchStats } from './patch';
import {
  computeChainedSourceHash,
  rebuildRollingSummary,
  shouldTriggerSummary,
  updateRollingSummary,
  type SummaryPatchGenerator,
} from './summarizer';

export type MaintenanceResult = 'updated' | 'rebuilt' | 'skipped' | 'failed';

export interface SummaryMaintenanceDeps {
  loadRecentTurns(conversationId: string, limit?: number): Promise<ConversationTurn[]>;
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null>;
  /** CAS 写回：expected 是本次修改所基于的那一版（null = 当时无行），不命中返回 'conflict' */
  saveRollingSummary(
    summary: RollingSummary,
    expected: SummaryVersionExpectation | null,
  ): Promise<SummarySaveOutcome>;
  /** 生成/校验失败时尽力标记 failed；summaryStore 若无对应行应为空操作，不抛错 */
  markSummaryFailed?(conversationId: string): Promise<void>;
  /**
   * 回查这批消息发出时的范围（§4.2），供新条目盖章。不给（或查不到）时新条目不带 scope，
   * 落进会话全局桶每轮必注入——摘要少一个标签只是啰嗦，不是失忆。
   */
  loadMessageScopes?(conversationId: string, messageIds: string[]): Promise<Map<string, MemoryScope>>;
  generate: SummaryPatchGenerator;
  /** 失败时带出原始错误（P1-4 降级信号）：仅用于记录失败详情，绝不能反过来影响本函数的降级路径 */
  onFailure?(error: unknown): void;
}

/**
 * 维护窗口条数：覆盖「逐字窗口（trimRecentTurns 按 TOKEN_BUDGET.recentMax 估算保留）」+
 * 「预留给移出段的余量」，避免 loadRecentTurns 默认条数截断掉本该纳入摘要覆盖范围的旧消息。
 * 与作答侧的读库条数（agentAnswerActor.RECENT_TURNS_LOAD_LIMIT）同为 60：两边看到同一段
 * 历史，逐字窗口挤出的那一段才恰好等于本函数要覆盖的那一段。经验值，非精确推导。
 */
const MAINTENANCE_LOAD_LIMIT = 60;

/**
 * A3-b：单次维护最多打几批（= 最多几次摘要模型调用）。
 * 挤出段一次积压太多时不追求「一轮补齐」——摘要允许滞后，余料留给下一轮：下一轮的
 * coveredThroughMessageId 切分逻辑会自然把它当成新的挤出段捡起来，不需要任何额外状态。
 */
const MAX_BATCHES_PER_RUN = 3;

/**
 * 单条挤出消息截断（A3-b）：超 summaryTurnMax 用 clampText 截断并带「…」标记。
 * 必须带标记——否则模型会把残段当全文去归纳，把「用户贴了整章然后问了一句」摘成
 * 「用户在讨论这章的开头」。未超限的原样返回（不产生无谓拷贝）。
 */
function clampTurn(turn: ConversationTurn): ConversationTurn {
  const clamped = clampText(turn.content, TOKEN_BUDGET.summaryTurnMax);
  return clamped.truncated ? { ...turn, content: clamped.text } : turn;
}

/**
 * 切连续批（A3-b）：逐条 clamp 后按 summaryInputMax 累加切分，保持原消息顺序、
 * 批间首尾相接无重叠。**返回全部批次，不截断**——每轮只推进 MAX_BATCHES_PER_RUN 批这件事
 * 由 takeBatches 决定，因为调用侧还需要知道「有没有余料」来决定落库状态（A3-e）。
 *
 * 批序 = 消息序，所以逐批 updateRollingSummary 时链式 hash 天然按序接链
 * （updateRollingSummary 按 prev.sourceHash 接链）。注意
 * `hash(hash(p, b1), b2) !== hash(p, b1 ∪ b2)`——这无害：A1-b 之后 hash 只是血统
 * 打点，失效判定走 status，没有任何地方拿它跟「一次性折入全量」的值比对。
 */
function splitBatches(turns: ConversationTurn[]): ConversationTurn[][] {
  const batches: ConversationTurn[][] = [];
  let current: ConversationTurn[] = [];
  let currentTokens = 0;
  for (const turn of turns) {
    const clamped = clampTurn(turn);
    const cost = estimateTurnTokens(clamped);
    // 单条已被 clamp 到远小于总预算，故「批内至少一条」恒成立，不会切出空批
    if (current.length > 0 && currentTokens + cost > TOKEN_BUDGET.summaryInputMax) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(clamped);
    currentTokens += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** 本轮实际要打的批 + 是否还有余料留给下一轮 */
function takeBatches(turns: ConversationTurn[]): {
  batches: ConversationTurn[][];
  hasLeftover: boolean;
} {
  const all = splitBatches(turns);
  return {
    batches: all.slice(0, MAX_BATCHES_PER_RUN),
    hasLeftover: all.length > MAX_BATCHES_PER_RUN,
  };
}

/**
 * 分轮重建的续跑起点（A3-e），返回 olderTurns 里从第几条接着重建；0 = 整段从头来。
 *
 * 为什么需要它：重建被 MAX_BATCHES_PER_RUN 截断时要保持 stale（尾段还没拿到 rebuild
 * 口径），于是下一轮仍走重建分支。而重建分支的批永远从 olderTurns 头部切——不记录进度的话
 * 「>3 批的重建」会每轮重做同样的头三批：尾段推不进、status 永远停在 stale、摘要永远不可
 * 注入，比它要修的「尾段丢 rebuild 口径」严重得多。
 *
 * 判据用链式 hash：能写出「stale + 游标落在 olderTurns 中间」这种行的只有本函数自己，
 * 且那一版的 sourceHash 恰好等于「olderTurns 到游标为止的前缀逐批接链」的值（重建首批
 * 传 chainFrom 接链、后续批本就接链，故整条前缀的链值可复算）。命中就从游标之后续跑；
 * 对不上说明前缀内容真的变了（用户在此期间编辑了前缀里的消息）——退回整段重来才是对的。
 */
function rebuildResumeIndex(existing: RollingSummary, olderTurns: ConversationTurn[]): number {
  const idx = olderTurns.findIndex(t => t.messageId === existing.coveredThroughMessageId);
  // 游标不在窗口内 / 就是最后一条（没有可续跑的尾段）→ 整段重建
  if (idx < 0 || idx >= olderTurns.length - 1) return 0;
  // 前缀的批边界与整段切分一致：splitBatches 从左贪心，且前缀正好断在某个批的末尾
  let hash: string | null = null;
  for (const batch of splitBatches(olderTurns.slice(0, idx + 1))) {
    hash = computeChainedSourceHash(hash, batch);
  }
  return hash === existing.sourceHash ? idx + 1 : 0;
}

async function markFailedBestEffort(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<void> {
  try {
    await deps.markSummaryFailed?.(conversationId);
  } catch (e) {
    console.warn('[agentV2] 摘要维护:标记 failed 状态失败:', e);
  }
}

/** 跨批累加 patch 命中/拒收计数（A3-d 遥测口径：一次维护 = 一条记录） */
function mergeStats(acc: SummaryPatchStats | null, next: SummaryPatchStats): SummaryPatchStats {
  if (!acc) return next;
  const fieldCounts = { ...acc.fieldCounts };
  for (const key of Object.keys(fieldCounts) as Array<keyof typeof fieldCounts>) {
    fieldCounts[key] += next.fieldCounts[key];
  }
  return {
    fieldCounts,
    rejectedByShape: acc.rejectedByShape + next.rejectedByShape,
    rejectedScopes: acc.rejectedScopes + next.rejectedScopes,
    rejectedByRef: acc.rejectedByRef + next.rejectedByRef,
    droppedByLimit: acc.droppedByLimit + next.droppedByLimit,
  };
}

/** stats → 打点字段（一批都没打成时不落这几项，避免与「全 0」混淆） */
function statsInfo(stats: SummaryPatchStats | null): Omit<SummaryMaintenanceTraceInfo, 'result'> {
  return stats
    ? {
      fieldCounts: stats.fieldCounts,
      rejectedByShape: stats.rejectedByShape,
      rejectedScopes: stats.rejectedScopes,
      rejectedByRef: stats.rejectedByRef,
      droppedByLimit: stats.droppedByLimit,
    }
    : {};
}

/** 跨批 stats 累加器：用对象而不是裸 let，让失败路径也能拿到已打成那几批的计数 */
interface StatsAccumulator {
  stats: SummaryPatchStats | null;
}

/**
 * 本轮的范围盖章器（§4.2）：把本轮各批消息的 id 拿去回查一次留痕，包成 scopeOf 交给 patch。
 * 回查失败一律降级为「不盖章」——所有新条目落进会话全局桶每轮必注入，绝不让一次读库失败
 * 变成摘要维护失败（多注入是啰嗦，摘要没更新才是失忆）。
 */
async function scopeStamperFor(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
  batches: ConversationTurn[][],
): Promise<((sourceMessageId: string) => MemoryScope | undefined) | undefined> {
  if (!deps.loadMessageScopes) return undefined;
  try {
    const ids = batches.flat().map(turn => turn.messageId);
    const scopes = await deps.loadMessageScopes(conversationId, ids);
    return scopes.size > 0 ? (id => scopes.get(id)) : undefined;
  } catch (e) {
    console.warn('[agentV2] 摘要维护:消息范围回查失败，本轮新条目一律进全局桶:', e);
    return undefined;
  }
}

/**
 * 串行叠加一组批次，返回最后一版摘要（不落库——落库与状态由调用方决定）。
 *
 * 重建与增量两条路径唯一的差别就是「首批用不用 rebuild 口径」，此外的分批串行、prev 逐批
 * 传递、stats 累加逐字相同，故收敛到这一个函数：
 *  · rebuildFirst 给出时，首批走 rebuildRollingSummary（重建提示词 + hash 重锚/接链），
 *    其余批一律增量叠加（内容已是同一段历史的续篇，不该再重锚一次）；
 *  · 不给时全部走增量。
 *
 * batches 必须非空（调用方已判过），故不存在「一批都没打成」的返回形态——首批直接取
 * batches[0] 参与运算，而不是循环完再判 summary 是否还是 null。
 */
async function applyBatches(params: {
  conversationId: string;
  prev: RollingSummary | null;
  batches: ConversationTurn[][];
  /** ref 真值校验域：恒为本轮全部待覆盖历史，不随批收窄 */
  refScope: ConversationTurn[];
  rebuildFirst?: { chainFrom: string | null };
  generate: SummaryPatchGenerator;
  /** 只为回查消息范围而带进来；模型调用仍走上面的 generate */
  deps: SummaryMaintenanceDeps;
  acc: StatsAccumulator;
}): Promise<RollingSummary> {
  const { conversationId, refScope, generate, acc } = params;
  // 范围盖章器在这里查一次、逐批复用：批是本函数自己切的，消息 id 就在手上，不必再翻一遍库
  const stamp = await scopeStamperFor(conversationId, params.deps, params.batches);
  const scoped = stamp ? { scopeOf: stamp } : {};
  const [firstBatch, ...restBatches] = params.batches;
  const first: ApplyPatchResult = params.rebuildFirst
    ? await rebuildRollingSummary({
      conversationId, prev: params.prev, coveredTurns: firstBatch, refScope,
      chainFrom: params.rebuildFirst.chainFrom, generate, ...scoped,
    })
    : await updateRollingSummary({
      conversationId, prev: params.prev, evictedTurns: firstBatch, coveredTurns: refScope,
      generate, ...scoped,
    });
  acc.stats = mergeStats(acc.stats, first.stats);

  let summary = first.summary;
  for (const batch of restBatches) {
    const applied = await updateRollingSummary({
      conversationId, prev: summary, evictedTurns: batch, coveredTurns: refScope, generate, ...scoped,
    });
    acc.stats = mergeStats(acc.stats, applied.stats);
    summary = applied.summary;
  }
  return summary;
}

/** 可信答案的身份键：trusted 写入方按 sourceTaskId 定位，老数据/模型补丁只有 messageRef */
function priorAnswerKey(answer: SummaryPriorAnswer): string {
  return answer.sourceTaskId ?? answer.messageRef;
}

/**
 * 冲突改挂（CAS 重放）：本轮的模型调用不可能重来，故「重放」不是重算，而是把已算好的这一版
 * 改挂到最新快照上。只处理两件事，其余字段（覆盖游标、链式 hash、state 其余集合）本就是本次
 * 归纳的产物，以本次为准：
 *  · priorAnswers 取并集——并发的整行写入方只有 trustedPriorAnswer，它只往这个集合里追加/
 *    替换可信答案；不并回来就等于用旧快照把刚落库的可信答案抹掉，正是 CAS 要挡的事。
 *  · stale 粘滞——期间有人把行标 stale（用户编辑了已被覆盖的消息），说明本次归纳的输入已经
 *    过时；写回 current 等于把失效信号吞掉，下一轮就不再走重建了。
 *
 * 并回来的可信答案不再过 trimState（那是 patch.ts 的内部环节）：至多多出并发那几条，下一轮
 * 维护会重新裁剪，比丢失可信记忆划算。
 */
function rebaseOnto(computed: RollingSummary, latest: RollingSummary | null): RollingSummary {
  if (!latest) return computed;
  const known = new Set(computed.state.priorAnswers.map(priorAnswerKey));
  const missing = latest.state.priorAnswers.filter(a => !known.has(priorAnswerKey(a)));
  return {
    ...computed,
    version: latest.version + 1,
    status: latest.status === 'stale' ? 'stale' : computed.status,
    state: missing.length === 0
      ? computed.state
      : { ...computed.state, priorAnswers: [...computed.state.priorAnswers, ...missing] },
  };
}

/**
 * 落库本轮结果：首轮按维护开始时读到的 existing 做 CAS，冲突则重载 + 改挂重试（rebaseOnto）。
 * 重试耗尽就放弃本轮——摘要允许滞后，且覆盖游标没推进，下一轮会把同一段历史重新捡起来；
 * 强行写回去才是真损失（把并发写入方的整行冲掉）。
 */
async function persistSummary(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
  base: RollingSummary | null,
  toSave: RollingSummary,
): Promise<SummarySaveOutcome> {
  const outcome = await saveRollingSummaryWithRetry({
    store: deps,
    conversationId,
    base,
    // attempt=0 时 latest 恒为 base，本次归纳本来就基于它，无需改挂
    replay: (latest, attempt) => (attempt === 0 ? toSave : rebaseOnto(toSave, latest)),
  });
  if (outcome === 'conflict') {
    console.warn('[agentV2] 滚动摘要写回持续冲突，放弃本轮维护:', conversationId);
  }
  return outcome;
}

/** onFailure 自身绝不能把失败路径炸出去——空吞，不影响 'failed' 的返回 */
function notifyFailureBestEffort(deps: SummaryMaintenanceDeps, error: unknown): void {
  try {
    deps.onFailure?.(error);
  } catch (e) {
    console.warn('[agentV2] 摘要维护:onFailure 回调自身抛错:', e);
  }
}

/**
 * 单次维护的核心决策：
 *  1. 已有摘要且 status === 'stale' → 保状态重建，优先级高于触发阈值判断——
 *     已覆盖内容变了，继续按旧摘要增量打补丁只会在错误的基础上叠加。
 *  2. 否则近期原文超阈值 → 切出新移出段，增量打补丁。
 *  3. 都不满足 → 'skipped'。
 *
 * 失效判定的唯一通道是 status（P0-2）：写侧编辑消息（conversationStore 落 UPDATE
 * ... status='stale'）与读侧 schema 降级（summaryStore 把旧 schema 行读成 stale）
 * 两条路都汇到这里。此前用 sourceHash 比对「已覆盖段」当判据——但摘要覆盖范围随会话
 * 增长只增不减，早期已覆盖的原文迟早滑出 60 条加载窗口，比对必然对不上，长会话约 30 轮
 * 后每轮都被误判 stale 退化成重建（且旧实现 prev=null，等于每轮清空长期记忆）。
 * hash 现在只做链式血统打点，不参与判定。
 *
 * 移出轮口径：与 conversationMemory.trimRecentTurns 的保留逻辑呈镜像——它从最新往回按
 * TOKEN_BUDGET.recentMax 保留逐字窗口；本函数把「保不住」的最旧段作为待覆盖历史
 * （olderTurns），已有摘要时再按 coveredThroughMessageId 从中切出「新移出段」
 * （增量路径的 evictedTurns）。
 *
 * 输入规模治理（A3-b）：两条路径喂给模型前都先逐条 clampTurn、再按 summaryInputMax
 * 切成连续批（splitBatches），每轮最多 MAX_BATCHES_PER_RUN 批串行叠加，余料留下一轮。
 *
 * 并发写回（阶段 0-9）：落库走 expected version/status 的 CAS（persistSummary）。维护进行中
 * 用户编辑消息（写侧置 stale）或可信答案落库（trustedPriorAnswer 整行写）都会让本次写回
 * 冲突，重载改挂后重试；改挂规则见 rebaseOnto。
 */
async function runMaintenance(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<MaintenanceResult> {
  // 各出口统一打点（A3-d）：skipped/failed 同样要打——「摘要一直没更新」这类问题的
  // 第一手证据恰恰是一串 skipped，缺了它只能靠猜。
  const done = (
    result: MaintenanceResult,
    info: Omit<SummaryMaintenanceTraceInfo, 'result'> = {},
  ): MaintenanceResult => {
    traceV2SummaryMaintenance(conversationId, { result, ...info });
    return result;
  };

  const [allTurns, existing] = await Promise.all([
    deps.loadRecentTurns(conversationId, MAINTENANCE_LOAD_LIMIT),
    deps.loadRollingSummary(conversationId),
  ]);
  if (allTurns.length === 0) return done('skipped', { batches: 0 });

  const kept = trimRecentTurns(allTurns, TOKEN_BUDGET.recentMax);
  const keptIds = new Set(kept.map(t => t.messageId));
  // 已加载消息中「保不住」的最旧段——摘要该覆盖的全部历史（受限于本次加载窗口）
  const olderTurns = allTurns.filter(t => !keptIds.has(t.messageId));

  // 新移出段切分：从上一版覆盖游标之后开始，游标本身及之前的都已归纳进 existing。
  let evictedTurns = olderTurns;
  if (existing) {
    const idx = olderTurns.findIndex(t => t.messageId === existing.coveredThroughMessageId);
    if (idx >= 0) {
      evictedTurns = olderTurns.slice(idx + 1);
    } else if (kept.some(t => t.messageId === existing.coveredThroughMessageId)) {
      // 游标落在逐字窗口内：摘要声称覆盖到了一条「还没被挤出去」的消息（异常数据，
      // 正常路径不可能出现）。此时 olderTurns 已全部被覆盖过，没有新移出段——按空处理，
      // 宁可这轮不更新，也不能把已覆盖的历史再喂一遍造成重复归纳。
      evictedTurns = [];
    }
    // 都没找到：游标已滑出本次 60 条加载窗口（正常长会话的常态）——窗口内的全部待覆盖
    // 历史都视为新移出段。可能与上一版有重叠，但 applySummaryPatch 各字段都按内容去重。
  }

  if (existing && existing.status === 'stale') {
    // 重建需要真实原文来重新对齐；窗口内没有任何待覆盖历史时无从对齐，跳过等下一轮。
    if (olderTurns.length === 0) return done('skipped', { batches: 0 });
    const resumeFrom = rebuildResumeIndex(existing, olderTurns);
    const { batches, hasLeftover } = takeBatches(olderTurns.slice(resumeFrom));
    if (batches.length === 0) return done('skipped', { batches: 0 });
    const acc: StatsAccumulator = { stats: null };
    try {
      const summary = await applyBatches({
        conversationId,
        prev: existing,
        batches,
        // 校验域恒为 olderTurns 全量：批只决定「模型看得到哪段原文」，不该顺带收窄
        // 「模型允许引用哪些消息」（A3-e）。
        refScope: olderTurns,
        // 续跑轮不重锚 hash（见 rebuildResumeIndex），整段重建才在当前窗口重锚
        rebuildFirst: { chainFrom: resumeFrom > 0 ? existing.sourceHash : null },
        generate: deps.generate,
        deps,
        acc,
      });
      // 有余料就保持 stale（A3-e）：MAX_BATCHES_PER_RUN 截断掉的尾段还没按 rebuild 口径
      // 重新对齐过，此时写回 current 等于宣称「已全部重建完」——下一轮就只走增量，那段
      // 永远拿不到重建。保持 stale 让下一轮继续从 rebuild 路径捡起来。
      const saved = await persistSummary(
        conversationId, deps, existing,
        hasLeftover ? { ...summary, status: 'stale' } : summary,
      );
      if (saved === 'conflict') return done('skipped', { batches: batches.length });
      return done('rebuilt', {
        batches: batches.length,
        ...statsInfo(acc.stats),
        stateTokens: estimateStateTokens(summary.state),
      });
    } catch (e) {
      console.warn('[agentV2] 滚动摘要重建失败，按 failed 降级:', e);
      notifyFailureBestEffort(deps, e);
      await markFailedBestEffort(conversationId, deps);
      return done('failed', statsInfo(acc.stats));
    }
  }

  if (!shouldTriggerSummary(allTurns)) return done('skipped', { batches: 0 });
  if (evictedTurns.length === 0) return done('skipped', { batches: 0 });

  // 分批串行叠加（A3-b）：prev 只在内存里逐批传递，**全部成功后才单次原子写库**——
  // 任一批失败整次算 'failed'，库里保持维护前的原值，不留半截摘要（半截摘要的
  // coveredThroughMessageId 会让下一轮以为前面几批已归纳完，中间那段永久丢失）。
  // 代价是 version 一次跳 N（N=批数）：版本号只用于比较新旧，不连续可接受。
  const { batches } = takeBatches(evictedTurns);
  if (batches.length === 0) return done('skipped', { batches: 0 });
  const acc: StatsAccumulator = { stats: null };
  try {
    const summary = await applyBatches({
      conversationId,
      prev: existing,
      batches,
      refScope: olderTurns,
      generate: deps.generate,
      deps,
      acc,
    });
    if (await persistSummary(conversationId, deps, existing, summary) === 'conflict') {
      return done('skipped', { batches: batches.length });
    }
    return done('updated', {
      batches: batches.length,
      ...statsInfo(acc.stats),
      stateTokens: estimateStateTokens(summary.state),
    });
  } catch (e) {
    console.warn('[agentV2] 滚动摘要增量更新失败，按 failed 降级:', e);
    notifyFailureBestEffort(deps, e);
    await markFailedBestEffort(conversationId, deps);
    return done('failed', statsInfo(acc.stats));
  }
}

/** 同会话进行中的维护任务，去重用——键为 conversationId */
const inFlight = new Map<string, Promise<MaintenanceResult>>();

/**
 * 维护滚动摘要（增量打补丁或全量重建），供 appEntry 在成功交付后 fire-and-forget 调用。
 * 同一 conversationId 已有维护在跑时直接返回 'skipped'（摘要允许滞后，下轮再触发）。
 * 绝不抛出：任何内部失败都已捕获，最终以 'failed' 反映。
 */
export async function maintainRollingSummary(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<MaintenanceResult> {
  if (inFlight.has(conversationId)) return 'skipped';
  const run = runMaintenance(conversationId, deps).catch((e) => {
    console.warn('[agentV2] 滚动摘要维护异常:', e);
    notifyFailureBestEffort(deps, e);
    return 'failed' as const;
  });
  inFlight.set(conversationId, run);
  try {
    return await run;
  } finally {
    inFlight.delete(conversationId);
  }
}
