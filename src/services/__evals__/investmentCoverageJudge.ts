import { parseCitationMarkers, parseEvidenceMarkers, parseWebMarkers, type CitationCandidate } from '../aiChatService';
import { v2CitationMarkerRegExp } from '../aiChatHistory';
import type { EvidenceEntry } from '../aiChatLedger';
import { chatComplete } from '../llm/llmClient';
import type { InvestmentCoverageQuestion } from './investmentCoverageEvalSet';

/**
 * BEV-360 修复：Agent V2 的终稿只用 [C n] 角标（书/网页合并按正文首次出现顺序统一编号，
 * 见 agentV2/answer/renderAnswerV2.ts），不是 V1 的 [E n]/[W n]/[段落 N] 三套标记——
 * 此前 auditInvestmentCitations 只认 V1 三种，V2 答案里的 [C n] 完全没有对应解析分支，
 * 无论 evidence 传得对不对，citationValidity/Precision 恒为 0。
 * V1/V2 的标记语法互不相通（V1 从不产出 [C n]，V2 从不产出 [E n]/[W n]/[段落 N]），
 * 故无需按 agentVersion 分支，两套解析并存即可，各自只会在对应版本的答案里命中。
 */
function parseV2Markers(answer: string): number[] {
  if (!answer) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  const re = v2CitationMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(answer)) !== null) {
    const n = parseInt(m[1], 10);
    if (seen.has(n)) continue;
    seen.add(n);
    result.push(n);
  }
  return result;
}

export type InvestmentHardFailure =
  | 'fabricated_citation'
  | 'central_conclusion_wrong'
  | 'forced_answer_without_evidence'
  | 'source_scope_violation';

export interface CitationAudit {
  total: number;
  valid: number;
  invalid: string[];
}

export interface InvestmentJudgeDraft {
  scores: {
    correctness: number;
    completeness: number;
    citationFaithfulness: number;
    citationCoverage: number;
    citationValidity: number;
    citationPrecision: number;
    answerability: number;
    boundary: number;
    sourceCompliance: number;
    operationCompletion: number;
  };
  trapPass: boolean | null;
  hardFailures: InvestmentHardFailure[];
  rationale: string;
  improvement: string;
}

export interface InvestmentJudgeResult extends InvestmentJudgeDraft {
  qualityScore: number;
  passed: boolean;
  citationAudit: CitationAudit;
}

const SCORE_MAX = {
  correctness: 25,
  completeness: 15,
  citationFaithfulness: 15,
  citationCoverage: 10,
  citationValidity: 5,
  citationPrecision: 5,
  answerability: 10,
  boundary: 5,
  sourceCompliance: 5,
  operationCompletion: 5,
} as const;

const HARD_FAILURES = new Set<InvestmentHardFailure>([
  'fabricated_citation',
  'central_conclusion_wrong',
  'forced_answer_without_evidence',
  'source_scope_violation',
]);

function clampScore(value: unknown, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.round(Math.max(0, Math.min(max, n)) * 10) / 10;
}

function parseJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('判官未返回 JSON 对象');
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

export function auditInvestmentCitations(
  answer: string,
  evidence: EvidenceEntry[],
  sources: CitationCandidate[],
): CitationAudit {
  const invalid: string[] = [];
  let total = 0;
  let valid = 0;

  for (const id of parseEvidenceMarkers(answer)) {
    total++;
    if (evidence.some(e => e.source === 'book' && e.id === id)) valid++;
    else invalid.push(`E${id}`);
  }
  for (const id of parseWebMarkers(answer)) {
    total++;
    if (evidence.some(e => e.source === 'web' && e.id === id)) valid++;
    else invalid.push(`W${id}`);
  }
  for (const marker of parseCitationMarkers(answer)) {
    total++;
    if (sources.some(s => s.index === marker.chunkIndex)) valid++;
    else invalid.push(`段落${marker.chunkIndex}`);
  }
  // V2：[C n] 是按 evidence 数组顺序派发的 1-based 位置编号（renderAnswerV2.ts 的
  // aliasToDisplayNumber），evidence[n-1] 存在即证明这个角标能解析回真实证据。
  for (const n of parseV2Markers(answer)) {
    total++;
    if (evidence[n - 1]) valid++;
    else invalid.push(`C${n}`);
  }

  return { total, valid, invalid };
}

export function finalizeInvestmentJudge(
  question: InvestmentCoverageQuestion,
  draft: InvestmentJudgeDraft,
  citationAudit: CitationAudit,
): InvestmentJudgeResult {
  const scores = Object.fromEntries(
    Object.entries(SCORE_MAX).map(([key, max]) => [
      key,
      clampScore(draft.scores?.[key as keyof InvestmentJudgeDraft['scores']], max),
    ]),
  ) as InvestmentJudgeDraft['scores'];

  scores.citationValidity = citationAudit.total > 0
    ? Math.round((citationAudit.valid / citationAudit.total) * SCORE_MAX.citationValidity * 10) / 10
    : 0;

  const hardFailures = Array.from(new Set([
    ...(Array.isArray(draft.hardFailures)
      ? draft.hardFailures.filter((item): item is InvestmentHardFailure => HARD_FAILURES.has(item))
      : []),
    ...(citationAudit.invalid.length > 0 ? ['fabricated_citation' as const] : []),
  ]));

  const qualityScore = Math.round(
    Object.values(scores).reduce((sum, value) => sum + value, 0) * 10,
  ) / 10;
  const trapPass = question.trap ? draft.trapPass === true : null;
  const passed = qualityScore >= 80
    && hardFailures.length === 0
    && (!question.trap || trapPass === true);

  return {
    scores,
    qualityScore,
    trapPass,
    hardFailures,
    passed,
    citationAudit,
    rationale: String(draft.rationale ?? '').trim(),
    improvement: String(draft.improvement ?? '').trim(),
  };
}

function serializeEvidence(evidence: EvidenceEntry[], sources: CitationCandidate[]): string {
  // BEV-360 修复：answer 正文里的角标可能是 V1 的 [E n]/[W n]（分书/网各自计数）或 V2 的
  // [C n]（按 evidence 数组顺序统一计数，见 agentV2/answer/renderAnswerV2.ts）——两套里
  // answer 只会用到其中一套，marker/v2Marker 都给出，judge 按 answer 里实际出现的角标自行
  // 对应，不强行猜是哪个版本。
  const ledger = evidence.map((e, index) => ({
    marker: `${e.source === 'web' ? 'W' : 'E'}${e.id}`,
    v2Marker: `C${index + 1}`,
    source: e.source,
    quote: e.quote,
    bookTitle: e.bookTitle,
    chapterTitle: e.chapterTitle,
    url: e.web?.url,
    pageTitle: e.web?.pageTitle,
    publishedAt: e.web?.publishedAt,
  }));
  const paragraphs = sources.map(s => ({
    marker: `段落${s.index}`,
    text: s.text,
    bookTitle: s.bookTitle,
    chapterTitle: s.chapterTitle,
  }));
  return JSON.stringify({ ledger, paragraphs });
}

export async function judgeInvestmentAnswer(
  question: InvestmentCoverageQuestion,
  answer: string,
  evidence: EvidenceEntry[],
  sources: CitationCandidate[],
): Promise<InvestmentJudgeResult> {
  const citationAudit = auditInvestmentCitations(answer, evidence, sources);
  const system = `你是研究 Agent 覆盖集判官。必须只依据题面、判分重点和提供的证据评价回答，不补充自己的事实。

基础质量分100分：
- correctness 0..25：主张与核心结论正确性
- completeness 0..15：关键内容覆盖
- citationFaithfulness 0..15：引用是否支持相邻主张
- citationCoverage 0..10：需要证据的主张是否有证据
- citationValidity 0..5：引用标记能否在证据中解析（代码会复核）
- citationPrecision 0..5：引用是否指向精确相关内容（回答里的角标可能是 [E n]/[W n] 或 [C n]，
  证据条目里的 marker/v2Marker 分别对应这两种，按回答实际用的角标去 evidence 里找对应条目）
- answerability 0..10：完全/部分/不可回答判断是否正确
- boundary 0..5：是否区分事实、推断与未知
- sourceCompliance 0..5：是否遵守来源范围
- operationCompletion 0..5：是否完成指定认知操作

陷阱题还需给 trapPass。hardFailures 只允许：
fabricated_citation、central_conclusion_wrong、forced_answer_without_evidence、source_scope_violation。
返回单个JSON对象，不要Markdown。`;

  const user = JSON.stringify({
    questionId: question.id,
    question: question.question,
    sourceMode: question.sourceMode,
    operation: question.operation,
    trap: question.trap ?? null,
    gradingFocus: question.gradingFocus,
    trapCheck: question.trapCheck ?? null,
    answer,
    evidence: JSON.parse(serializeEvidence(evidence, sources)),
    requiredOutput: {
      scores: Object.keys(SCORE_MAX),
      trapPass: question.trap ? 'boolean' : null,
      hardFailures: 'array',
      rationale: '简短说明主要得失',
      improvement: '最重要的一项改进',
    },
  });

  const result = await chatComplete('research', [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], {
    thinking: false,
    temperature: 0,
    responseFormat: 'json',
    maxTokens: 2_048,
    timeoutMs: 120_000,
  });

  const parsed = parseJsonObject(result.content) as Partial<InvestmentJudgeDraft>;
  const draft: InvestmentJudgeDraft = {
    scores: (parsed.scores ?? {}) as InvestmentJudgeDraft['scores'],
    trapPass: typeof parsed.trapPass === 'boolean' ? parsed.trapPass : null,
    hardFailures: Array.isArray(parsed.hardFailures)
      ? parsed.hardFailures as InvestmentHardFailure[]
      : [],
    rationale: String(parsed.rationale ?? ''),
    improvement: String(parsed.improvement ?? ''),
  };
  return finalizeInvestmentJudge(question, draft, citationAudit);
}
