/**
 * agent/toolContextCompactor.ts — 工具上下文压缩（上下文架构 阶段 5，方案 §4.5）
 *
 * Agent Loop 跑到后半程时，前面几轮的工具原文原封不动挂在 messages 里、每轮重发一遍。
 * 这里做的是：**旧工具结果换成回执（receipt），原文留在 Tool Trace 缓存，模型需要时用
 * read_evidence 捞回来**。
 *
 * 三条不能碰的红线：
 *  1. 绝不删消息。带 tool_calls 的 assistant 与它的 tool result 必须成对存在，删任一边
 *     下一轮直接 400；压缩只换 tool 消息的 content。
 *  2. 只压已落缓存的 toolCallId。回执承诺「可以捞回来」，捞不回来的回执是在骗模型——
 *     缓存写失败的那一轮原文照留（cached 由驱动器维护，写成功才加进去）。
 *  3. 只动工具原文。system / 摘要 / 近期原文 / 本轮问题归 Provider 流水线与预算表管
 *     （contextBudget 的优先级表里工具原文本就是最低档），压完仍超阈值也就到此为止。
 *
 * 纯函数、零 IO：能不能压由入参 cached 说了算，落盘与回读都在别处。
 */

import type { LlmMessage } from '../../llm/types';
import { clampText, estimateMessagesTokens } from '../tokens';

/** 回执里结果摘要的上限（估算口径）。够模型认出「这次查过什么、结论大概是什么」即可，
 *  真要逐字原文有 read_evidence——摘要写长了，压缩就白做了。 */
const RECEIPT_SUMMARY_MAX_TOKENS = 120;

/** 工具原文里的证据别名形如 `[src_12]`，回执要把它们原样列出来，模型才知道旧编号还有效 */
const ALIAS_PATTERN = /\[(src_\d+)\]/g;

/**
 * 回执文本的机器可识别抬头。驱动器每轮开头都压一次，而压缩对象是「除最近 N 组之外的全部组」——
 * 第 5 轮压过的组第 7 轮还在这个范围里，不认出来就会被**二次压缩**：那时拿去解析别名的是回执
 * 文本（别名那行写的是「证据别名：src_1、src_2」，没有方括号），ALIAS_PATTERN 一个都匹配不到，
 * 回执被改写成「证据别名：无」，模型据以引用的 src_N ↔ 调用映射就此丢失。
 * 渲染与识别共用这一份常量：两处各写一份字面量，改了一处就再也认不出来。
 */
const RECEIPT_HEADER_PREFIX = '[已压缩的工具结果';

/** 这条 tool 消息是不是上一轮压出来的回执（回执不再参与压缩） */
function isReceipt(content: string): boolean {
  return content.startsWith(RECEIPT_HEADER_PREFIX);
}

export interface EvidenceReceipt {
  toolCallId: string;
  toolName: string;
  evidenceAliases: string[];
  resultSummary: string;
  /**
   * 本轮尚未解决的问题。本期没有可靠来源——要判断「这次检索没回答上什么」得再跑一次模型，
   * 那是另一笔成本与另一处失真。恒为空数组：这是留给将来的位，现在不编。
   */
  unresolvedQuestions: string[];
  rehydratable: boolean;
}

export interface CompactionResult {
  messages: LlmMessage[];
  /** 本次压掉的组，供 Manifest / trace 记账 */
  compacted: EvidenceReceipt[];
  /** 压缩前后的估算 token */
  before: number;
  after: number;
}

export interface CompactOptions {
  /** 保留原文的最近工具组数 */
  keepRecentGroups: number;
  /** 下一轮预计输入超过它才压；0 = 不压 */
  thresholdTokens: number;
  /** 哪些 toolCallId 确实落进了缓存——没落的不压 */
  cached: ReadonlySet<string>;
}

/** 一个工具组：一条带 tool_calls 的 assistant + 紧随其后属于它的全部 tool 消息（按下标记） */
interface ToolGroup {
  assistantIndex: number;
  toolIndexes: number[];
}

/** 扫出全部工具组。中间夹了非 tool 消息即视为该组结束——配对只认「紧随其后」 */
function collectGroups(messages: readonly LlmMessage[]): ToolGroup[] {
  const groups: ToolGroup[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue;
    const toolIndexes: number[] = [];
    let cursor = i + 1;
    while (cursor < messages.length && messages[cursor].role === 'tool') {
      toolIndexes.push(cursor);
      cursor += 1;
    }
    groups.push({ assistantIndex: i, toolIndexes });
  }
  return groups;
}

/** 从工具原文里捞出它产出的证据别名（去重保序）。别名是模型引用的钥匙，回执必须带全 */
function aliasesIn(content: string): string[] {
  const found = new Set<string>();
  for (const match of content.matchAll(ALIAS_PATTERN)) found.add(match[1]);
  return [...found];
}

function toolNameOf(assistant: LlmMessage, toolCallId: string): string {
  const call = assistant.tool_calls?.find(item => item.id === toolCallId);
  return call?.function.name ?? '未知工具';
}

/**
 * 回执文本。写清「这是什么、产出了哪些别名、大概说了什么、怎么把原文捞回来」四件事——
 * 模型只会照着 tool 消息里读到的说明去做，回执里不写取回方式，它就只能重新搜一遍。
 */
function renderReceipt(receipt: EvidenceReceipt): string {
  const aliases = receipt.evidenceAliases.length > 0 ? receipt.evidenceAliases.join('、') : '无';
  const tail = receipt.rehydratable
    ? `需要这次的完整原文时，调用 read_evidence，参数 toolCallId="${receipt.toolCallId}"。`
    : '这次的完整原文已不可回读，以上摘要即全部可用信息，不要为它调用 read_evidence。';
  return [
    `${RECEIPT_HEADER_PREFIX} · toolCallId=${receipt.toolCallId} · 工具=${receipt.toolName}]`,
    `证据别名：${aliases}（编号仍然有效，可继续引用）`,
    `结果摘要：${receipt.resultSummary}`,
    tail,
  ].join('\n');
}

/**
 * 把旧工具结果压成回执。未超阈值时原样返回（一个字节都不动），`compacted` 为空。
 *
 * 触发依据是**下一轮预计 input tokens**（现算，estimateMessagesTokens），不是累计 usage：
 * 累计用量回答不了「这一轮要发多大一坨」这个唯一相关的问题。
 */
export function compactToolContext(
  messages: readonly LlmMessage[],
  opts: CompactOptions,
): CompactionResult {
  const before = estimateMessagesTokens([...messages]);
  if (opts.thresholdTokens <= 0 || before <= opts.thresholdTokens) {
    return { messages: [...messages], compacted: [], before, after: before };
  }

  const groups = collectGroups(messages);
  const keep = Math.max(0, opts.keepRecentGroups);
  // 最近 keep 组保留原文，更早的组才是压缩对象
  const targets = groups.slice(0, Math.max(0, groups.length - keep));
  if (targets.length === 0) {
    return { messages: [...messages], compacted: [], before, after: before };
  }

  const next = [...messages];
  const compacted: EvidenceReceipt[] = [];
  for (const group of targets) {
    const assistant = messages[group.assistantIndex];
    for (const index of group.toolIndexes) {
      const message = messages[index];
      const toolCallId = message.tool_call_id ?? '';
      // 没落缓存的原样留着（红线 2）：护栏去重回灌的 tool 消息、缓存写失败的那次都在此列
      if (!toolCallId || !opts.cached.has(toolCallId)) continue;
      const content = message.content ?? '';
      // 已经是回执的不再压第二次：再压一次只会把别名与摘要都压没（见 RECEIPT_HEADER_PREFIX）
      if (isReceipt(content)) continue;
      const receipt: EvidenceReceipt = {
        toolCallId,
        toolName: toolNameOf(assistant, toolCallId),
        evidenceAliases: aliasesIn(content),
        resultSummary: clampText(content, RECEIPT_SUMMARY_MAX_TOKENS).text,
        unresolvedQuestions: [],
        // 恒 true：上面已经把没落缓存的挑出去了。false 分支留在渲染里，是为了将来若允许
        // 「明知捞不回来也要压」时，回执至少不会撒谎，而不是因为现在会走到那条路
        rehydratable: true,
      };
      // 换 content 不换消息本身：tool_call_id 原样保留，配对关系一动不动
      next[index] = { ...message, content: renderReceipt(receipt) };
      compacted.push(receipt);
    }
  }

  return {
    messages: next,
    compacted,
    before,
    after: compacted.length > 0 ? estimateMessagesTokens(next) : before,
  };
}
