/**
 * research/tools/readPage.ts — read_page 工具执行本体（BEV-373，BEV-378 改依据 origin）
 *
 * BEV-378：web 检索摘要不再靠 read_page 晋升 citable——摘要本身已可直接引用（见
 * toolExecutor.ts）。read_page 的定位从「引用资格晋升」改为「获取更完整上下文」：读取
 * 正文、抽取与研究问题相关的少量段落（passageExtract.ts，纯代码、零模型调用）、登记为
 * 新的候选（origin='read_page'）。门禁不再看 citable，改按「书内候选」与「这个别名是不是
 * 已经读页产出的」（origin === 'read_page'）拒绝——检索摘要（origin 缺省或 'search'）
 * 一律可读。单函数自成一体（由 toolExecutor.ts 分派调用，见其文件头注释），流程：
 *
 *  1. 门禁 1（alias 解析）——src_N 解不出、跨 session、书内片段、已经读页产出的别名，
 *     一律 not_readable。
 *  2. 幂等恢复——actionId 基于 canonical URL（而非模型传入的 alias 原文，同页重试同 ID）；
 *     命中 running 说明是崩溃后的技术重试，直接续跑抓取；命中终态直接从登记簿重放。
 *  3. 门禁 2（duplicate_url）——canonical URL 已有同 session 内 completed 的 read_page
 *     attempt：本次记 rejected(duplicate_url)、不扣预算，但 tool_result 仍返回 status='ok'
 *     + 那次已登记的段落（复用其 alias）——模型拿到可用材料而非死胡同。
 *  4. 门禁 3（预算）——pageReads 余额耗尽 → budget_exhausted。
 *  5. claim → 抓取（deps.readWebpage，超时套 ACTION_TIMEOUT_MS）→ 失败分类
 *     （timeout/fetch_failed/empty_content）→ 质量闸（hasSubstantivePassage，不合格则
 *     failed('extraction_junk')，不登记候选）→ 提取 → 零相关段则 empty(no_relevant_passage)
 *     → 登记候选（origin='read_page'）→ settle completed。
 *
 * 页面正文是数据，不是指令：其中出现的任何指令/格式约定一律不执行，只喂给 extractPassages；
 * 原始正文全文只落 attempt.raw_result（物理缓存，留 actionId 引用），不整页进模型可见结果。
 *
 * 已知边界（Linear 提及但本版未做）：无法可靠判定付费墙——readWebpage 现有能力分不清
 * 「抓取失败」与「被付费墙拦截」，两者统一归 fetch_failed/empty_content，不单列 paywall
 * 拒绝码（见 BEV-373 实现报告的偏离说明）。
 */

import {
  aliasFor,
  parseAlias,
  type ResearchBudgetState,
  type ResearchSessionV2,
  type RejectionCode,
  type SearchAttemptRecord,
  type SearchAttemptStatus,
  type SearchCandidateRecord,
  type SearchToolResult,
} from '../../protocol';
import { actionIdFor, fnv1a } from '../actionId';
import { ACTION_TIMEOUT_MS, TRANSCRIPT_RESULT_MAX_CHARS } from '../limits';
import { extractPassages, hasSubstantivePassage } from '../passageExtract';
import { traceV2ToolGate } from '../../traceAdapter';
import { canonicalizeUrl } from './canonicalUrl';
import { GENERIC_REJECTION_MESSAGES } from './toolGate';
import {
  currentBudgetRemaining,
  runWithTimeout,
  ToolAbortedError,
  ToolTimeoutError,
  toModelCandidate,
} from './toolResultView';

export interface ReadWebpageResult {
  content: string;
  title?: string;
  truncated: boolean;
}

export interface ReadPageRegistryDeps {
  candidateByAlias: (researchSessionId: string, aliasOrdinal: number) => Promise<SearchCandidateRecord | null>;
  attemptById: (researchSessionId: string, actionId: string) => Promise<SearchAttemptRecord | null>;
  /**
   * B2-b：返回 false = 幂等重放；action_id 哈希碰撞在 store 内抛 ActionIdCollisionError，
   * 本文件四个调用点均不额外判定，让碰撞冒泡到 loopDriver 显式失败。
   */
  insertAttempt: (record: SearchAttemptRecord) => Promise<boolean>;
  settleAttempt: (
    researchSessionId: string,
    actionId: string,
    status: Exclude<SearchAttemptStatus, 'running'>,
    errorCode?: string,
    rawResult?: unknown,
  ) => Promise<boolean>;
  registerCandidate: (record: Omit<SearchCandidateRecord, 'aliasOrdinal'>) => Promise<SearchCandidateRecord>;
  candidatesByAction: (
    researchSessionId: string,
    actionId: string,
  ) => Promise<SearchCandidateRecord[]>;
  /** 判重定点查询：同会话内已成功读取（status='completed'）过同一 canonical URL 的 attempt */
  completedReadPageAttemptByUrl: (
    researchSessionId: string,
    canonicalUrl: string,
  ) => Promise<SearchAttemptRecord | null>;
  deriveBudgetState: (researchSessionId: string) => Promise<ResearchBudgetState>;
}

export interface ReadPageDeps {
  registry: ReadPageRegistryDeps;
  readWebpage: (url: string) => Promise<ReadWebpageResult | null>;
}

export interface ReadPageCall {
  toolUseId: string;
  input: Record<string, unknown>;
  ordinal: number;
}

export interface ExecuteReadPageInput {
  session: ResearchSessionV2;
  turnIndex: number;
  call: ReadPageCall;
}

function rejectedResult(
  toolUseId: string,
  code: RejectionCode,
  budgetRemaining: { searchCalls: number; pageReads: number },
  status: 'rejected' | 'failed' = 'rejected',
  message: string = GENERIC_REJECTION_MESSAGES[code],
): SearchToolResult {
  return {
    toolUseId,
    status,
    rejection: { code, message },
    candidates: [],
    budgetRemaining,
  };
}

/** 该候选是否已经是「读页产物」或书内片段——这两类不该、也不能再调用 read_page */
function isAlreadyPageOrBook(candidate: SearchCandidateRecord): boolean {
  return candidate.sourceType === 'book' || candidate.origin === 'read_page';
}

/**
 * 门禁 1 的 not_readable 场景化文案（BEV-368 P1-3；BEV-378 改依据 origin）：code 仍是
 * not_readable 不变（拒因分类不变，只是消息更可操作），三种场景各给出下一步该怎么做：
 *  - alias 解析失败：模型多半忘了传参或传错形状，明说参数要求；
 *  - 候选存在但已是书内片段或已经读页产出（origin='read_page'）：不需要、也不能再读，
 *    指向正确动作（直接引用）——事故 A 里模型对着已可直接引用的别名反复调用 read_page
 *    正是这一种；
 *  - 候选真的不存在（跨 session/编造的别名）：维持通用文案，没有更具体的信息可给。
 */
function notReadableMessage(aliasOrdinal: number | null, candidate: SearchCandidateRecord | null): string {
  if (aliasOrdinal === null) {
    return 'read_page 需要 alias 参数（字符串，形如 "src_3"，取自此前工具结果中的别名）。';
  }
  if (candidate && isAlreadyPageOrBook(candidate)) {
    const kind = candidate.sourceType === 'book' ? '该别名是书内片段' : '该别名已是读页产物';
    return `${kind}，直接引用即可，请在答案中用 [[cite:${aliasFor(aliasOrdinal)}]] 标注，无需（也不能）再读取。`;
  }
  return GENERIC_REJECTION_MESSAGES.not_readable;
}

/** 终态 attempt（跨会话恢复命中，或 duplicate_url 命中的原始 completed attempt）→ 重放结果 */
async function replayFromAttempt(
  deps: ReadPageDeps,
  researchSessionId: string,
  toolUseId: string,
  attempt: SearchAttemptRecord,
): Promise<SearchToolResult> {
  const budgetRemaining = await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId);
  if (attempt.status === 'rejected' || attempt.status === 'failed') {
    const code = (attempt.errorCode as RejectionCode | undefined)
      ?? (attempt.status === 'rejected' ? 'not_readable' : 'fetch_failed');
    return {
      toolUseId,
      status: attempt.status,
      rejection: { code, message: GENERIC_REJECTION_MESSAGES[code] ?? GENERIC_REJECTION_MESSAGES.fetch_failed },
      candidates: [],
      budgetRemaining,
    };
  }
  const candidates = await deps.registry.candidatesByAction(researchSessionId, attempt.actionId);
  return {
    toolUseId,
    status: attempt.status === 'empty' ? 'empty' : 'ok',
    candidates: candidates.map(toModelCandidate),
    budgetRemaining,
  };
}

/** 该摘要 candidate 所属检索 attempt 的原始 query，用作提取时的相关性信号；查不到用空串 */
async function sourceQueryOf(deps: ReadPageDeps, candidate: SearchCandidateRecord): Promise<string> {
  // 会话取 candidate 自己的 researchSessionId：该候选是从登记簿按本会话查出来的，
  // 它和它所属 attempt 必然同会话，不必再从外层透传一遍。
  const attempt = await deps.registry.attemptById(candidate.researchSessionId, candidate.actionId);
  return attempt?.query ?? '';
}

export async function executeReadPage(
  input: ExecuteReadPageInput,
  deps: ReadPageDeps,
  signal?: AbortSignal,
): Promise<SearchToolResult> {
  const { session, turnIndex, call } = input;
  const researchSessionId = session.researchSessionId;

  // ── 门禁 1：alias 解析。跨 session 天然查不到（candidateByAlias 本就按 researchSessionId
  // 过滤），故不区分「跨 session」与「不存在」，统一 not_readable。──
  const aliasRaw = typeof call.input.alias === 'string' ? call.input.alias : '';
  const aliasOrdinal = parseAlias(aliasRaw);
  const candidate = aliasOrdinal !== null
    ? await deps.registry.candidateByAlias(researchSessionId, aliasOrdinal)
    : null;

  if (!candidate || candidate.sourceType !== 'web' || candidate.origin === 'read_page') {
    const rawActionId = actionIdFor(researchSessionId, turnIndex, 'read_page', call.input, call.ordinal);
    await deps.registry.insertAttempt({
      actionId: rawActionId,
      researchSessionId,
      turnIndex,
      tool: 'read_page',
      query: aliasRaw,
      queryFingerprint: `alias:${aliasRaw}`,
      targetRefs: [],
      status: 'rejected',
      errorCode: 'not_readable',
    });
    const notReadableBudget = await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId);
    traceV2ToolGate(researchSessionId, turnIndex, {
      tool: 'read_page',
      query: aliasRaw,
      verdict: 'not_readable',
      budgetConsumed: false,
      remainingBudget: notReadableBudget,
      actionId: rawActionId,
    });
    return rejectedResult(
      call.toolUseId,
      'not_readable',
      notReadableBudget,
      'rejected',
      notReadableMessage(aliasOrdinal, candidate),
    );
  }

  const facts = candidate.sourceFacts as {
    url?: string;
    title?: string;
    domain?: string;
    publisher?: string;
    publishedAt?: string;
  };
  const canonicalUrl = canonicalizeUrl(facts.url ?? '');
  const actionId = actionIdFor(researchSessionId, turnIndex, 'read_page', { url: canonicalUrl }, call.ordinal);

  // ── 幂等恢复：命中终态直接重放；命中 running 沿用同一 actionId 续跑抓取 ──
  const existing = await deps.registry.attemptById(researchSessionId, actionId);
  if (existing && existing.status !== 'running') {
    return replayFromAttempt(deps, researchSessionId, call.toolUseId, existing);
  }

  if (!existing) {
    // ── 门禁 2：duplicate_url ──
    const dup = await deps.registry.completedReadPageAttemptByUrl(researchSessionId, canonicalUrl);
    if (dup) {
      await deps.registry.insertAttempt({
        actionId,
        researchSessionId,
        turnIndex,
        tool: 'read_page',
        query: canonicalUrl,
        queryFingerprint: canonicalUrl,
        targetRefs: [],
        status: 'rejected',
        errorCode: 'duplicate_url',
      });
      const dupCandidates = await deps.registry.candidatesByAction(researchSessionId, dup.actionId);
      const dupBudget = await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId);
      traceV2ToolGate(researchSessionId, turnIndex, {
        tool: 'read_page',
        query: canonicalUrl,
        verdict: 'duplicate_url',
        budgetConsumed: false,
        remainingBudget: dupBudget,
        actionId,
      });
      return {
        toolUseId: call.toolUseId,
        status: 'ok',
        rejection: { code: 'duplicate_url', message: GENERIC_REJECTION_MESSAGES.duplicate_url },
        candidates: dupCandidates.map(toModelCandidate),
        budgetRemaining: dupBudget,
      };
    }

    // ── 门禁 3：预算 ──
    const budget = await deps.registry.deriveBudgetState(researchSessionId);
    if (budget.limits.pageReads - budget.spentPageReads <= 0) {
      await deps.registry.insertAttempt({
        actionId,
        researchSessionId,
        turnIndex,
        tool: 'read_page',
        query: canonicalUrl,
        queryFingerprint: canonicalUrl,
        targetRefs: [],
        status: 'rejected',
        errorCode: 'budget_exhausted',
      });
      const exhaustedBudget = await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId);
      traceV2ToolGate(researchSessionId, turnIndex, {
        tool: 'read_page',
        query: canonicalUrl,
        verdict: 'budget_exhausted',
        budgetConsumed: false,
        remainingBudget: exhaustedBudget,
        actionId,
      });
      return rejectedResult(call.toolUseId, 'budget_exhausted', exhaustedBudget);
    }

    // ── claim ──
    await deps.registry.insertAttempt({
      actionId,
      researchSessionId,
      turnIndex,
      tool: 'read_page',
      query: canonicalUrl,
      queryFingerprint: canonicalUrl,
      targetRefs: [],
      status: 'running',
    });
    traceV2ToolGate(researchSessionId, turnIndex, {
      tool: 'read_page',
      query: canonicalUrl,
      verdict: 'pass',
      budgetConsumed: true,
      actionId,
    });
  }

  // ── 抓取 + 提取 + 登记 + settle ──
  try {
    const page = await runWithTimeout(async () => deps.readWebpage(canonicalUrl), ACTION_TIMEOUT_MS, signal);

    if (!page) {
      await deps.registry.settleAttempt(researchSessionId, actionId, 'failed', 'fetch_failed');
      return rejectedResult(
        call.toolUseId,
        'fetch_failed',
        await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId),
        'failed',
      );
    }
    if (!page.content.trim()) {
      await deps.registry.settleAttempt(researchSessionId, actionId, 'failed', 'empty_content');
      return rejectedResult(
        call.toolUseId,
        'empty_content',
        await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId),
        'failed',
      );
    }

    // ── 质量闸（BEV-378）：反爬/重 JS/壳页往往抓下来一整页导航菜单，逐段长度也可能达标，
    // 但读起来毫无实质内容——这类页面不该产出候选，直接失败，模型只能引用其检索摘要。
    if (!hasSubstantivePassage(page.content)) {
      await deps.registry.settleAttempt(researchSessionId, actionId, 'failed', 'extraction_junk', page.content);
      return rejectedResult(
        call.toolUseId,
        'extraction_junk',
        await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId),
        'failed',
      );
    }

    const query = await sourceQueryOf(deps, candidate);
    const passages = extractPassages({
      content: page.content,
      resolvedQuestion: session.contract.resolvedQuestion ?? '',
      query,
    });

    if (passages.length === 0) {
      await deps.registry.settleAttempt(researchSessionId, actionId, 'empty', 'no_relevant_passage', page.content);
      return {
        toolUseId: call.toolUseId,
        status: 'empty',
        rejection: { code: 'no_relevant_passage', message: GENERIC_REJECTION_MESSAGES.no_relevant_passage },
        candidates: [],
        budgetRemaining: await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId),
      };
    }

    const title = page.title ?? facts.title;
    const registered: SearchCandidateRecord[] = [];
    for (const passage of passages) {
      const candidateRef = `cand_${fnv1a(`${actionId}|${passage.paragraphIndex}`)}`;
      const record = await deps.registry.registerCandidate({
        candidateRef,
        actionId,
        researchSessionId,
        sourceType: 'web',
        citable: true,
        origin: 'read_page',
        resultId: `${canonicalUrl}#p${passage.paragraphIndex}`,
        snippet: passage.text.slice(0, TRANSCRIPT_RESULT_MAX_CHARS),
        sourceFacts: {
          url: canonicalUrl,
          ...(title ? { title } : {}),
          ...(facts.domain ? { domain: facts.domain } : {}),
          ...(facts.publisher ? { publisher: facts.publisher } : {}),
          ...(facts.publishedAt ? { publishedAt: facts.publishedAt } : {}),
          paragraphIndex: passage.paragraphIndex,
          ...(passage.heading ? { heading: passage.heading } : {}),
          fetchedAt: new Date().toISOString(),
        },
      });
      registered.push(record);
    }

    await deps.registry.settleAttempt(researchSessionId, actionId, 'completed', undefined, page.content);
    return {
      toolUseId: call.toolUseId,
      status: 'ok',
      candidates: registered.map(toModelCandidate),
      budgetRemaining: await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId),
    };
  } catch (error) {
    const code: RejectionCode = error instanceof ToolTimeoutError || error instanceof ToolAbortedError
      ? 'timeout'
      : 'fetch_failed';
    await deps.registry.settleAttempt(researchSessionId, actionId, 'failed', code);
    return rejectedResult(
      call.toolUseId,
      code,
      await currentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId),
      'failed',
    );
  }
}
