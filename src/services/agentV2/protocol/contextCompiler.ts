/**
 * protocol/contextCompiler.ts — 上下文编译层协议（上下文架构方案 §4.4）
 *
 * 编译器把「这一轮哪些材料摆上桌」拆成一组自描述的片段（ContextSection）：每个片段自带
 * **内容、优先级、token 数、出处**四样东西。于是预算阶段只需按优先级从低到高砍，
 * Manifest 也只是最终片段列表的序列化——「这一轮 prompt 为什么长这样」不必另建记账逻辑。
 *
 * 本文件只定义形状：组装在 context/contextCompiler.ts，各来源在 context/providers/。
 * 对 llm/types 只有类型依赖——片段的终点就是模型消息，绕开它反而要另造一份同形结构。
 */

import type { LlmMessage } from '../../llm/types';

/**
 * 片段出处：Manifest 靠它把「这段为什么在 prompt 里」追回原材料。
 * ids 的含义随 kind 变（message id / 证据别名 / toolCallId），故不再细分成多个类型。
 */
export interface SectionSource {
  kind: 'static' | 'runtime' | 'summary' | 'message' | 'evidence' | 'tool_call';
  ids?: string[];
}

/**
 * 片段的渲染目标。
 * - `system`：并进那一条 system 消息，多个片段按顺序以空行相接；
 * - `message`：单独成为一条模型消息，按片段顺序排在 system 之后。
 */
export type SectionRender =
  | { target: 'system'; text: string }
  | { target: 'message'; message: LlmMessage };

export interface ContextSection {
  /** 片段标识，形如 `summary:digest` / `turn:msg_12`；同一轮编译内唯一 */
  id: string;
  /** 产出它的 Provider id */
  provider: string;
  /** 裁剪优先级，数字越小越先被牺牲（表见 context/contextBudget.ts） */
  priority: number;
  /** 估算 token（tokens.ts 口径）；预算判定与 Manifest 记账共用这一个数 */
  tokens: number;
  render: SectionRender;
  provenance: SectionSource;
}

/**
 * 片段的最终去向。
 * `filtered_scope` 与 `dropped_budget` 分开记：前者是「按范围判定不相关」，后者是
 * 「相关但装不下」——排查失忆问题时这两件事的处置完全不同（见方案 §4.2 兜底四规则）。
 */
export type SectionStatus = 'included' | 'dropped_budget' | 'filtered_scope';

/** 被排除的片段及其原因；status 区分「按范围过滤」与「装不下」 */
export interface ExcludedSection {
  section: ContextSection;
  status: Exclude<SectionStatus, 'included'>;
  reason?: string;
}

export interface ManifestEntry {
  id: string;
  provider: string;
  priority: number;
  tokens: number;
  status: SectionStatus;
  /** 非 included 时的原因说明，供排查「为什么这条没进去」 */
  reason?: string;
  provenance: SectionSource;
}

/**
 * 一轮编译的记账单。**只记元数据，不记 prompt 正文**：prompt 是现算的派生物，
 * 有疑问时拿 Manifest 对着原材料复现，不让它成为第二份事实源（方案 §4 数据分层原则）。
 */
export interface ContextManifest {
  conversationId: string;
  /** 预算上限与实际用量（估算口径）；limit 为 0 表示本轮不设上限 */
  budget: { limit: number; used: number };
  entries: ManifestEntry[];
}

/** 编译产物：执行核拿到它就能直接发请求，不再自己拼任何一段上下文 */
export interface CompiledAgentContext {
  systemPrompt: string;
  messages: LlmMessage[];
  /** 本轮政策裁剪后模型可见的工具（OpenAI function schema） */
  tools: object[];
  manifest: ContextManifest;
}
