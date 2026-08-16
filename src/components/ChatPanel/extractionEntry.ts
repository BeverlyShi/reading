/**
 * ChatPanel/extractionEntry.ts — 两个提炼入口的请求组装（大纲 2.0 · 阶段 4）
 *
 * 「提炼到画布」与头部「总结讨论」都不再走旧的两段式落卡链路，而是发起一次 Agent 提炼任务：
 * 一句用户消息 + 一份冻结的 extraction 载荷（PRD 13.3 的点击入口），此后与对话入口完全汇合。
 *
 * 两者只差**范围谁来圈**：
 *  - 单条回答：用户点的就是那一条，sourceMessageIds 在这里定死（连同它的提问一起给，
 *    只给回答会让模型看不到「在回答什么问题」，提炼出的观点容易脱离语境）；
 *  - 总结讨论：语义上等于用户说「总结我们刚才的讨论」，边界（上次总结以来）由模型用
 *    read_conversation 自己圈——那是它比前端更懂的事，故 sourceMessageIds 留空。
 *
 * 纯函数、零 IO：入口按钮只管把这份东西交给现有的 sendChat（→ appEntry 冻结进 request）。
 */

import type { AgentExtraction } from '@/services/agentV2/protocol';

/** 消息摘要进用户消息时的长度上限——只为指认「哪一条」，不是把回答再抄一遍。 */
const QUOTE_MAX_CHARS = 40;

export interface OutlineExtractionEntry {
  /** 落进对话的用户消息（用户看得见，也是模型理解意图的正文）。 */
  text: string;
  /** 随 request 冻结的提炼载荷。 */
  extraction: AgentExtraction;
}

/** 压成一行的开头片段（换行会让引用块在气泡里散架）。 */
function digestOf(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > QUOTE_MAX_CHARS ? `${flat.slice(0, QUOTE_MAX_CHARS)}…` : flat;
}

/**
 * 单条回答的「提炼到画布」。sourceMessageIds 给「提问 + 回答」两条：提问是这段判断的语境，
 * 模型据此才知道这条回答在回答什么。取不到提问（历史缺失 / 首条即回答）时只给回答。
 */
export function extractionEntryForMessage(
  topicId: string,
  message: { id: string; content: string },
  questionMessageId?: string | null,
): OutlineExtractionEntry {
  const sourceMessageIds = questionMessageId ? [questionMessageId, message.id] : [message.id];
  return {
    text: `请把这条回答提炼到画布：「${digestOf(message.content)}」`,
    extraction: { topicId, sourceMessageIds },
  };
}

/**
 * 头部「总结讨论」。不冻结消息范围——把「总结刚才的讨论」当成用户的原话交给模型，
 * 由它用 read_conversation 圈定「上次总结以来」的那一段（PRD 13.3 对话入口口径）。
 * 仍带 extraction 载荷：目标主题是点击那一刻确定的，且据此预载大纲骨架、放行写工具。
 */
export function extractionEntryForDiscussion(topicId: string): OutlineExtractionEntry {
  return {
    text: '总结我们刚才的讨论，把新的判断提炼到画布（上次总结之后的部分）。',
    extraction: { topicId, sourceMessageIds: [] },
  };
}
