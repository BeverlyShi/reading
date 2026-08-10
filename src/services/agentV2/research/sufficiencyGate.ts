/**
 * Evidence Decision Policy（Trace/UI 沿用用户已熟悉的 Sufficiency Gate 名称）：研究状态机的
 * 正式环节，也是 checklist 语义充分性的唯一判官。只做语义判断——不读库、不执行检索、不写
 * canonical 进度，输出的 nextQueries 只是**意图**，能否变成工具调用由 Runtime 决定。
 *
 * P2-1：system prompt 恢复为用户确认版本（允许合理推断/常识补全，取消「候选必须直接回答」的
 * 收紧口径，找回「新 query 不能扩大化用户问题」约束），输出契约相应从判别 union
 * `nextAcquisitions`（search | expand_page）收窄回纯 search 意图的 `nextQueries`——expand_page
 * 不再是 Gate 的输出形状，精读能力已随 P2-3 删除的 Action Resolver 一并下线。
 *
 * P2-3：judge() 增加一次原地修正重试（模式同 answer/composeServiceV2.compose）——首次输出
 * 校验失败时，把具体错误信息回灌给模型，只重新生成一次；两次都失败才把 ProtocolValidationError
 * 抛给调用方（research/loopDriver.ts assessEvidence），由它决定是否再问一次（repairAssessment）
 * 或按协议修复预算收口。
 */
import { chatComplete } from '../../llm/llmClient';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { parseJsonLoose } from '../../jsonParse';
import { ProtocolValidationError } from '../protocol';
import { withLlmTrace } from '../traceLlm';
import type { EvidenceCandidate } from './evidenceRevision';
import { fingerprintQuery } from './queryFingerprint';
import { isQueryLanguageMismatch } from './tools/queryLanguage';

export const EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT = `你是一个问题判官，你的唯一职责是判断现有给出的文本是否能够回答用户提出的问题，并在证据不足时根据现有文本内容和query提出更精确的下一条检索 query。

判定规则：
1. 你需要要非常认真的研读给出的摘录文本的内容！！！。并检查 checklist。只有给出的文本也就是候选摘录可以回答该问题时，对应问题的status 才能是 "supported"，并且要列出真实出现的 src_N alias。在判断候选摘录是否可以回答问题时，可以对摘录内容进行合理推断，综合考虑所有的摘录内容从而进行回答
2. 如果碰到一个候选摘录只有少数信息缺失，你可以靠常识进行补全。你可以对问题和答案进行合理的推测，并结合你自己的常识进行回答。但是如果遇到你不了解的事情，一定要表达自己的局限性
3. 如果问题已经被充分回答，所有 necessity="required" 项均 supported 时，verdict="sufficient"，nextQueries 必须为空数组。
4. 如果判定摘录没有充分回答问题时，需要根据已有的摘录和query生成下一次检索的query。新的query必须和旧的query不同。但是注意query不能扩大化用户的问题，保持研究的规范性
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
  /**
   * 目标资源正文语言。阶段 5 起**可选**（§五-阶段5 的宽松模式）：纯网页研究、多语言 scope、
   * 语言未回填的书本就判不出唯一语言，此时 query 语言一致性校验相应放宽——与执行侧同口径
   * （检索第 5 道闸 tools/toolGate.checkQueryLanguage 在语言无法唯一确定时一律放行）。
   * 给出时校验一如既往严格：queryLanguage 必须与它一致，且 query 文本不得明显不符。
   */
  resourceLanguage?: 'zh' | 'en';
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

/**
 * P2-1：Gate 的输出收窄回纯 search 意图（撤销 WP-9 的 search | expand_page 判别 union）——
 * 精读整页不再是判官能建议的动作，那条能力（如果还要）留给 Action Resolver。它仍然只是
 * **意图**——能不能变成真的工具调用，由 Runtime 按工具门禁、来源约束与预算决定
 * （sufficiencyCheckpoint.ts acquisitionCallsFromGate）。
 */
export interface SufficiencyGateNextQuery {
  gapId: string;
  query: string;
  queryLanguage: string;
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
/** ISO 639-1 两字母语言码（宽松模式下 queryLanguage 只做格式校验，不限定 zh/en 之外的语言）。 */
const ISO_639_1_PATTERN = /^[a-z]{2}$/;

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
  // P2-1：契约从 nextAcquisitions（search | expand_page 判别 union）收窄回 nextQueries（纯
  // search）。旧契约的持久化 operation 输出在这里就会被拒——恢复路径按既有 fail-open 纪律
  // 当作「这批证据评不了」处理（换向或确定性收口），不会拿着读不懂的形状去路由
  // （见 loopDriver.ts assessEvidence）。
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
    const field = `nextQueries[${index}]`;
    const item = record(raw, field);
    const gapId = text(item.gapId, `${field}.gapId`);
    // 每条下一条 query 都必须对应一个仍开放的 required gap。
    if (!missingRequired.some(gap => gap.id === gapId)) fail(`next query 指向的不是 missing required：${gapId}`);
    const rationale = text(item.rationale, `${field}.rationale`);
    const query = text(item.query, `${field}.query`);
    const priorQuery = currentQueriesByGap[gapId] ?? input.currentQuery;
    if (fingerprintQuery(query) === fingerprintQuery(priorQuery)) fail(`${gapId} 的新 query 与旧 query 相同`);
    const queryLanguage = text(item.queryLanguage, `${field}.queryLanguage`);
    if (!ISO_639_1_PATTERN.test(queryLanguage)) fail(`${gapId} 的 queryLanguage 不合法`);
    // 宽松模式（resourceLanguage 缺省）：只校验 queryLanguage 自身格式合法，不比对目标语言——
    // 没有唯一目标语言可比，硬判只会把合法 query 判死（见 SufficiencyGateInput 注释）。
    if (input.resourceLanguage) {
      if (queryLanguage !== input.resourceLanguage) fail(`${gapId} 的 queryLanguage 与 resourceLanguage 不一致`);
      if (isQueryLanguageMismatch(query, input.resourceLanguage)) fail(`${gapId} 的 query 文本语言不符`);
    }
    return { gapId, query, queryLanguage, rationale };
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

/**
 * P2-3：原地修正的重试提示——把校验失败的具体原因（多半是「新 query 与 currentQuery/已消费
 * query 相同」）回灌给模型，明确要求只改写 nextQueries、其余判断保持不变，避免模型把
 * verdict/dimensions 这些已经正确的部分也一起推翻重写。
 */
function gateRetryMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: [
      `上一次输出不符合约定：${detail}`,
      '请重新输出一个完整、合法的 JSON 对象：保留你判断的 verdict、decisionReason、dimensions 不变，',
      '只修正 nextQueries——每条新 query 必须与 currentQuery 及此前用过的 query 都实质不同。',
      '不要输出 Markdown 代码块，不要解释。',
    ].join('\n'),
  };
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

      const attempt = async () => {
        const result = await complete(messages, signal);
        return parseSufficiencyGateResult(parseJsonLoose<unknown>(result.content), input);
      };

      try {
        return await attempt();
      } catch (error) {
        rethrowIfAborted(error, signal);
        console.warn('[agentV2] Evidence Sufficiency Gate 输出非法，触发一次原地修正：', error);
        messages.push(gateRetryMessage(error));
        try {
          return await attempt();
        } catch (retryError) {
          rethrowIfAborted(retryError, signal);
          if (retryError instanceof ProtocolValidationError) throw retryError;
          throw new ProtocolValidationError(
            'SufficiencyGateResult',
            retryError instanceof Error ? retryError.message : String(retryError),
          );
        }
      }
    },
  };
}
