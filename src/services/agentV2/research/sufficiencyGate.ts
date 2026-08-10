/**
 * Evidence Decision Policy（Trace/UI 沿用用户已熟悉的 Sufficiency Gate 名称）：研究状态机的
 * 正式环节，也是 checklist 语义充分性的唯一判官。只做语义判断——不读库、不执行检索、不写
 * canonical 进度，输出的 nextAcquisitions 只是**意图**，能否变成工具调用由 Runtime 决定。
 */
import { chatComplete } from '../../llm/llmClient';
import type { ChatResult, LlmMessage } from '../../llm/types';
import { parseJsonLoose } from '../../jsonParse';
import { ProtocolValidationError } from '../protocol';
import { withLlmTrace } from '../traceLlm';
import type { EvidenceCandidate } from './evidenceRevision';
import { fingerprintQuery } from './queryFingerprint';
import { isQueryLanguageMismatch } from './tools/queryLanguage';

export const EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT = `你是一个问题判官，你的唯一职责是判断现有给出的文本是否能够充分回答用户提出的问题，并在证据不足时提出下一步取证动作。

判定规则：
1. 逐项检查 checklist。只有给出的文本也就是候选摘录可以直接回答该问题时，status 才能是 "supported"，并列出真实出现的 src_N alias。
2. 常识只能用来识别语义等价、理解候选里非事实性的连接表达；不得用常识补齐 required 项要求的核心事实，不得把候选中没有出现的事实挂到某个 alias 上，也不得据此把 missing 判成 supported。
3. 如果问题已经被充分回答，所有 necessity="required" 项均 supported 时，verdict="sufficient"，nextAcquisitions 必须为空数组。
4. 如果判定摘录没有充分回答问题，nextAcquisitions 针对仍 missing 的 required 项给出下一步取证动作，每条二选一：
   - "search"：根据已有的文本和 query 生成下一次检索的 query，新的 query 必须和该缺口的旧 query 不同；
   - "expand_page"：候选里某条网页来源只有摘要、缺的事实很可能在正文里时，精读整页。targetAlias 只能取 expandablePageAliases 列出的别名（这些是尚未读过正文的网页摘要），不得指向书内候选或未列出的别名。
5. resourceLanguage 给出时 query 必须使用该语言；没有给出时使用与 question 相同的语言。保留书名、术语和专名。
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
  "nextAcquisitions": [
    {
      "kind": "search",
      "gapId": "missing required 项的 id",
      "query": "改写后的下一条检索 query",
      "queryLanguage": "ISO 639-1",
      "rationale": "新 query 相比 currentQuery 补什么"
    },
    {
      "kind": "expand_page",
      "gapId": "missing required 项的 id",
      "targetAlias": "expandablePageAliases 中的 src_N",
      "rationale": "为什么该页正文可能补上这个缺口"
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
  /**
   * WP-9（§3.4）：可以被建议精读整页的候选别名——候选里 sourceType='web'、自身不是读页
   * 产物、且对应页面尚未成功读取过的那些。判官只能在这个集合里挑 expand_page.targetAlias，
   * 运行时按同一个集合复核（见 parseSufficiencyGateResult）。真值由 Checkpoint 从登记簿派生
   * （sufficiencyCheckpoint.ts expandablePageAliasesOf），Gate 自己不查库。
   */
  expandablePageAliases?: string[];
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
 * WP-9（§3.4 NextAcquisition）：Gate 的输出从「纯 search 建议」升级成判别 union。它仍然只是
 * **意图**——能不能变成真的工具调用，由 Runtime 按工具门禁、来源约束与预算决定
 * （sufficiencyCheckpoint.ts acquisitionCallsFromGate）。
 */
export type SufficiencyGateNextAcquisition =
  | { kind: 'search'; gapId: string; query: string; queryLanguage: 'zh' | 'en'; rationale: string }
  | { kind: 'expand_page'; gapId: string; targetAlias: string; rationale: string };

export interface SufficiencyGateResult {
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: SufficiencyGateDimension[];
  nextAcquisitions: SufficiencyGateNextAcquisition[];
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
  // 旧契约（nextQueries）的持久化 operation 输出在这里就会被拒——恢复路径按既有 fail-open
  // 纪律当作「这批证据评不了」处理（换向或确定性收口），不会拿着读不懂的形状去路由
  // （见 loopDriver.ts assessEvidence）。
  if (!Array.isArray(root.nextAcquisitions)) fail('nextAcquisitions 必须是数组');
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
  const candidateByAlias = new Map(input.candidates.map(candidate => [candidate.alias, candidate]));
  const expandable = new Set(input.expandablePageAliases ?? []);
  const nextAcquisitions = (root.nextAcquisitions as unknown[]).map((raw, index): SufficiencyGateNextAcquisition => {
    const field = `nextAcquisitions[${index}]`;
    const item = record(raw, field);
    const gapId = text(item.gapId, `${field}.gapId`);
    // §3.4：每条取证意图都必须对应一个仍开放的 required gap（两种 kind 同一条规则）。
    if (!missingRequired.some(gap => gap.id === gapId)) fail(`next acquisition 指向的不是 missing required：${gapId}`);
    const rationale = text(item.rationale, `${field}.rationale`);

    if (item.kind === 'expand_page') {
      const targetAlias = text(item.targetAlias, `${field}.targetAlias`);
      const candidate = candidateByAlias.get(targetAlias);
      if (!ALIAS_PATTERN.test(targetAlias) || !candidate) fail(`expand_page 指向未知 alias：${targetAlias}`);
      if (candidate.sourceType !== 'web') fail(`expand_page 只能指向 web 来源：${targetAlias}`);
      if (candidate.producer === 'read_page') fail(`expand_page 指向的别名已是读页产物：${targetAlias}`);
      // 「尚未成功读取对应页面」与来源模式许可都收在这一个集合里（Checkpoint 从登记簿派生）。
      if (!expandable.has(targetAlias)) fail(`expand_page 指向的页面不可精读：${targetAlias}`);
      return { kind: 'expand_page', gapId, targetAlias, rationale };
    }

    if (item.kind !== 'search') fail(`${field}.kind 不合法`);
    const query = text(item.query, `${field}.query`);
    const priorQuery = currentQueriesByGap[gapId] ?? input.currentQuery;
    if (fingerprintQuery(query) === fingerprintQuery(priorQuery)) fail(`${gapId} 的新 query 与旧 query 相同`);
    if (item.queryLanguage !== 'zh' && item.queryLanguage !== 'en') fail(`${gapId} 的 queryLanguage 不合法`);
    const queryLanguage = item.queryLanguage;
    // 宽松模式（resourceLanguage 缺省）：只校验 queryLanguage 自身合法，不比对目标语言——
    // 没有唯一目标语言可比，硬判只会把合法 query 判死（见 SufficiencyGateInput 注释）。
    if (input.resourceLanguage) {
      if (queryLanguage !== input.resourceLanguage) fail(`${gapId} 的 queryLanguage 与 resourceLanguage 不一致`);
      if (isQueryLanguageMismatch(query, input.resourceLanguage)) fail(`${gapId} 的 query 文本语言不符`);
    }
    return { kind: 'search', gapId, query, queryLanguage, rationale };
  });

  if (root.verdict === 'sufficient') {
    if (missingRequired.length > 0) fail('sufficient 时仍有 required missing');
    if (nextAcquisitions.length > 0) fail('sufficient 时 nextAcquisitions 必须为空');
  } else {
    if (missingRequired.length === 0) fail('insufficient 时必须有 required missing');
    if (nextAcquisitions.length === 0) fail('insufficient 时必须提供下一步取证动作');
  }

  const verdict = root.verdict === 'sufficient' ? 'sufficient' : 'insufficient';
  return {
    verdict,
    decisionReason: text(root.decisionReason, 'decisionReason'),
    dimensions,
    nextAcquisitions,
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
