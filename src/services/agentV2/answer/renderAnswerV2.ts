/**
 * answer/renderAnswerV2.ts — Finalize v2 渲染：src_N → [C n] 角标（BEV-376）
 *
 * 纯代码，不调模型，幂等（同一份 answerDraft 重放渲染出同一份 FinalAnswer）。Gate/Review
 * 通过后草稿已经过闸门与（可能的）语义复核，finalize 只做机械转换：
 *
 *  1. 把正文里的 [[cite:src_N,...]] 换成按首次出现顺序编号的角标 [C1][C2]；
 *  2. 把已引用的 EvidenceV2Record 转成 v1 FinalAnswer.evidence 复用的 Evidence 联合类型，
 *     交给既有 UI 渲染链路（appEntry.ts buildV1Citations 只读 quote/locator/url 等字段，
 *     不读 questionId/claim/relation——这三个字段用占位值，登记簿里本就没有这些概念，
 *     也不会被渲染到用户可见的任何地方）；
 *  3. coverage=partial 时追加局限性说明（v2 没有 v1 那种 unresolvedQuestionIds/gaps 概念，
 *     只有 loop 驱动器收口时模型自己给出的 limitations）。
 *
 * 不暴露内部 ID：src_N / candidateRef / evidenceId 均只用于内部关联，不进入 body 正文
 * （正文只留 [C n]）也不进入 evidence 展示字段（Evidence.id 字段本身不被任何 UI 渲染，
 * 见 appEntry.ts buildV1Citations）。
 */

import { AGENT_V2_SCHEMA_VERSION, type Evidence, type EvidenceV2Record, type FinalAnswer } from '../protocol';
import type { PromotionOutcome } from '../research/citationPromotion';
import { replaceCitationMarkers } from './citations';

interface BookSourceFacts {
  bookRef?: string;
  bookTitle?: string;
  chapterTitle?: string;
  cfiStart?: string;
  cfiEnd?: string;
}

interface WebSourceFacts {
  url?: string;
  title?: string;
  publisher?: string;
  publishedAt?: string;
  fetchedAt?: string;
  /** BEV-378：候选来历，写入 sourceFacts 供渲染层判断是否要标注「(来源页摘要)」 */
  origin?: 'search' | 'read_page';
}

/**
 * BEV-378：web 摘要不再靠 citable 出身闸把关，语义核对交给审查——但渲染层仍要对用户
 * 诚实：没读过原文、只是检索摘要的出处，标注出来，别让人误以为是逐字核对过原文的引用。
 * origin 缺省（历史数据/未落 origin 的路径）按 'search' 语义处理，同样标注。
 */
function webTitleWithOriginSuffix(facts: WebSourceFacts): string {
  const base = facts.title ?? facts.url ?? '';
  return facts.origin === 'read_page' ? base : `${base}（来源页摘要）`;
}

/**
 * BEV-378 P0：书内引用的跳转定位。payload.quoteLocators 是验真时算出的**句级**定位串
 * （按句序排列），有它就跳到引文本身那几句，而不是整段 chunk 的开头——这正是「点引用能看到
 * 答案里那句话」的落点。取不到句级定位（PDF 每句定位串本就是页级、旧数据无该字段、
 * locateQuote 失败）时回落 sourceFacts 的段级 CFI，即旧行为。
 */
function bookLocatorOf(
  record: EvidenceV2Record,
  facts: BookSourceFacts,
): { cfiStart: string; cfiEnd?: string } {
  const locators = record.payload.quoteLocators;
  if (locators && locators.length > 0) {
    const cfiEnd = locators[locators.length - 1];
    return {
      cfiStart: locators[0],
      ...(cfiEnd !== locators[0] ? { cfiEnd } : {}),
    };
  }
  return {
    cfiStart: facts.cfiStart ?? '',
    ...(facts.cfiEnd ? { cfiEnd: facts.cfiEnd } : {}),
  };
}

/**
 * EvidenceV2Record → v1 Evidence 联合类型，供 FinalAnswer.evidence 复用既有 UI 渲染链路。
 * questionId/claim/relation 是 v1 概念，v2 登记簿没有对应字段，用占位值填充——UI 不读它们。
 */
export function evidenceV2ToDisplay(record: EvidenceV2Record): Evidence {
  if (record.sourceType === 'book') {
    const facts = record.payload.sourceFacts as BookSourceFacts;
    return {
      id: record.id,
      questionId: '',
      sourceType: 'book',
      claim: '',
      relation: 'supports',
      bookRef: facts.bookRef ?? '',
      bookTitle: facts.bookTitle ?? '',
      ...(facts.chapterTitle ? { chapterTitle: facts.chapterTitle } : {}),
      quote: record.payload.quote,
      locator: bookLocatorOf(record, facts),
    };
  }
  const facts = record.payload.sourceFacts as WebSourceFacts;
  return {
    id: record.id,
    questionId: '',
    sourceType: 'web',
    claim: '',
    relation: 'supports',
    url: facts.url ?? '',
    title: webTitleWithOriginSuffix(facts),
    ...(facts.publisher ? { publisher: facts.publisher } : {}),
    ...(facts.publishedAt ? { publishedAt: facts.publishedAt } : {}),
    accessedAt: facts.fetchedAt ?? new Date(0).toISOString(),
    excerpt: record.payload.quote,
  };
}

export function renderLimitationsSection(limitations: string[]): string {
  return ['**证据边界**', '局限性说明：', ...limitations.map(l => `- ${l}`)].join('\n');
}

export interface RenderFinalAnswerV2Input {
  answerDraft: string;
  coverage: 'complete' | 'partial';
  limitations?: string[];
  /** validateAndPromoteCitations 合法晋升后的引用清单（PromotionOutcome.citations），按正文首次出现顺序 */
  citations: PromotionOutcome['citations'];
  /** citation.candidateRef → 已落库的 EvidenceV2Record（调用方批量预取，见 answerActorsV2.ts） */
  evidenceByCandidateRef: ReadonlyMap<string, EvidenceV2Record>;
}

export function renderFinalAnswerV2(input: RenderFinalAnswerV2Input): FinalAnswer {
  const { citations } = input;
  const aliasToDisplayNumber = new Map<string, number>();
  citations.forEach((citation, index) => aliasToDisplayNumber.set(citation.alias, index + 1));

  const numberedBody = replaceCitationMarkers(input.answerDraft, marker => [...new Set(marker.aliases)]
    .map(alias => aliasToDisplayNumber.get(alias))
    .filter((n): n is number => n !== undefined)
    .map(n => `[C${n}]`)
    .join(''));

  const usedEvidence = citations
    .map(citation => input.evidenceByCandidateRef.get(citation.candidateRef))
    .filter((e): e is EvidenceV2Record => e !== undefined)
    .map(evidenceV2ToDisplay);

  const boundary = input.coverage === 'partial' && input.limitations && input.limitations.length > 0
    ? renderLimitationsSection(input.limitations)
    : undefined;

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: boundary ? `${numberedBody}\n\n${boundary}` : numberedBody,
    evidenceIds: citations.map(c => c.evidenceId),
    coverage: input.coverage,
    ...(usedEvidence.length > 0 ? { evidence: usedEvidence } : {}),
  };
}
