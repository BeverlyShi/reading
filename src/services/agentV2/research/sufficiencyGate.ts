/**
 * 条件式 Evidence Sufficiency Gate：只做语义充分性判断，不读库、不执行检索。
 */
import { chatComplete } from '../../llm/llmClient';
import type { ChatResult, LlmMessage } from '../../llm/types';
import { parseJsonLoose } from '../../jsonParse';
import { ProtocolValidationError } from '../protocol';
import { withLlmTrace } from '../traceLlm';
import type { EvidenceCandidate } from './evidenceRevision';
import { fingerprintQuery } from './queryFingerprint';
import { isQueryLanguageMismatch } from './tools/queryLanguage';

export const EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT = `你是一个问题判官，你的唯一职责是判断现有给出的文本是否能够回答充分回答用户提出的问题，并在证据不足时根据现有文本内容和query提出更精确的下一条检索 query。

判定规则：
1. 逐项检查 checklist。只有给出的文本也就是候选摘录可以直接回答该问题时，status 才能是 "supported"，并列出真实出现的 src_N alias。
2. 如果碰到一个候选摘录只有少数信息缺失，你可以靠常识进行补全
3. 如果问题已经被充分回答，所有 necessity="required" 项均 supported 时，verdict="sufficient"，nextQueries 必须为空数组。
4. 如果判定摘录没有充分回答问题时，需要根据已有的文本和query生成下一次检索的query。新的query必须和旧的query不同
5. query 使用 resourceLanguage 指定的语言；保留书名、术语和专名。
6. analysis 要短，只说明候选具体支持了什么或还缺什么。不要输出面向最终用户的答案。

只输出一个合法 JSON 对象，不要 Markdown 代码块，不要额外文字。结构必须是：
{
  "verdict": "sufficient" | "insufficient",
  "decisionReason": "一句话说明整体判定",
  "dimensions": [
    {
      "id": "完全复制 checklist 的 id",
      "status": "supported" | "missing",
      "supportingAliases": ["src_N"],
      "analysis": "证据支持点或精确缺口"
    }
  ],
  "nextQueries": [
    {
      "gapId": "missing required 项的 id",
      "query": "改写后的下一条检索 query",
      "queryLanguage": "ISO 639-1",
      "rationale": "新 query 相比 currentQuery 补什么"
    }
  ]
}`;

export interface SufficiencyGateChecklistItem {
  id: string;
  label: string;
  necessity: 'required' | 'optional';
}

export interface SufficiencyGateInput {
  question: string;
  currentQuery: string;
  resourceLanguage: 'zh' | 'en';
  checklist: SufficiencyGateChecklistItem[];
  /**
   * 阶段 2（方案 §3.3 末条）：结构化候选，来源是登记簿里的 EvidenceCandidate。Gate 与
   * Checkpoint 一律直接消费它，不再从展示文本、tool result 前缀或正则反解 alias；模型看到的
   * 候选文本由 renderCandidates 单向渲染出来（见 createSufficiencyGateService）。
   */
  candidates: EvidenceCandidate[];
  /** 该输入绑定的 Evidence Revision 与冻结契约（§3.9 幂等键，Gate 自身不解释这两个值） */
  evidenceRevisionId: string;
  taskContractHash: string;
}

export interface SufficiencyGateDimension {
  id: string;
  status: 'supported' | 'missing';
  supportingAliases: string[];
  analysis: string;
}

export interface SufficiencyGateNextQuery {
  gapId: string;
  query: string;
  queryLanguage: 'zh' | 'en';
  rationale: string;
}

export interface SufficiencyGateResult {
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: SufficiencyGateDimension[];
  nextQueries: SufficiencyGateNextQuery[];
}

export interface SufficiencyGateService {
  judge(input: SufficiencyGateInput, signal: AbortSignal): Promise<SufficiencyGateResult>;
}

export type SufficiencyGateCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

const PROTOCOL = 'SufficiencyGateResult';
const ALIAS_PATTERN = /^src_\d+$/;

/**
 * 结构化候选 → 模型可见的候选文本（唯一的渲染方向）。行格式与阶段 1 逐字相同
 * （`- src_N [book|web] 摘录`），换成结构化输入后模型看到的 prompt 不变。
 */
export function renderCandidates(candidates: EvidenceCandidate[]): string {
  return candidates
    .map(candidate => `- ${candidate.alias} [${candidate.sourceType}] ${candidate.excerpt}`)
    .join('\n\n');
}

function fail(detail: string): never {
  throw new ProtocolValidationError(PROTOCOL, detail);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${field} 必须是对象`);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${field} 必须是非空字符串`);
  return value.trim();
}

function aliasesIn(candidates: EvidenceCandidate[]): Set<string> {
  return new Set(candidates.map(candidate => candidate.alias));
}

export function assertSufficiencyGateResultShape(value: unknown): asserts value is SufficiencyGateResult {
  const root = record(value, PROTOCOL);
  if (root.verdict !== 'sufficient' && root.verdict !== 'insufficient') fail('verdict 不合法');
  text(root.decisionReason, 'decisionReason');
  if (!Array.isArray(root.dimensions)) fail('dimensions 必须是数组');
  if (!Array.isArray(root.nextQueries)) fail('nextQueries 必须是数组');
}

export function parseSufficiencyGateResult(
  value: unknown,
  input: SufficiencyGateInput,
  currentQueriesByGap: Record<string, string> = {},
): SufficiencyGateResult {
  assertSufficiencyGateResultShape(value);
  const root = value as unknown as Record<string, unknown>;
  const checklistById = new Map(input.checklist.map(item => [item.id, item]));
  if (checklistById.size !== input.checklist.length || checklistById.size === 0) fail('checklist id 必须非空且唯一');
  const knownAliases = aliasesIn(input.candidates);
  const dimensions = (root.dimensions as unknown[]).map((raw, index): SufficiencyGateDimension => {
    const item = record(raw, `dimensions[${index}]`);
    const id = text(item.id, `dimensions[${index}].id`);
    if (!checklistById.has(id)) fail(`dimensions 包含未知 id：${id}`);
    if (item.status !== 'supported' && item.status !== 'missing') fail(`${id} 的 status 不合法`);
    if (!Array.isArray(item.supportingAliases)) fail(`${id} 的 supportingAliases 必须是数组`);
    const supportingAliases = item.supportingAliases.map((alias, aliasIndex) => {
      const parsed = text(alias, `${id}.supportingAliases[${aliasIndex}]`);
      if (!ALIAS_PATTERN.test(parsed) || !knownAliases.has(parsed)) fail(`${id} 使用未知 alias：${parsed}`);
      return parsed;
    });
    if (new Set(supportingAliases).size !== supportingAliases.length) fail(`${id} 的 supportingAliases 重复`);
    if (item.status === 'supported' && supportingAliases.length === 0) fail(`${id} supported 但没有真实 alias`);
    return {
      id,
      status: item.status,
      supportingAliases,
      analysis: text(item.analysis, `${id}.analysis`),
    };
  });
  const dimensionIds = dimensions.map(item => item.id);
  if (new Set(dimensionIds).size !== dimensionIds.length) fail('dimensions id 重复');
  if (dimensionIds.length !== input.checklist.length || input.checklist.some(item => !dimensionIds.includes(item.id))) {
    fail('dimensions 必须与 checklist id 一一对应');
  }

  const dimensionById = new Map(dimensions.map(item => [item.id, item]));
  const missingRequired = input.checklist.filter(item => item.necessity === 'required'
    && dimensionById.get(item.id)?.status !== 'supported');
  const nextQueries = (root.nextQueries as unknown[]).map((raw, index): SufficiencyGateNextQuery => {
    const item = record(raw, `nextQueries[${index}]`);
    const gapId = text(item.gapId, `nextQueries[${index}].gapId`);
    if (!missingRequired.some(gap => gap.id === gapId)) fail(`next query 指向的不是 missing required：${gapId}`);
    const query = text(item.query, `nextQueries[${index}].query`);
    const priorQuery = currentQueriesByGap[gapId] ?? input.currentQuery;
    if (fingerprintQuery(query) === fingerprintQuery(priorQuery)) fail(`${gapId} 的新 query 与旧 query 相同`);
    if (item.queryLanguage !== 'zh' && item.queryLanguage !== 'en') fail(`${gapId} 的 queryLanguage 不合法`);
    const queryLanguage = item.queryLanguage;
    if (queryLanguage !== input.resourceLanguage) fail(`${gapId} 的 queryLanguage 与 resourceLanguage 不一致`);
    if (isQueryLanguageMismatch(query, input.resourceLanguage)) fail(`${gapId} 的 query 文本语言不符`);
    return {
      gapId,
      query,
      queryLanguage,
      rationale: text(item.rationale, `nextQueries[${index}].rationale`),
    };
  });

  if (root.verdict === 'sufficient') {
    if (missingRequired.length > 0) fail('sufficient 时仍有 required missing');
    if (nextQueries.length > 0) fail('sufficient 时 nextQueries 必须为空');
  } else {
    if (missingRequired.length === 0) fail('insufficient 时必须有 required missing');
    if (nextQueries.length === 0) fail('insufficient 时必须提供下一条 query');
  }

  const verdict = root.verdict === 'sufficient' ? 'sufficient' : 'insufficient';
  return {
    verdict,
    decisionReason: text(root.decisionReason, 'decisionReason'),
    dimensions,
    nextQueries,
  };
}

function defaultCompletion(messages: LlmMessage[], signal: AbortSignal): Promise<ChatResult> {
  return withLlmTrace('证据充分性判定', messages, () => chatComplete('evidenceSufficiencyJudge', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0,
    maxTokens: 2000,
    signal,
  }));
}

export function createSufficiencyGateService(
  complete: SufficiencyGateCompletion = defaultCompletion,
): SufficiencyGateService {
  return {
    async judge(input, signal) {
      // 候选在这里、也只在这里被渲染成文本：模型看到的仍是阶段 1 的候选行，判定协议不变；
      // 幂等键（evidenceRevisionId/taskContractHash）不进 prompt——那是 Runtime 的记账，
      // 喂给判官只会稀释上下文。
      const { evidenceRevisionId: _revision, taskContractHash: _contract, ...judged } = input;
      const payload = { ...judged, candidates: renderCandidates(input.candidates) };
      const messages: LlmMessage[] = [
        { role: 'system', content: EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload, null, 2) },
      ];
      const result = await complete(messages, signal);
      return parseSufficiencyGateResult(parseJsonLoose<unknown>(result.content), input);
    },
  };
}
