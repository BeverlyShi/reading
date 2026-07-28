/**
 * answer/reviewParse.ts — 语义审查模型输出解析（BEV-364 / BEV-366 verdict-first）
 *
 * 与 research/planValidation.ts 同规矩：`parserFor` 惯例，fail 带显式类型标注
 * （解构出来的 fail 会丢掉 never 的控制流收窄，见 research/parse.ts）。
 *
 * BEV-366 输出结构改为 verdict-first：模型对六项检查各输出一条 `{ code, verdict, analysis, ... }`，
 * 逐项核对的推理写进 `analysis`（模型思考的合法出口）。本模块只从 `verdict === "violation"`
 * 的项收 issue，`ok` 项连同 analysis 一律丢弃。这样"检查过程混进 issues"从需要脏字符串
 * 启发式过滤，变成结构上不可能——旧结构只给一个 issues 数组，模型逐项推理无处可写就会
 * 漏进 issues（见 BEV-366 根因分析：review 把"此项不构成问题"塞进 issue 判死正确答案）。
 *
 * 模型只见别名（decision 一），evidenceIds 里的值是别名而非真实 Evidence ID；本模块负责
 * 把别名换回真实 ID——查不到的别名（模型编造）直接丢弃，不抛错也不采信。
 *
 * `misused_evidence` 是合法的 AnswerValidationIssueCode，但属于 codeValidation.ts 的职责，
 * 不在语义审查的六项检查里。若模型仍吐出这个 code，按「非法输出」处理会让整次 review 因一次
 * 分类误判就不可重试地失败，故遇到它只丢弃这条并 warn；真正形状非法（code/verdict 不是已知值）
 * 才继续 fail（触发服务内一次修复重试）。
 */

import type { AnswerValidation, AnswerValidationIssueCode, SemanticReviewCheck, SemanticReviewCheckCode } from '../protocol';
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

const VERDICTS = new Set(['ok', 'violation']);

/** 一条 check → issue；verdict=ok 或 misused_evidence 返回 null（不采纳） */
function parseCheck(
  value: unknown,
  ctx: ReviewParseContext,
): AnswerValidation['issues'][number] | null {
  const check = record(value, 'check');
  const code = str(check.code, 'check.code');
  if (CODE_ONLY_ISSUE_CODES.has(code as AnswerValidationIssueCode)) {
    console.warn(`[agentV2] 语义审查输出了代码校验专属的 issue code，已丢弃: ${code}`);
    return null;
  }
  if (!SEMANTIC_ISSUE_CODES.has(code as AnswerValidationIssueCode)) {
    fail(`invalid issue code: ${code}`);
  }
  const verdict = str(check.verdict, 'check.verdict');
  if (!VERDICTS.has(verdict)) fail(`invalid verdict: ${verdict}`);
  if (verdict === 'ok') return null; // ok 项连同 analysis 丢弃——推理不进 issues

  // violation：message 说明问题；模型偶尔只写 analysis 不写 message，用 analysis 兜底
  const message = optionalStr(check.message, 'check.message')
    ?? optionalStr(check.analysis, 'check.analysis');
  if (!message) fail('violation check requires message or analysis');
  const claimText = optionalStr(check.claimText, 'check.claimText');
  const aliases = check.evidenceIds !== undefined ? strArray(check.evidenceIds, 'check.evidenceIds') : [];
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

/**
 * 模型输出约定 `{ checks: [ { code, verdict, analysis, ... } ] }`（不含 passed——由
 * reviewService 按最终 issues 是否为空推导）。只从 verdict=violation 的项收 issue。
 */
export function parseSemanticReviewIssues(
  raw: unknown,
  ctx: ReviewParseContext,
): AnswerValidation['issues'] {
  const root = record(raw, 'root');
  if (!Array.isArray(root.checks)) fail('checks must be an array');
  return root.checks
    .map(item => parseCheck(item, ctx))
    .filter((issue): issue is AnswerValidation['issues'][number] => issue !== null);
}

// ── Reviewer v2（BEV-368 R1/R2）─────────────────────────────────────────────
//
// 独立的解析函数，不复用上面的 parseCheck/SEMANTIC_ISSUE_CODES——v2 的审查码与 v1
// AnswerValidationIssueCode 是两套不同的封闭集合（见 protocol/answer.ts
// SemanticReviewCheckCode 头注释），解析层不能把两套语义混进同一个函数。沿用的只是
// parserFor 这套解析原语本身。

const SEMANTIC_REVIEW_V2_CODES = new Set<SemanticReviewCheckCode>([
  'fabricated_fact',
  'citation_mismatch',
  'reversed_conclusion',
  'number_unit_error',
  'misleading_completeness',
]);

const parserV2 = parserFor('SemanticReviewResult');
const failV2: (detail: string) => never = parserV2.fail;
const { record: recordV2, str: strV2, strArray: strArrayV2, optionalStr: optionalStrV2 } = parserV2;

function parseCheckV2(value: unknown): SemanticReviewCheck {
  const check = recordV2(value, 'check');
  const code = strV2(check.code, 'check.code');
  if (!SEMANTIC_REVIEW_V2_CODES.has(code as SemanticReviewCheckCode)) {
    failV2(`invalid check code: ${code}`);
  }
  const severity = strV2(check.severity, 'check.severity');
  if (severity !== 'material' && severity !== 'minor') failV2(`invalid severity: ${severity}`);
  const analysis = strV2(check.analysis, 'check.analysis');
  const claimExcerpt = optionalStrV2(check.claimExcerpt, 'check.claimExcerpt');
  const materialAliases = check.materialAliases !== undefined
    ? strArrayV2(check.materialAliases, 'check.materialAliases')
    : undefined;
  const fixabilityRaw = optionalStrV2(check.fixability, 'check.fixability');
  if (fixabilityRaw !== undefined && fixabilityRaw !== 'fixable' && fixabilityRaw !== 'unfixable') {
    failV2(`invalid fixability: ${fixabilityRaw}`);
  }
  return {
    code: code as SemanticReviewCheckCode,
    severity,
    analysis,
    ...(claimExcerpt ? { claimExcerpt } : {}),
    ...(materialAliases ? { materialAliases } : {}),
    ...(fixabilityRaw ? { fixability: fixabilityRaw } : {}),
  };
}

/**
 * BEV-368 R1：misleading_completeness 只有在存在其它 material violation 时才允许连锁
 * 判定为 material——模型偶尔仍会因单纯转述/详略差异误判 coverage 问题，这里兜底把
 * "孤立的" misleading_completeness 降级为 minor（不阻断），不依赖 prompt 单独兜底。
 */
function gateMisleadingCompleteness(checks: SemanticReviewCheck[]): SemanticReviewCheck[] {
  const hasOtherMaterial = checks.some(
    check => check.code !== 'misleading_completeness' && check.severity === 'material',
  );
  if (hasOtherMaterial) return checks;
  return checks.map(check => (check.code === 'misleading_completeness' && check.severity === 'material'
    ? { ...check, severity: 'minor' as const }
    : check));
}

/**
 * 模型输出约定 `{ checks: [ { code, severity, analysis, ... } ] }`——BEV-368 R2 起只含
 * violation 条目，没有问题时为空数组（不再逐项输出六项 ok）。
 *
 * `opts.allowedCodes` 供 R3 封闭复审使用：复审 prompt 只携带原 blocking 清单的问题码，
 * 模型若仍吐出清单之外的新检查项，按"不得新增检查项"的约定在解析层直接丢弃（warn），
 * 不当非法输出处理——这样"复审又开卷挑刺"从需要模型自律，变成结构上不可能被采纳。
 */
export function parseSemanticReviewResultV2(
  raw: unknown,
  opts?: { allowedCodes?: ReadonlySet<SemanticReviewCheckCode> },
): SemanticReviewCheck[] {
  const root = recordV2(raw, 'root');
  if (!Array.isArray(root.checks)) failV2('checks must be an array');
  let checks = root.checks.map(item => parseCheckV2(item));
  if (opts?.allowedCodes) {
    checks = checks.filter(check => {
      if (opts.allowedCodes!.has(check.code)) return true;
      console.warn(`[agentV2] 封闭复审输出了清单之外的新检查项，已丢弃: ${check.code}`);
      return false;
    });
  }
  return gateMisleadingCompleteness(checks);
}
