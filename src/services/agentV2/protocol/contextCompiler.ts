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
export type SectionStatus =
  | 'included'
  /** 相关，但这一轮装不下 */
  | 'dropped_budget'
  /** 按本轮范围/环境判定不适用（scope 未命中、环境已切换） */
  | 'filtered_scope'
  /**
   * 没通过可信度校验（provenance/validation）——与范围无关。
   * 单列一档而不是并进 filtered_scope：把「信不过」记成「范围不对」，排查失忆时会把人
   * 引去查 scope 标签，而真正的原因在摘要写入侧。
   */
  | 'filtered_untrusted';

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

/**
 * 本轮的检索范围解析结果（方案 §4.3）。
 *
 * 冻结的是**解析的结果，不是解析的过程**：提问瞬间解析一次写进冻结包，Agent Loop 内不再
 * 重算，用户中途翻页/切主题也不影响本轮——同一 operationId 重放必须拿到同一个范围，否则
 * 幂等重跑会给出另一份答案。
 *
 * 三个 mode 说的是「这个范围是怎么来的」，不是「范围有多大」：
 * - `explicit`：用户在问题里点了名（「主题 A 和 B 里怎么说的」），压过当前环境；
 * - `current_environment`：用的是环境指代（「这本书」「这个主题」），范围取自发送时冻结的
 *   焦点，而不是模型自己认领的 id；
 * - `library`：问题里没有任何范围指代，或解析失败/有歧义降级——放开全书架。
 */
export interface TaskScope {
  /**
   * ⚠️ 这里的 topicId 是**研究主题**（projects.id，画布工作台里的一行研究），
   * 不是书架分类标签 topics.id——两张表同名不同物。字段名沿用 topicIds 是协议已定，
   * 别按名字联想去 topics 表里查真身（曾经就是这么查的，主题范围解析因此从没生效过）。
   */
  topicIds: string[];
  bookIds: string[];
  mode: 'explicit' | 'current_environment' | 'library';
}

/**
 * 本轮的检索授权。**权限在 tool runtime 强制执行**（toolRuntime 按 allowedBookIds 拦
 * bookId），system prompt 只解释行为——prompt 说服不了幻觉，白名单可以。
 *
 * 两个字段是**硬边界与软偏好**，别混用：
 *
 * - `allowedBookIds`：工具真的能碰哪些书。**恒等于本次全部可检索的书**，不随范围收窄——
 *   「这一轮该搜哪本」是模型自己在循环里的判断（system prompt 明确要求它把选定范围体现在
 *   第一轮工具调用上），不该由一次前置解析替它决定。留着这个字段是因为它仍然挡幻觉 id：
 *   模型编一个不存在的 bookId 出来，照样返回 scope_denied。
 * - `preferredBookIds`：范围解析算出的**本轮取材偏好**（主题展开后的并集），
 *   即改造前的沙箱。它现在只有两个用途：渲进 prompt 当建议，以及给摘要投影当判据。
 *   **它不是权限**，模型搜偏了不会被拦。
 *
 * 为什么摘要投影必须读 preferredBookIds 而不是 allowedBookIds：投影拿它与条目 scope 求交
 * （summaryProjection.queryScopeOf），而 allowedBookIds 现在恒等于全书架——拿它求交等于
 * 每条带 bookId 的记忆都命中，范围投影会**静默失效**。
 */
export interface RetrievalGrant {
  /** 硬边界：工具能碰的书 id 全集，恒等于本次全部可检索的书 */
  allowedBookIds: string[];
  /** 软偏好：范围解析算出的本轮取材倾向（改造前的沙箱），不强制 */
  preferredBookIds: string[];
  webAllowed: boolean;
}

/** 编译产物：执行核拿到它就能直接发请求，不再自己拼任何一段上下文 */
export interface CompiledAgentContext {
  systemPrompt: string;
  messages: LlmMessage[];
  /** 本轮政策裁剪后模型可见的工具（OpenAI function schema） */
  tools: object[];
  manifest: ContextManifest;
}
