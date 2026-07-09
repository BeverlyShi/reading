/**
 * aiChatHistory.ts — 对话历史清洗（历史污染 · 第 0 步落地①，设计见 agent-loop-state 活文档 §04）
 *
 * bug 本质：连续多轮后历史里攒了一堆自己过去的长答案（每条数千字、带完整引用标记），
 * 模型「信旧答案胜过信书」——该查不查、照抄旧引用伪装有据、旧编号错位跳转。
 * 对策（只影响送给 LLM 的 messages，不动 DB 存储与 UI 展示）：
 *   1. 剥掉 assistant 旧回答里的引用标记 —— 让「记忆里没有可抄的引用」真正成立，
 *      堵死「照抄旧引用伪装本轮有据」+「旧编号对不上新一轮 sources 跳错位置」两个洞；
 *   2. 截断超长旧回答 —— 污染载体是旧答案「长」（整段书内框架/数字/结论），不是轮数「多」，
 *      故不砍 HISTORY_ROUNDS（砍轮数伤指代消解/「总结刚聊了啥」等记忆的合法用途）；
 *   3. 用户提问原样保留。
 *
 * 纯函数模块：只依赖类型，不依赖任何运行时服务（可零 mock 单测）。
 */

import type { LlmMessage } from './llm/types';
import type { AIChatMessage } from './aiChatService';

/**
 * BEV-155：引用标记正则（单一事实源，aiChatService re-export 保持既有导入面）。
 * 匹配 [段落 N] 或 [段落 N："片段"]（中英文引号/冒号均可）。
 */
export function citationMarkerRegExp(): RegExp {
  return /\[段落\s*(\d+)(?:\s*[:：]\s*["“]([^"”\n]*)["”])?\s*\]/g;
}

/** BEV-322 S5-③：E 编号标记正则。 */
export function evidenceMarkerRegExp(): RegExp {
  return /\[\s*E\s*(\d+)\s*\]/g;
}

/**
 * 宽松兜底：跨书 [段落 N · 《书名》] 及其它同方括号变体（严格正则只认标准两形态）。
 * 不跨行（历史里跨行的残缺标记本就解析不出引用，无伪装能力，留着无害）。
 */
const LOOSE_CITATION_RE = /\[段落\s*\d+[^\]\n]*\]/g;

const LOOSE_EVIDENCE_RE = /\[\s*E[^\]\n]*\]/g;

/** assistant 旧回答进 LLM 记忆的长度上限（字符）。留开头——中文长答案的论点通常前置。 */
export const HISTORY_ASSISTANT_MAX_CHARS = 300;

/** 截断标记：顺带一句 grounding 提醒，把「别信旧答案」写在被截断的现场。 */
const TRUNCATION_SUFFIX = '……〔更早回答的后文已省略；若需其中的事实，请重新检索原文〕';

/** 单条清洗的统计（喂给 trace 打点） */
export interface HistorySanitizeStats {
  /** 剥除的引用标记总数（跨全部 assistant 历史消息） */
  strippedMarkers: number;
  /** 被截断的 assistant 历史消息条数 */
  truncatedMessages: number;
}

/** 剥掉文本里的引用标记（严格形态 + 宽松兜底），并归并剥除后残留的连续空格。 */
export function stripCitationMarkers(text: string): { text: string; count: number } {
  let count = 0;
  const strip = (s: string, re: RegExp): string =>
    s.replace(re, () => {
      count++;
      return '';
    });
  let out = strip(text, citationMarkerRegExp());
  out = strip(out, LOOSE_CITATION_RE);
  out = strip(out, evidenceMarkerRegExp());
  out = strip(out, LOOSE_EVIDENCE_RE);
  // 标记常缀在句尾标点后，剥除后可能留下成串空格；只归并空格/制表符，不动换行结构
  out = out.replace(/[ \t]{2,}/g, ' ');
  return { text: out, count };
}

/** 超过上限的旧回答截断到开头 HISTORY_ASSISTANT_MAX_CHARS 字 + 截断标记。 */
export function truncateLongAnswer(text: string): { text: string; truncated: boolean } {
  if (text.length <= HISTORY_ASSISTANT_MAX_CHARS) return { text, truncated: false };
  return { text: text.slice(0, HISTORY_ASSISTANT_MAX_CHARS) + TRUNCATION_SUFFIX, truncated: true };
}

/**
 * 历史消息 → 送 LLM 的 messages：user 原样；assistant 先剥引用、再截长。
 * 调用处：aiChatService.sendMessage 构建 messages（探测轮与作答轮共用同一份 convo，一处清洗全程生效）。
 */
export function sanitizeHistoryForLlm(
  history: AIChatMessage[],
): { messages: LlmMessage[]; stats: HistorySanitizeStats } {
  const stats: HistorySanitizeStats = { strippedMarkers: 0, truncatedMessages: 0 };
  const messages: LlmMessage[] = history.map(m => {
    if (m.role !== 'assistant') return { role: m.role, content: m.content };
    const stripped = stripCitationMarkers(m.content);
    stats.strippedMarkers += stripped.count;
    const cut = truncateLongAnswer(stripped.text);
    if (cut.truncated) stats.truncatedMessages++;
    return { role: m.role, content: cut.text };
  });
  return { messages, stats };
}
