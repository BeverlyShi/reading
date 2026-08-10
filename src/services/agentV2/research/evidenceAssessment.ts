/**
 * research/evidenceAssessment.ts — Evidence Assessment 的宽松解析 + 门禁判定 + transcript 重建（P0-3）
 *
 * 解析宽松、拒绝保守：模型提交的 assessment 形状不对时按「未提交」处理
 * （parseEvidenceAssessment 返回 undefined），不因结构错误直接拒绝整次工具调用——见
 * research/toolDefinitions.ts 头注释「协议载体」，老模型/降级场景不带这个字段时必须照旧
 * 放行，带了但写错形状不该比不带更差（否则一次格式错误就会把检索/收口整条链路锁死）。
 *
 * 恢复语义：assessment 随工具调用参数落 transcript（现有 upsertTranscriptEntry 机制天然
 * 持久化），不需要新表/新迁移。deriveLatestAssessment 是「从 transcript 重建当前 gap 状态」
 * 的规范实现——同一份数据可以随时从持久化事实重新推导，不依赖任何内存态。生产门禁路径读的
 * 是「本次调用自带的 assessment」，这与 deriveLatestAssessment(transcript) 在新鲜执行路径下
 * 等价：landTurn 落地一轮时，assistant 消息（含本次调用的完整 input）在门禁执行前就已经写入
 * transcript（见 research/loopLand.ts landTurn），所以「本次调用自带」永远就是「transcript 里
 * 最近一次提交」。
 */

import {
  allRequiredSupported,
  dimensionById,
  parseAlias,
  type AnswerDimension,
  type AnswerDimensionNecessity,
  type AnswerDimensionStatus,
  type EvidenceAssessment,
  type EvidenceAssessmentVerdict,
  type TranscriptEntry,
} from '../protocol';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NECESSITY_VALUES: AnswerDimensionNecessity[] = ['required', 'optional'];
const STATUS_VALUES: AnswerDimensionStatus[] = ['supported', 'missing'];
const VERDICT_VALUES: EvidenceAssessmentVerdict[] = ['sufficient_complete', 'sufficient_partial', 'insufficient'];

function parseDimension(value: unknown): AnswerDimension | null {
  if (!isPlainObject(value)) return null;
  const { id, label, necessity, status, supportingAliases } = value;
  if (typeof id !== 'string' || id.trim().length === 0) return null;
  if (typeof label !== 'string') return null;
  if (!NECESSITY_VALUES.includes(necessity as AnswerDimensionNecessity)) return null;
  if (!STATUS_VALUES.includes(status as AnswerDimensionStatus)) return null;
  const aliases = Array.isArray(supportingAliases)
    ? supportingAliases.filter((alias): alias is string => typeof alias === 'string')
    : [];
  return {
    id,
    label,
    necessity: necessity as AnswerDimensionNecessity,
    status: status as AnswerDimensionStatus,
    supportingAliases: aliases,
  };
}

/**
 * 惰性解析工具调用参数里的 assessment 字段。任何一条维度形状不对，整份视为未提交——宁可
 * 整体忽略退回「无 assessment」的兼容路径，也不要猜测「哪些维度可信、哪些不可信」产出一份
 * 半真半假的状态。
 */
export function parseEvidenceAssessment(raw: unknown): EvidenceAssessment | undefined {
  if (!isPlainObject(raw)) return undefined;
  const { answerDimensions, verdict } = raw;
  if (!Array.isArray(answerDimensions)) return undefined;
  if (!VERDICT_VALUES.includes(verdict as EvidenceAssessmentVerdict)) return undefined;
  const dimensions: AnswerDimension[] = [];
  for (const item of answerDimensions) {
    const parsed = parseDimension(item);
    if (!parsed) return undefined;
    dimensions.push(parsed);
  }
  return { answerDimensions: dimensions, verdict: verdict as EvidenceAssessmentVerdict };
}

export type GapCheckResult =
  /** 本次调用未携带可解析的 assessment——不做任何门禁判定，照旧放行（向后兼容） */
  | { kind: 'no_assessment' }
  | { kind: 'ok' }
  /** assessment 显示全部 required 维度均已 supported，却仍请求继续检索 */
  | { kind: 'all_required_supported' }
  /** openGapId 缺失，或未指向一个仍是 required 且 missing 的维度 */
  | { kind: 'gap_not_open' }
  /** supportingAliases 引用了本会话尚未登记的别名 */
  | { kind: 'invalid_alias'; alias: string };

/**
 * search_books/search_web 门禁判定（research/tools/toolGate.ts 第 8 道闸）。判定顺序：
 *  1. 未携带 assessment → 放行，不做任何判定；
 *  2. supportingAliases 合法性——先查，非法 alias 直接拒绝，不管后面 gapId 是否合法；
 *  3. 全部 required 已 supported → all_required_supported（应直接 submit_answer）；
 *  4. 否则校验 gapId 指向一个仍是 required+missing 的维度，不满足 → gap_not_open。
 */
export function checkAssessmentForSearchCall(
  assessment: EvidenceAssessment | undefined,
  rawGapId: unknown,
  knownAliasOrdinals: Set<number>,
): GapCheckResult {
  if (!assessment) return { kind: 'no_assessment' };

  for (const dimension of assessment.answerDimensions) {
    for (const alias of dimension.supportingAliases) {
      const ordinal = parseAlias(alias);
      if (ordinal === null || !knownAliasOrdinals.has(ordinal)) {
        return { kind: 'invalid_alias', alias };
      }
    }
  }

  if (allRequiredSupported(assessment)) return { kind: 'all_required_supported' };

  const gapId = typeof rawGapId === 'string' ? rawGapId.trim() : '';
  const dimension = gapId ? dimensionById(assessment, gapId) : undefined;
  if (!dimension || dimension.necessity !== 'required' || dimension.status !== 'missing') {
    return { kind: 'gap_not_open' };
  }
  return { kind: 'ok' };
}

/**
 * #10：同轮并发调用必须携带完全相同的 assessment——批级比较用的规范化签名。维度按 id 排序、
 * 别名按字典序排序后再序列化：并发调用之间维度顺序或别名顺序不同不算「各说各话」，真正要挡的
 * 是同一轮里对同一份证据状态给出互相矛盾的描述（research/toolExecutor.ts 的批级校验）。
 */
export function assessmentSignature(assessment: EvidenceAssessment): string {
  const dimensions = [...assessment.answerDimensions]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(d => [d.id, d.label, d.necessity, d.status, [...d.supportingAliases].sort().join(',')].join('|'));
  return JSON.stringify([dimensions, assessment.verdict]);
}

const ASSESSMENT_CARRYING_TOOLS = new Set(['begin_research', 'search_books', 'search_web', 'submit_answer']);

/**
 * transcript → 最近一次模型提交的 assessment（覆盖式，不做增量 diff——见 §8.3「维度稳定性」）。
 * transcript 按 (turnIndex, ordinal) 升序加载（persistence/transcriptStore.ts loadTranscript），
 * 正向扫描、后写覆盖前写即可得到「最近一次」，不需要额外排序或反向遍历。
 */
export function deriveLatestAssessment(transcript: TranscriptEntry[]): EvidenceAssessment | undefined {
  let latest: EvidenceAssessment | undefined;
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of entry.toolCalls) {
      if (!ASSESSMENT_CARRYING_TOOLS.has(call.tool)) continue;
      const assessment = parseEvidenceAssessment(call.input.assessment);
      if (assessment) latest = assessment;
    }
  }
  return latest;
}

/** Probe 在 begin_research 中建立的入口清单；恢复时从既有 transcript 确定性重建。 */
export function deriveEntranceAssessment(transcript: TranscriptEntry[]): EvidenceAssessment | undefined {
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    const beginCall = entry.toolCalls.find(call => call.tool === 'begin_research');
    if (!beginCall) continue;
    return parseEvidenceAssessment(beginCall.input.assessment);
  }
  return undefined;
}

/** Researcher 只能改变 status 与 supportingAliases；其余字段及顺序必须保持入口定义。 */
export function assessmentStructureMatches(
  entrance: EvidenceAssessment,
  current: EvidenceAssessment,
): boolean {
  if (entrance.answerDimensions.length !== current.answerDimensions.length) return false;
  return entrance.answerDimensions.every((dimension, index) => {
    const candidate = current.answerDimensions[index];
    return candidate?.id === dimension.id
      && candidate.label === dimension.label
      && candidate.necessity === dimension.necessity;
  });
}
