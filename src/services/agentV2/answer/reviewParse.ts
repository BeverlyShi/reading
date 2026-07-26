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

export interface ReviewParseContext {
  aliasMap: CitationAliasMap;
}

function parseIssue(
  value: unknown,
  ctx: ReviewParseContext,
): AnswerValidation['issues'][number] {
  const issue = record(value, 'issue');
  const code = str(issue.code, 'issue.code');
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
  return root.issues.map(item => parseIssue(item, ctx));
}
