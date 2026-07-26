/**
 * answer/reviewParse.ts — 语义审查模型输出解析（BEV-364）
 *
 * 与 research/planValidation.ts 同规矩：`parserFor` 惯例，fail 带显式类型标注
 * （解构出来的 fail 会丢掉 never 的控制流收窄，见 research/parse.ts）。
 *
 * 模型只见别名（decision 一），issues[].evidenceIds 里的值是别名而非真实 Evidence ID；
 * 本模块负责把别名换回真实 ID——查不到的别名（模型编造）直接丢弃，不抛错也不采信，
 * 与 codeValidation 的 misused_evidence 检查是两件事：那边判"标记语法/别名是否存在"，
 * 这里只负责把语义审查模型给出的、已经通过存在性检查的别名换算成真实 ID。
 *
 * `misused_evidence` 是合法的 AnswerValidationIssueCode（protocol/answer.ts），但属于
 * codeValidation.ts 的职责，不在语义审查的六项检查里（见 reviewSystemPrompt.ts）。
 * prompt 只是软约束——若模型仍然吐出这个 code，按「非法输出」处理会让整次 review
 * 因为一次分类误判就不可重试地失败（`fail()` 抛出的 ProtocolValidationError 一路
 * 传导到 `failureFrom` 判 `retryable: false`）。故遇到它只丢弃这条 issue 并 warn，
 * 不影响本次审查里其它合法 issue；真正形状非法（code 不是任何已知值）才继续 fail。
 */

import type { AnswerValidation, AnswerValidationIssueCode } from '../protocol';
import { parserFor } from '../research/parse';
import type { CitationAliasMap } from './citations';

const parser = parserFor('AnswerValidation');
const fail: (detail: string) => never = parser.fail;
const { record, str, strArray, optionalStr } = parser;

const SEMANTIC_ISSUE_CODES = new Set<AnswerValidationIssueCode>([
  'missing_citation',
  'unsupported_claim',
  'missing_finding',
  'scope_expansion',
  'overstated_coverage',
  'requirement_violation',
]);

/** 合法但不归语义审查管的 code：codeValidation.ts 已经查过，模型给出时丢弃不采信 */
const CODE_ONLY_ISSUE_CODES = new Set<AnswerValidationIssueCode>(['misused_evidence']);

export interface ReviewParseContext {
  aliasMap: CitationAliasMap;
}

function parseIssue(
  value: unknown,
  ctx: ReviewParseContext,
): AnswerValidation['issues'][number] | null {
  const issue = record(value, 'issue');
  const code = str(issue.code, 'issue.code');
  if (CODE_ONLY_ISSUE_CODES.has(code as AnswerValidationIssueCode)) {
    console.warn(`[agentV2] 语义审查输出了代码校验专属的 issue code，已丢弃: ${code}`);
    return null;
  }
  if (!SEMANTIC_ISSUE_CODES.has(code as AnswerValidationIssueCode)) {
    fail(`invalid issue code: ${code}`);
  }
  const message = str(issue.message, 'issue.message');
  const claimText = optionalStr(issue.claimText, 'issue.claimText');
  const aliases = issue.evidenceIds !== undefined ? strArray(issue.evidenceIds, 'issue.evidenceIds') : [];
  const evidenceIds = aliases
    .map(alias => ctx.aliasMap.aliasToEvidenceId.get(alias))
    .filter((id): id is string => id !== undefined);

  return {
    code: code as AnswerValidationIssueCode,
    message,
    ...(claimText ? { claimText } : {}),
    ...(evidenceIds.length > 0 ? { evidenceIds } : {}),
  };
}

/** 模型输出约定 `{ issues: [...] }`（不含 passed——由 reviewService 按 issues 是否为空推导） */
export function parseSemanticReviewIssues(
  raw: unknown,
  ctx: ReviewParseContext,
): AnswerValidation['issues'] {
  const root = record(raw, 'root');
  if (!Array.isArray(root.issues)) fail('issues must be an array');
  return root.issues
    .map(item => parseIssue(item, ctx))
    .filter((issue): issue is AnswerValidation['issues'][number] => issue !== null);
}
