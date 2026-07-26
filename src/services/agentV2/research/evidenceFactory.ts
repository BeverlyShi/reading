/**
 * research/evidenceFactory.ts — 登记意图 → Evidence 实体（BEV-363）
 *
 * 模型只给「引用哪条结果 + 支撑什么论断」，引文原文、CFI、URL、id 全部由代码从
 * 检索结果里直接取（BEV-363 决策一/二）。这是「引文不可编造」的最后一道闸：
 * 就算模型在别处写出一段像原文的话，也进不了 Evidence Ledger。
 *
 * 引文粒度取整段 chunk 原文，locator 用该 chunk 的 CFI。句级精定位留给作答层
 * （citationLocator），研究环不做只会两处各定位一次、且结论不一致。
 */

import type {
  BookEvidence,
  Evidence,
  EvidenceRegistration,
  NormalizedSearchResult,
  WebEvidence,
} from '../protocol';

export interface EvidenceFactoryDeps {
  /** web 摘要太短时补正文。只对真正成为证据的结果调用，不在检索阶段逐条抓 */
  readWebpage: (url: string) => Promise<{ content: string; title?: string } | null>;
  now: () => string;
}

/** 短于此长度的 web 摘要撑不起一条证据，值得花一次 readCalls 去取正文 */
const MIN_WEB_EXCERPT_CHARS = 120;
/** 取回的正文截断长度：够作答层引用，又不至于把整页塞进 Evidence Ledger */
const WEB_EXCERPT_CHARS = 600;

/**
 * 证据 id 由 questionId + resultRef 确定性派生：重启续跑时同一条登记会算出同一个 id，
 * 配合 registerEvidence 的 ON CONFLICT DO NOTHING 天然幂等，不会重复入账。
 */
export function evidenceId(questionId: string, resultRef: string): string {
  return `ev:${questionId}:${resultRef}`;
}

function bookEvidence(
  registration: EvidenceRegistration,
  result: NormalizedSearchResult,
): BookEvidence | null {
  const book = result.book;
  // citable 已在检索适配层判过一次，这里再判一次是因为 locator.cfiStart 是协议必填项，
  // 漏一条就要等到 assertResearchPhaseResult 写库时才炸，那时整轮研究已经白跑。
  if (!book?.cfiStart) return null;
  return {
    id: evidenceId(registration.questionId, result.resultRef),
    questionId: registration.questionId,
    sourceType: 'book',
    claim: registration.claim,
    relation: registration.relation,
    bookRef: book.bookRef,
    bookTitle: book.bookTitle,
    ...(book.chapterTitle ? { chapterTitle: book.chapterTitle } : {}),
    quote: book.text,
    locator: { cfiStart: book.cfiStart, ...(book.cfiEnd ? { cfiEnd: book.cfiEnd } : {}) },
  };
}

async function webEvidence(
  registration: EvidenceRegistration,
  result: NormalizedSearchResult,
  deps: EvidenceFactoryDeps,
  budget: { readCalls: number },
): Promise<WebEvidence | null> {
  const web = result.web;
  // 与书籍侧的 cfiStart 同理：url / title 是 WebEvidence 的协议必填项，
  // 检索适配层已挡过一次，这里再挡一次——漏一条要等写库时才炸，那时研究已白跑
  if (!web?.url || !result.title) return null;
  let excerpt = result.snippet;
  if (excerpt.length < MIN_WEB_EXCERPT_CHARS && budget.readCalls > 0) {
    budget.readCalls -= 1;
    try {
      const page = await deps.readWebpage(web.url);
      if (page?.content) excerpt = page.content.slice(0, WEB_EXCERPT_CHARS);
    } catch (error) {
      // 取正文失败不该毁掉这条证据：摘要虽短，出处仍然是真的
      console.warn('[agentV2] 补取网页正文失败，沿用检索摘要:', error);
    }
  }
  return {
    id: evidenceId(registration.questionId, result.resultRef),
    questionId: registration.questionId,
    sourceType: 'web',
    claim: registration.claim,
    relation: registration.relation,
    url: web.url,
    title: result.title,
    ...(web.publisher ? { publisher: web.publisher } : {}),
    ...(web.publishedAt ? { publishedAt: web.publishedAt } : {}),
    accessedAt: deps.now(),
    ...(excerpt ? { excerpt } : {}),
  };
}

export interface BuildEvidenceInput {
  registrations: EvidenceRegistration[];
  /** resultRef → 归一结果。本次研究的全部缓存，含往轮的 */
  results: Map<string, NormalizedSearchResult>;
  /** 剩余 readCalls，就地扣减 */
  budget: { readCalls: number };
}

/**
 * 单条登记 → 证据实体。
 *
 * 不得在 `webEvidence(...)` 之前出现任何 await：readCalls 的检查与扣减是 webEvidence
 * 同步前缀的一部分，靠「调起顺序 = 扣减顺序」保证并发下不超支（见 buildEvidence）。
 */
async function buildOne(
  registration: EvidenceRegistration,
  input: BuildEvidenceInput,
  deps: EvidenceFactoryDeps,
): Promise<Evidence | null> {
  const result = input.results.get(registration.resultRef);
  if (!result) {
    // decisionValidation 已挡过一次，走到这里说明缓存与校验上下文不同源
    console.warn('[agentV2] 证据登记引用了未知结果，已丢弃:', registration.resultRef);
    return null;
  }
  const built = result.source === 'book'
    ? bookEvidence(registration, result)
    : await webEvidence(registration, result, deps, input.budget);
  if (!built) console.warn('[agentV2] 结果不足以构成证据，已丢弃:', registration.resultRef);
  return built;
}

/**
 * 并发构建一批证据。web 证据可能各要一次取正文的 HTTP，逐条 await 会把一批的耗时叠成串行。
 *
 * readCalls 的记账仍然精确：`map` 同步逐条调起 buildOne，而每条在第一个 await 之前就
 * 已经扣减完预算，第 n 条看到的一定是前 n−1 条扣完后的余额。
 */
export async function buildEvidence(
  input: BuildEvidenceInput,
  deps: EvidenceFactoryDeps,
): Promise<Evidence[]> {
  const built = await Promise.all(
    input.registrations.map(registration => buildOne(registration, input, deps)),
  );
  return built.filter((item): item is Evidence => item !== null);
}
