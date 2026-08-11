/**
 * research/citationPromotion.ts — 引用即晋升 + 引用校验（BEV-373）
 *
 * 供 BEV-376 的 Answer Gate 调用（answerActorsV2.ts）；BEV-373 落地时本 issue 尚不接生产
 * 入口（v1 固定阶段链实现与 workflowMachine.ts/loopDriver.ts 均未改动），生产接线由
 * BEV-376 补上。answerDraft 正文里的 [[cite:src_N]] 标记是唯一真值——不维护独立的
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
 * insertEvidenceV2 本身是 ON CONFLICT(id) DO UPDATE——重复晋升覆盖 payload，不新增行）。
 *
 * BEV-378 P0（逐字验真）修正了上一段原有的「模型输入只提供 alias，不参与 payload 任何一个
 * 字段」：模型现在还必须交出 citationQuotes——它为每个别名声明的逐字原文依据。该字段是
 * payload.quote 的来源，但**不被信任**：quoteVerification.ts 先把它在候选材料原文里定位一遍，
 * 定位不到即整份拒绝、走 repair。所以进入 Evidence 的仍是「经代码核对过的原文」，而不是模型
 * 说什么就写什么。其余 payload 字段照旧全部从 candidate 真值复制。
 *
 * 校验顺序：语法（malformed）→ 别名（unknown/not_citable/source_forbidden）→ 逐字验真
 * （quote_missing/quote_orphan/quote_unverified）。验真放最后，因为它需要先知道每个别名对应
 * 哪条候选；且别名本身不合法时报「引文对不上」只会误导 repair 模型。
 *
 * BEV-377 P1-3：options.dryRun 供 answer/answerGate.ts 在已有其余结构性 issue（非
 * invalid_session_state）时仍校验引用、但不写库——校验逻辑与报错形状完全不变，只是
 * 跳过 evidenceByCandidateRef 查询与 insertEvidenceV2 落库这两步副作用。
 */

import { parseAlias, type CitationQuote, type SearchCandidateRecord, type TaskContract } from '../protocol';
import { findMalformedMarkerPositions, findSuspectedMalformedCitations, parseCitationMarkers } from '../answer/citations';
import { fnv1a } from './actionId';
import {
  verifyCitationQuotes,
  type QuoteVerificationCode,
  type VerifyQuotesDeps,
} from './quoteVerification';

export interface CitationValidationIssue {
  alias: string;
  /**
   * cross_session 保留在类型里但本实现从不产出：candidateByAlias 本就按 sessionId 过滤，
   * 跨 session 的 alias 天然查不到，与「这个 session 里压根没有这个别名」在查询层面
   * 无法区分，统一归 unknown_alias（同 research/tools/readPage.ts 的 not_readable 门禁
   * 对「不存在/非本 session」的处理口径）。
   */
  code:
    | 'unknown_alias'
    | 'not_citable'
    | 'cross_session'
    | 'source_forbidden'
    | 'malformed'
    | 'malformed_citation'
    /** BEV-378 P0：逐字引文验真失败（见 quoteVerification.ts） */
    | QuoteVerificationCode;
  message: string;
}

export interface PromotionOutcome {
  ok: boolean;
  /** 按正文出现顺序去重 */
  citations: Array<{ alias: string; candidateRef: string; evidenceId: string }>;
  issues: CitationValidationIssue[];
}

export interface CitationPromotionRegistryDeps extends VerifyQuotesDeps {
  candidateByAlias: (researchSessionId: string, aliasOrdinal: number) => Promise<SearchCandidateRecord | null>;
  evidenceByCandidateRef: (
    researchSessionId: string,
    candidateRef: string,
  ) => Promise<{ id: string } | null>;
  insertEvidenceV2: (input: {
    id: string;
    researchSessionId: string;
    conversationId: string;
    sourceType: 'book' | 'web';
    candidateRef: string;
    payload: {
      quote: string;
      sourceFacts: Record<string, unknown>;
      aliasOrdinal: number;
      quoteLocators?: string[];
    };
  }) => Promise<void>;
}

export interface ValidateAndPromoteCitationsInput {
  sessionId: string;
  conversationId: string;
  contract: Pick<TaskContract, 'sourceConstraint'>;
  answerDraft: string;
  /**
   * BEV-378 P0：模型为正文里每个别名声明的逐字引文依据。缺省（旧数据重放/未升级的产出路径）
   * 时全部别名判 quote_missing——**fail closed**：宁可让它重答，也不让未经验真的引用发布。
   */
  citationQuotes?: CitationQuote[];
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
   * BEV-377 P1-3：闸门合并报告——结构性 issue（如 missing_limitations）已注定本次提交
   * 要走 Repair，但仍想在同一轮暴露引用问题，让 repair 一次看全。dryRun 下跳过一切写入
   * （evidenceByCandidateRef 查询 + insertEvidenceV2 落库），校验逻辑与报错形状不变。
   */
  dryRun?: boolean;
  /**
   * 硬切阶段 4（方案 §2.5「出口软校验」）：agent 形态下模型不再交 citationQuotes——它只在
   * 句尾打 [[cite:src_N]]，逐字验真的对象根本不存在，跑一遍必然全员 quote_missing。soft 下：
   *  - 跳过 verifyCitationQuotes（逐字核对改由 agent/exitCheck.ts 打标，不阻断交付）；
   *  - 别名类问题不再全有全无拒绝——合法别名照常晋升，非法的那条直接丢弃，issues 照常回报；
   *  - Evidence.quote 落 candidate.snippet（没有模型声明的引文可落）。
   * 「引用有问题就不给用户答案」的代价远大于收益，这正是旧硬闸被拆掉的理由。
   */
  soft?: boolean;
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

  if (issues.length > 0 && !options.soft) {
    return { ok: false, citations: [], issues };
  }

  // BEV-378 P0：别名合法之后再做逐字验真。放在这里而不是更早，是因为验真需要先知道每个别名
  // 对应哪条候选；且别名本身就不合法时报「引文对不上」只会误导 repair。
  // soft（硬切阶段 4）：模型不交 citationQuotes，验真无对象可验，整段跳过。
  const verifiedByAlias = new Map<string, { quote: string; locators: string[] }>();
  if (!options.soft) {
    const verification = await verifyCitationQuotes(resolved, input.citationQuotes, deps);
    if (!verification.ok) {
      return { ok: false, citations: [], issues: verification.issues };
    }
    for (const entry of verification.verified) verifiedByAlias.set(entry.alias, entry);
  }

  const citations: PromotionOutcome['citations'] = [];
  for (const { alias, candidate } of resolved) {
    const evidenceId = `ev2_${fnv1a(candidate.candidateRef)}`;
    const verified = verifiedByAlias.get(alias);
    if (options.dryRun) {
      // dryRun：只报出会晋升出的 alias/candidateRef/evidenceId，不查、不写库。
      citations.push({ alias, candidateRef: candidate.candidateRef, evidenceId });
      continue;
    }
    const existing = await deps.evidenceByCandidateRef(input.sessionId, candidate.candidateRef);
    // BEV-378 P0：无条件写入（insertEvidenceV2 已改为 id 冲突时覆盖 payload）。此前只在
    // 「Evidence 不存在」时写，会把首轮晋升的引文永久钉死：机械失败 → repair 为同一候选换了
    // 另一段引文 → 再次过闸时 existing 命中、不写库 → 终稿按新引文重写，用户点开却跳到旧那几句。
    // payload 各字段全部现算、不含跨轮累积状态，覆盖是安全的。
    await deps.insertEvidenceV2({
      id: evidenceId,
      researchSessionId: input.sessionId,
      conversationId: input.conversationId,
      sourceType: candidate.sourceType,
      candidateRef: candidate.candidateRef,
      payload: {
        // BEV-378 P0：落「模型声明并已验真的逐字原文」，不再是整段 snippet——用户点开引用
        // 看到的必须就是答案实际依据的那几句。verified 恒存在（验真已全部通过），?? 只是
        // 类型收窄的兜底，落到 snippet 等价于旧行为。
        quote: verified?.quote ?? candidate.snippet,
        ...(verified && verified.locators.length > 0 ? { quoteLocators: verified.locators } : {}),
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
    citations.push({ alias, candidateRef: candidate.candidateRef, evidenceId: existing?.id ?? evidenceId });
  }

  // soft 下 issues 可能非空（有别名被丢弃），ok 仍如实反映「有没有问题」——调用方据此打标，
  // 不据此拒绝交付。
  return { ok: issues.length === 0, citations, issues };
}
