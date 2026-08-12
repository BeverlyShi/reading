/**
 * context/contextManifest.ts — 片段 → 模型消息的渲染，以及本轮的记账单。
 *
 * 渲染与记账放在一起，是为了让它们咬死同一份片段列表：Manifest 说「这段进去了」，
 * 指的就是渲染时真的写进 messages 的那一段。两边各走各的，记账迟早变成谎言。
 *
 * 零 IO、零业务判断——选哪些片段是 Provider 的事，砍哪些是预算的事，这里只负责
 * 把结论摊平成模型看得懂的形状，因此可以纯函数单测。
 */

import type { LlmMessage } from '../../llm/types';
import type {
  ContextManifest,
  ContextSection,
  ManifestEntry,
  SectionRender,
  SectionStatus,
} from '../protocol/contextCompiler';
import { estimateMessagesTokens, estimateTokens } from '../tokens';

/**
 * 片段的 token 估算。两种目标各按各的口径：并进 system 的按纯文本算，独立消息按
 * 消息口径算（含 role 固定开销与 tool_calls 体积）——研究环的 assistant 轮正文常常
 * 为空、体积全在工具调用参数里，按文本算等于估成 0。
 */
export function sectionTokens(render: SectionRender): number {
  if (render.target === 'system') return estimateTokens(render.text);
  return estimateMessagesTokens([render.message]);
}

/** 造一个片段：token 由 render 现算，避免调用方自己填一个对不上的数 */
export function makeSection(
  input: Omit<ContextSection, 'tokens'> & { tokens?: number },
): ContextSection {
  return { ...input, tokens: input.tokens ?? sectionTokens(input.render) };
}

/**
 * 渲染：system 片段按顺序以空行相接成**一条** system 消息，其余片段按顺序排在它后面。
 *
 * 没有任何 system 片段时不产 system 消息（而不是产一条空的）——空 system 既浪费一条
 * 消息，也会让「这轮到底有没有规则」在 trace 里看不出来。
 */
export function renderSections(sections: readonly ContextSection[]): {
  systemPrompt: string;
  messages: LlmMessage[];
} {
  const systemBlocks: string[] = [];
  const rest: LlmMessage[] = [];
  for (const section of sections) {
    if (section.render.target === 'system') systemBlocks.push(section.render.text);
    else rest.push(section.render.message);
  }
  const systemPrompt = systemBlocks.join('\n\n');
  const messages: LlmMessage[] = systemBlocks.length > 0
    ? [{ role: 'system', content: systemPrompt }, ...rest]
    : rest;
  return { systemPrompt, messages };
}

/** 被排除的片段及其原因；status 区分「按范围过滤」与「装不下」 */
export interface ExcludedSection {
  section: ContextSection;
  status: Exclude<SectionStatus, 'included'>;
  reason?: string;
}

export interface ManifestInput {
  conversationId: string;
  /** 本轮预算上限（估算口径）；0 表示不设上限 */
  budgetLimit: number;
  included: readonly ContextSection[];
  excluded?: readonly ExcludedSection[];
}

function entryOf(section: ContextSection, status: SectionStatus, reason?: string): ManifestEntry {
  return {
    id: section.id,
    provider: section.provider,
    priority: section.priority,
    tokens: section.tokens,
    status,
    ...(reason ? { reason } : {}),
    provenance: section.provenance,
  };
}

/**
 * 记账单：进 prompt 的片段在前，被排除的在后。
 *
 * 被排除的条目必须留在单子里——「少注入一条相关摘要」是静默失忆，用户无法察觉；
 * 记进 Manifest 才让它从事故变成可排查的日志（方案 §4.2 兜底规则四）。
 */
export function buildManifest(input: ManifestInput): ContextManifest {
  const used = input.included.reduce((sum, section) => sum + section.tokens, 0);
  return {
    conversationId: input.conversationId,
    budget: { limit: input.budgetLimit, used },
    entries: [
      ...input.included.map(section => entryOf(section, 'included')),
      ...(input.excluded ?? []).map(item => entryOf(item.section, item.status, item.reason)),
    ],
  };
}
