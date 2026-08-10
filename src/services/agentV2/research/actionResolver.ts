/**
 * research/actionResolver.ts — 可选 Action Resolver（方案 §3.6 第 3 条路径 / §3.11 / §五-阶段4 第 2 项）
 *
 * 常规轮不经过它：Gate 的 `nextQueries` 能被 Runtime 唯一且安全地映射成工具调用时，研究环一次
 * 模型调用都不用多花（search 快速路径，见 sufficiencyCheckpoint.ts）。Resolver 自己仍保留
 * search/expand_page 两种建议——精读快速路径没有随 Gate 契约收窄一起消失，只是不再由 Gate 触发。
 * 只有两种触发：
 *  1. `no_mappable_intent`：Gate 判定不足，但意图指向已 supported / 已 blocked / 不存在的缺口，
 *     或该缺口没有可复用的检索模板——Runtime 判不出安全动作（loopDriver.planAfterAssessment 的
 *     fail-open 边）；
 *  2. `no_revision_redirect`：上一次取证没有产出新 evidence revision（空结果 / 失败 / 只命中已有
 *     别名），按 §3.6「首次 no-revision 允许一次换向」问它换个方向。
 *
 * 预算：全会话至多一次换向（researchAgentPolicy.MAX_RESOLVER_REDIRECTS），已用次数从 transcript
 * 上 origin='action_resolver' 的动作重建（loopPhases.resolverRedirectsOf），不用内存计数器。
 *
 * 权限边界（§3.11 删减清单 + §3.12 第 1/4 条）：它没有 submit_answer / update_research_progress
 * 工具面，输出只是一个取证**意图**；模型即便伪造 verdict、coverage、answerDraft 之类的字段，
 * 解析器也只读 kind/gapId/query/queryLanguage/targetAlias/rationale 六个字段，其余一律丢弃——
 * 伪造提交在构造上不可能改变路由。
 *
 * 不可用（未装配 / 模型失败 / 输出非法）时一律 fail-safe：调用方拿到 undefined 后按既有降级
 * 收口（有证据 partial / 无证据 blocked），研究不被阻断，也不回退到旧 Researcher 决策面。
 */

import { chatComplete } from '../../llm/llmClient';
import type { ChatResult, LlmMessage } from '../../llm/types';
import { parseJsonLoose } from '../../jsonParse';
import { ProtocolValidationError } from '../protocol';
import { withLlmTrace } from '../traceLlm';
import { ACTION_RESOLVER_SYSTEM_PROMPT } from './actionResolverPrompt';
import { fingerprintQuery } from './queryFingerprint';
import { isQueryLanguageMismatch } from './tools/queryLanguage';

/**
 * P2-1：Gate 的输出契约收窄回纯 search 之后，Resolver 不再能复用 Gate 侧的公共 union 类型
 * （sufficiencyGate.ts 已经没有 expand_page 分支）。Resolver 仍保留 search | expand_page 两条
 * 建议——这是它区别于 Gate 快速路径的价值所在（P2-3 才会决定 Resolver 本身的去留）——因此在
 * 本地声明一份结构等价的类型，与 sufficiencyCheckpoint.ts 的 SearchAcquisitionIntent /
 * ExpandPageAcquisitionIntent 是同形但独立的两份（映射通道靠结构类型兼容，不靠共享声明）。
 */
export type ActionResolverAction =
  | { kind: 'search'; gapId: string; query: string; queryLanguage: 'zh' | 'en'; rationale: string }
  | { kind: 'expand_page'; gapId: string; targetAlias: string; rationale: string };

/** 触发原因（只有这两种，见文件头注释）；随 Trace 一起观测，不参与解析 */
export type ActionResolverCause = 'no_mappable_intent' | 'no_revision_redirect';

export interface ActionResolverInput {
  question: string;
  /**
   * 目标资源正文语言：query 必须用它书写（与检索第 5 道闸同一口径）。阶段 5 起可选——
   * 判不出唯一语言的会话（纯网页/多语言/语言未回填）同样走 Policy 通道，此时按宽松模式
   * 只要求 queryLanguage 自身合法，见 sufficiencyGate.SufficiencyGateInput.resourceLanguage。
   */
  resourceLanguage?: 'zh' | 'en';
  /** canonical 仍开放的 required 缺口（= CanonicalProgressSnapshot.openRequiredGapIds 对应项） */
  openGaps: Array<{ id: string; label: string }>;
  /** 已消费过的 query（含被拒/空结果的），新 query 不得与其中任何一条同指纹 */
  consumedQueries: string[];
  /** 可精读的网页别名（来源=web、非读页产物、页面未读）；为空表示本轮不允许 expand_page */
  expandablePageAliases: string[];
  cause: ActionResolverCause;
}

export interface ActionResolverService {
  /** 输出单个取证意图；不可用/非法由调用方按 fail-safe 处理（本服务只抛错，不猜） */
  resolve(input: ActionResolverInput, signal: AbortSignal): Promise<ActionResolverAction>;
}

export type ActionResolverCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

const PROTOCOL = 'ActionResolverAction';
const ALIAS_PATTERN = /^src_\d+$/;

function fail(detail: string): never {
  throw new ProtocolValidationError(PROTOCOL, detail);
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${field} 必须是非空字符串`);
  return (value as string).trim();
}

/**
 * 解析并复核 Resolver 的输出。校验强度与 Gate 的 parseSufficiencyGateResult 对齐（§3.6：
 * 「经与 Gate intent 同一套校验与门禁后执行」）：缺口必须仍开放、query 必须与已消费 query
 * 不同且语言相符、精读目标必须在可精读集合里。任何一条不满足即抛 ProtocolValidationError，
 * 由调用方 fail-safe，不做部分采纳。
 */
export function parseActionResolverAction(
  value: unknown,
  input: ActionResolverInput,
): ActionResolverAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('输出必须是对象');
  const root = value as Record<string, unknown>;
  const gapId = text(root.gapId, 'gapId');
  if (!input.openGaps.some(gap => gap.id === gapId)) fail(`gapId 不是仍开放的缺口：${gapId}`);
  // rationale 只进 Trace，不参与路由：给不出时不因此丢掉一个合法动作。
  const rationale = typeof root.rationale === 'string' && root.rationale.trim()
    ? root.rationale.trim()
    : '（未说明）';

  if (root.kind === 'expand_page') {
    const targetAlias = text(root.targetAlias, 'targetAlias');
    if (!ALIAS_PATTERN.test(targetAlias)) fail(`targetAlias 形状不合法：${targetAlias}`);
    if (!input.expandablePageAliases.includes(targetAlias)) {
      fail(`targetAlias 不在可精读集合里：${targetAlias}`);
    }
    return { kind: 'expand_page', gapId, targetAlias, rationale };
  }

  if (root.kind !== 'search') fail('kind 只能是 search 或 expand_page');
  const query = text(root.query, 'query');
  const fingerprint = fingerprintQuery(query);
  if (input.consumedQueries.some(prior => fingerprintQuery(prior) === fingerprint)) {
    fail('新 query 与已消费 query 相同');
  }
  if (root.queryLanguage !== 'zh' && root.queryLanguage !== 'en') fail('queryLanguage 不合法');
  const queryLanguage = root.queryLanguage;
  if (input.resourceLanguage) {
    if (queryLanguage !== input.resourceLanguage) fail('queryLanguage 与 resourceLanguage 不一致');
    if (isQueryLanguageMismatch(query, input.resourceLanguage)) fail('query 文本语言与目标资源语言不符');
  }
  return { kind: 'search', gapId, query, queryLanguage, rationale };
}

function defaultCompletion(messages: LlmMessage[], signal: AbortSignal): Promise<ChatResult> {
  return withLlmTrace('取证动作解析', messages, () => chatComplete('actionResolver', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0.2,
    maxTokens: 600,
    signal,
  }));
}

export function createActionResolverService(
  complete: ActionResolverCompletion = defaultCompletion,
): ActionResolverService {
  return {
    async resolve(input, signal) {
      const messages: LlmMessage[] = [
        { role: 'system', content: ACTION_RESOLVER_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(input, null, 2) },
      ];
      const result = await complete(messages, signal);
      return parseActionResolverAction(parseJsonLoose<unknown>(result.content), input);
    },
  };
}
