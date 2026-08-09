/**
 * answer/reviewParse.ts — 语义审查模型输出解析（BEV-368 Reviewer v2）
 *
 * 与 research/planValidation.ts 同规矩：`parserFor` 惯例，fail 带显式类型标注
 * （解构出来的 fail 会丢掉 never 的控制流收窄，见 research/parse.ts）。
 *
 * v2 的审查码是独立的封闭集合（见 protocol/answer.ts SemanticReviewCheckCode
 * 头注释），与 v1 AnswerValidationIssueCode 是两套不同语义；v1 的解析函数
 * （parseSemanticReviewIssues，BEV-364/366）已随审查重设计下线并清理。
 */

import type { SemanticReviewCheck, SemanticReviewCheckCode } from '../protocol';
import { parserFor } from '../research/parse';

const SEMANTIC_REVIEW_V2_CODES = new Set<SemanticReviewCheckCode>([
  'fabricated_fact',
  'citation_mismatch',
  'reversed_conclusion',
  'number_unit_error',
  'unsupported_synthesis',
  'absence_handling',
  'misleading_completeness',
]);

const ALWAYS_BLOCKING_CODES = new Set<SemanticReviewCheckCode>([
  'unsupported_synthesis',
  'absence_handling',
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
  const rawSeverity = strV2(check.severity, 'check.severity');
  if (rawSeverity !== 'material' && rawSeverity !== 'minor') failV2(`invalid severity: ${rawSeverity}`);
  // 这两类命中即意味着正文不可发布；即使模型误标 minor，也必须确定性归一为 blocking。
  const severity = ALWAYS_BLOCKING_CODES.has(code as SemanticReviewCheckCode)
    ? 'material' as const
    : rawSeverity;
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
