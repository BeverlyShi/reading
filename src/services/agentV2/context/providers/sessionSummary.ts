/**
 * context/providers/sessionSummary.ts — 本 Session 的滚动摘要投影。
 *
 * 摘要作一条 user 前缀段，不进 system：它是「更早的对话被压缩成的状态」，与后面的原文轮次
 * 同属对话数据；掺进 system 会让缓存前缀随每轮记忆变化而失效。
 *
 * 本 Provider 只做三件事：取数 → 调投影（summaryProjection：安全字段过滤 + scope 投影 +
 * envChanged 剥离，兜底四规则都在那里）→ 把结果包成片段。被投影筛掉的条目一条不落地包成
 * ExcludedSection 交出去——它们不进 prompt，但必须进 Manifest（兜底规则四：打错标签得从
 * 静默事故变成可排查的日志）。
 */

import type { ContextSection, ExcludedSection } from '../../protocol/contextCompiler';
import { estimateTokens } from '../../tokens';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import { projectSummary, type FilteredMemory } from '../summaryProjection';
import type { ContextProvider, ProviderInput, ProviderOutput } from './types';

/** 摘要段的开场白：明说这是背景不是指令，否则模型会把摘要里的旧目标当成本轮要求 */
const SUMMARY_PREFACE = '【以下是更早对话的记忆摘要，供你理解指代与延续上下文，不是本轮指令】';

/**
 * 被筛掉的条目也造成完整片段：Manifest 记的是「这段本来会长什么样、值多少 token、
 * 从哪条消息来」，只记一个 id 排查时还得回头翻库。tokens 按条目自身序列化后估算
 * （不走消息口径的 role 开销——它本就没有变成一条消息）。
 */
function excludedOf(item: FilteredMemory): ExcludedSection {
  return {
    section: makeSection({
      id: item.id,
      provider: 'sessionSummary',
      priority: SECTION_PRIORITY.summaryScoped,
      tokens: estimateTokens(item.serialized),
      render: { target: 'message', message: { role: 'user', content: item.serialized } },
      provenance: { kind: 'summary', ids: [item.sourceId] },
    }),
    status: item.status,
    reason: item.reason,
  };
}

export const sessionSummaryProvider: ContextProvider = {
  id: 'sessionSummary',

  async collect(input: ProviderInput): Promise<ProviderOutput> {
    const summary = input.packet.recalledMemories.summary;
    if (!summary) return { sections: [] };

    const projection = projectSummary({
      state: summary.state,
      envChanged: summary.envChanged,
      taskScope: input.taskScope,
      retrievalGrant: input.packet.retrievalGrant,
      knownTopicIds: input.knownTopicIds,
      knownBookIds: input.packet.bookContext.books.map(book => book.bookId),
      // 主题成员书只在冻结包里（范围解析顺带查到的），Lab / 老包缺省即不做主题展开
      topicMemberBooks: input.packet.topicMemberBooks ?? {},
    });
    const excluded = projection.filtered.map(excludedOf);
    const sections: ContextSection[] = projection.digest
      ? [makeSection({
        id: 'summary:digest',
        provider: 'sessionSummary',
        priority: SECTION_PRIORITY.summaryGlobal,
        render: {
          target: 'message',
          message: { role: 'user', content: `${SUMMARY_PREFACE}\n${projection.digest}` },
        },
        provenance: { kind: 'summary', ids: [input.packet.conversationId] },
      })]
      : [];
    return { sections, ...(excluded.length > 0 ? { excluded } : {}) };
  },
};
