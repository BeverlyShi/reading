/**
 * context/providers/recentTurns.ts — 本 Session 的近期原文。
 *
 * 记忆有两个来源，二选一而非叠加：
 *  - recalledMemories.recentTurns（生产路径，见 agentAnswerActor.recalledMemoriesFor）已经
 *    包含最近若干轮原文，其中必然含 lastQaPair 那一对——两个都注入就是逐字双份，故
 *    recentTurns 非空时 lastQaPair 让位（前者严格更全，且保持真实的 user/assistant 交替形态）；
 *  - recentTurns 为空（Lab 观测壳、单测、以及会话确实只有一轮时）退回 lastQaPair 的老形态。
 *
 * 轮数与 token 上限由接线层在读库时就把关（trimRecentTurns），这里不再二次截断：
 * 同一件事在两处各有一套阈值，迟早对不上。
 */

import { v2CitationMarkerRegExp } from '../../../aiChatHistory';
import type { ContextSection } from '../../protocol/contextCompiler';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider, ProviderInput, ProviderOutput } from './types';

/**
 * 剥掉历史正文里的渲染后角标 [C n]。
 *
 * 那是交付给用户之后才有的形态（answer/renderAnswerV2.ts 把 src_N 渲成 [C n]），逐字回灌
 * 等于把它塞进模型的词汇表——本轮工具结果里的编号是 src_N，两套一混就写出 [C:src_5]
 * 这类杂交标记，晋升侧只能无声丢弃。剥离只动角标不动句子（同 stripDanglingMarkers 的纪律），
 * 角标前后的多余空格顺手收一下。
 */
export function stripRenderedCitationMarkers(text: string): string {
  if (!v2CitationMarkerRegExp().test(text)) return text;
  return text
    .replace(v2CitationMarkerRegExp(), '')
    .replace(/[ \t]+([。，、；：！？）.,;:!?)])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
}

function turnSection(
  id: string,
  role: 'user' | 'assistant',
  content: string,
  messageId?: string,
): ContextSection {
  return makeSection({
    id,
    provider: 'recentTurns',
    priority: SECTION_PRIORITY.recentTurns,
    render: { target: 'message', message: { role, content } },
    provenance: { kind: 'message', ...(messageId ? { ids: [messageId] } : {}) },
  });
}

export const recentTurnsProvider: ContextProvider = {
  id: 'recentTurns',

  async collect(input: ProviderInput): Promise<ProviderOutput> {
    const { recalledMemories, lastQaPair } = input.packet;
    if (recalledMemories.recentTurns.length > 0) {
      return {
        sections: recalledMemories.recentTurns.map((turn, index) => turnSection(
          // 环境切换标注这类合成轮没有库内消息，用序号占位，避免片段 id 互撞
          `turn:${turn.messageId ?? `synthetic_${index}`}`,
          turn.role,
          stripRenderedCitationMarkers(turn.content),
          turn.messageId,
        )),
      };
    }
    if (!lastQaPair) return { sections: [] };
    return {
      sections: [
        turnSection('lastQa:question', 'user', lastQaPair.question),
        turnSection('lastQa:answer', 'assistant', stripRenderedCitationMarkers(lastQaPair.answer)),
      ],
    };
  },
};
