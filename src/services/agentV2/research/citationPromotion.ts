/**
 * research/citationPromotion.ts — 引用即晋升 + 引用校验（BEV-373）
 *
 * 供 BEV-376 的 Answer Gate 调用；本 issue 不接生产入口（无 researchService/workflowMachine/
 * loopDriver 改动）。answerDraft 正文里的 [[cite:src_N]] 标记是唯一真值——不维护独立的
 * 「这轮引用了哪些 alias」列表，全部从正文按序解析（复用 answer/citations.ts 的通用
 * [[cite:...]] 解析器；与它服务 v1 evidenceLedger 别名的 buildCitationAliasMap 互不相关，
 * 本文件不碰、也不改那部分逻辑）。
 *
 * 校验先行、晋升在后，且是全有全无：任何一个 alias 不合法，整份 answerDraft 的引用校验
 * 就失败，不做任何晋升——部分晋升会在证据登记簿里留下半套 Evidence，Gate 拒绝、模型重新
 * 组织答案后这些残留证据既用不上也清不掉。
 *
 * 晋升幂等：evidenceId = `ev2_` + fnv1a(candidateRef)，同一 candidate 无论被引用几次、
 * 跨几轮重放，只会晋升出同一条 Evidence（persistence/registryEvidenceStore.ts 的
 * insertEvidenceV2 本身也是 ON CONFLICT(id) DO NOTHING）。payload 全部字段从 candidate
 * 真值复制，模型输入（answerDraft 正文）只提供 alias，不参与 payload 任何一个字段。
 *
 * BEV-377 P1-3：options.dryRun 供 answer/answerGate.ts 在已有其余结构性 issue（非
 * invalid_session_state）时仍校验引用、但不写库——校验逻辑与报错形状完全不变，只是
 * 跳过 evidenceByCandidateRef 查询与 insertEvidenceV2 落库这两步副作用。
 */

import { parseAlias, type SearchCandidateRecord, type TaskContract } from '../protocol';
import { findMalformedMarkerPositions, findSuspectedMalformedCitations, parseCitationMarkers } from '../answer/citations';
import { fnv1a } from './actionId';

export interface CitationValidationIssue {
  alias: string;
  /**
   * cross_session 保留在类型里但本实现从不产出：candidateByAlias 本就按 sessionId 过滤，
   * 跨 session 的 alias 天然查不到，与「这个 session 里压根没有这个别名」在查询层面
   * 无法区分，统一归 unknown_alias（同 research/tools/readPage.ts 的 not_readable 门禁
   * 对「不存在/非本 session」的处理口径）。
   */
  code: 'unknown_alias' | 'not_citable' | 'cross_session' | 'source_forbidden' | 'malformed' | 'malformed_citation';
  message: string;
}

export interface PromotionOutcome {
  ok: boolean;
  /** 按正文出现顺序去重 */
  citations: Array<{ alias: string; candidateRef: string; evidenceId: string }>;
  issues: CitationValidationIssue[];
}

export interface CitationPromotionRegistryDeps {
  candidateByAlias: (researchSessionId: string, aliasOrdinal: number) => Promise<SearchCandidateRecord | null>;
  evidenceByCandidateRef: (candidateRef: string) => Promise<{ id: string } | null>;
  insertEvidenceV2: (input: {
    id: string;
    researchSessionId: string;
    conversationId: string;
    sourceType: 'book' | 'web';
    candidateRef: string;
    payload: { quote: string; sourceFacts: Record<string, unknown>; aliasOrdinal: number };
  }) => Promise<boolean>;
}

export interface ValidateAndPromoteCitationsInput {
  sessionId: string;
  conversationId: string;
  contract: Pick<TaskContract, 'sourceConstraint'>;
  answerDraft: string;
}

function orderedAliasesOf(answerDraft: string): string[] {
  const markers = parseCitationMarkers(answerDraft);
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const marker of markers) {
    for (const alias of marker.aliases) {
      if (seen.has(alias)) continue;
      seen.add(alias);
      ordered.push(alias);
    }
  }
  return ordered;
}

export interface ValidateAndPromoteCitationsOptions {
  /**
   * BEV-377 P1-3：闸门合并报告——结构性 issue（如 forced_closure_complete）已注定本次提交
   * 要走 Repair，但仍想在同一轮暴露引用问题，让 repair 一次看全。dryRun 下跳过一切写入
   * （evidenceByCandidateRef 查询 + insertEvidenceV2 落库），校验逻辑与报错形状不变。
   */
  dryRun?: boolean;
}

export async function validateAndPromoteCitations(
  input: ValidateAndPromoteCitationsInput,
  deps: CitationPromotionRegistryDeps,
  options: ValidateAndPromoteCitationsOptions = {},
): Promise<PromotionOutcome> {
  const markers = parseCitationMarkers(input.answerDraft);
  const malformedPositions = findMalformedMarkerPositions(input.answerDraft, markers);

  const issues: CitationValidationIssue[] = malformedPositions.map(pos => ({
    alias: '',
    code: 'malformed' as const,
    message: `正文位置 ${pos} 附近的引用标记语法残缺（未闭合）。`,
  }));

  // BEV-368 E2：normalizeCitationMarkers（answerActorsV2.ts submissionFrom）已经改写掉
  // 常见的括号/空格变体，走到这里仍能被识别出「疑似引用」的，多半是漏冒号、括号不成对
  // 之类归一化规则覆盖不到的写法——报专门的 issue，把原文片段和正确格式一起回喂给
  // repair 模型，不能只说"至少需要一条合法引用"让它自己猜。
  for (const suspected of findSuspectedMalformedCitations(input.answerDraft, markers)) {
    issues.push({
      alias: suspected.alias,
      code: 'malformed_citation',
      message: `检测到疑似引用标记 "${suspected.raw}"，合法格式为 [[cite:${suspected.alias}]]。`,
    });
  }

  const resolved: Array<{ alias: string; candidate: SearchCandidateRecord }> = [];
  for (const alias of orderedAliasesOf(input.answerDraft)) {
    const ordinal = parseAlias(alias);
    const candidate = ordinal !== null ? await deps.candidateByAlias(input.sessionId, ordinal) : null;
    if (!candidate) {
      issues.push({ alias, code: 'unknown_alias', message: `引用了不存在的别名 ${alias}。` });
      continue;
    }
    if (!candidate.citable) {
      issues.push({ alias, code: 'not_citable', message: `别名 ${alias} 尚未获得引用资格，不能作为出处。` });
      continue;
    }
    if (input.contract.sourceConstraint.mode === 'book_only' && candidate.sourceType === 'web') {
      issues.push({
        alias,
        code: 'source_forbidden',
        message: `本次研究限定只用书内内容，别名 ${alias} 来自网页，不能引用。`,
      });
      continue;
    }
    resolved.push({ alias, candidate });
  }

  if (issues.length > 0) {
    return { ok: false, citations: [], issues };
  }

  const citations: PromotionOutcome['citations'] = [];
  for (const { alias, candidate } of resolved) {
    const evidenceId = `ev2_${fnv1a(candidate.candidateRef)}`;
    if (options.dryRun) {
      // dryRun：只报出会晋升出的 alias/candidateRef/evidenceId，不查、不写库。
      citations.push({ alias, candidateRef: candidate.candidateRef, evidenceId });
      continue;
    }
    const existing = await deps.evidenceByCandidateRef(candidate.candidateRef);
    if (!existing) {
      await deps.insertEvidenceV2({
        id: evidenceId,
        researchSessionId: input.sessionId,
        conversationId: input.conversationId,
        sourceType: candidate.sourceType,
        candidateRef: candidate.candidateRef,
        payload: {
          quote: candidate.snippet,
          // BEV-378：web 候选把 origin 一并写进 sourceFacts——candidate.origin 本身不落
          // Evidence（EvidenceV2Payload 没有独立字段），渲染层（renderAnswerV2.ts）靠
          // sourceFacts.origin 判断这条出处是「检索摘要」还是「读页产物」。book 候选没有
          // origin 概念，sourceFacts 原样透传。
          sourceFacts: candidate.sourceType === 'web'
            ? { ...candidate.sourceFacts, origin: candidate.origin ?? 'search' }
            : candidate.sourceFacts,
          aliasOrdinal: candidate.aliasOrdinal,
        },
      });
    }
    citations.push({ alias, candidateRef: candidate.candidateRef, evidenceId: existing?.id ?? evidenceId });
  }

  return { ok: true, citations, issues: [] };
}
