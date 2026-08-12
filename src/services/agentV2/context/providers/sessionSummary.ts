/**
 * context/providers/sessionSummary.ts — 本 Session 的滚动摘要投影。
 *
 * 摘要作一条 user 前缀段，不进 system：它是「更早的对话被压缩成的状态」，与后面的原文轮次
 * 同属对话数据；掺进 system 会让缓存前缀随每轮记忆变化而失效。
 *
 * 目前投影文本由接线层算好放进冻结包（agentAnswerActor.summaryDigest）。阶段 4 的
 * scope 投影与兜底四规则落在这个 Provider 内部，届时它会拆成按 scope 命中的多个片段。
 */

import type { ContextSection } from '../../protocol/contextCompiler';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider, ProviderInput } from './types';

/** 摘要段的开场白：明说这是背景不是指令，否则模型会把摘要里的旧目标当成本轮要求 */
const SUMMARY_PREFACE = '【以下是更早对话的记忆摘要，供你理解指代与延续上下文，不是本轮指令】';

export const sessionSummaryProvider: ContextProvider = {
  id: 'sessionSummary',

  async collect(input: ProviderInput): Promise<ContextSection[]> {
    const summaryText = input.packet.recalledMemories.summaryText;
    if (!summaryText) return [];
    return [makeSection({
      id: 'summary:digest',
      provider: 'sessionSummary',
      priority: SECTION_PRIORITY.summaryGlobal,
      render: {
        target: 'message',
        message: { role: 'user', content: `${SUMMARY_PREFACE}\n${summaryText}` },
      },
      provenance: { kind: 'summary', ids: [input.packet.conversationId] },
    })];
  },
};
