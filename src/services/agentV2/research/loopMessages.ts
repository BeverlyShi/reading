/**
 * research/loopMessages.ts — 工具结果渲染（BEV-372）
 *
 * renderSearchToolResult / renderStructuredRejection 是**生产**路径：tool_result 文本由它们
 * 确定性渲染后落 transcript（loopLand.ts），Evidence Revision 与展示都以此为准。
 *
 * assembleMessages 则只剩 **dev-only** 消费方：阶段 6 删除旧 Researcher 决策面后，生产链路不
 * 再把 transcript 组装成模型消息，只有 Prompt 实验台（services/__evals__/researchPromptLab.ts）
 * 仍用它重放历史研究轮。保留原因与取舍见 research/researcherPrompt.ts 头注释。
 */

import type { LlmMessage } from '../../llm/types';
import type { ResearchSessionV2, SearchToolResult, TranscriptEntry } from '../protocol';
import { RESEARCHER_SYSTEM_PROMPT, buildContractSummary } from './researcherPrompt';
import { publishedDateTag } from './tools/toolResultView';

/**
 * transcript → 模型可见消息序列。system + 冻结契约摘要 + 逐轮 assistant/tool 消息。
 *
 * **dev-only**（见文件头注释）：唯一消费方是 Prompt 实验台。消息前缀逐字节稳定的老约束因此
 * 只剩历史意义——实验台是一次性单轮调用、不落库、不参与任何真实会话的缓存前缀。
 */
export function assembleMessages(
  session: ResearchSessionV2,
  transcript: TranscriptEntry[],
  systemPrompt: string = RESEARCHER_SYSTEM_PROMPT,
): LlmMessage[] {
  const messages: LlmMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: buildContractSummary(session) },
  ];
  for (const entry of transcript) {
    if (entry.kind === 'assistant') {
      messages.push({
        role: 'assistant',
        content: entry.text ?? null,
        tool_calls: entry.toolCalls.map(call => ({
          id: call.toolUseId,
          type: 'function',
          function: { name: call.tool, arguments: JSON.stringify(call.input) },
        })),
      });
    } else {
      messages.push({ role: 'tool', tool_call_id: entry.toolUseId, content: entry.content });
    }
  }
  return messages;
}

// [阶段 6 删除] buildCanonicalProgressMessage（阶段 3 给 Researcher 喂 canonical 快照的那条
//   user 消息）：唯一消费方是旧 Researcher 轮的消息组装，随旧决策面一并删除。Gate 拿的是
//   结构化 checkpoint，不读这段文本（P2-3：Action Resolver 已整体删除）。

/**
 * SearchToolResult → tool_result 的模型可见文本。状态 + 候选列表（alias/source/origin/snippet）
 * + searchAvailability/pageReadAvailability + 拒绝说明。确定性渲染：同一 SearchToolResult
 * 恒产出同一段文本（前缀稳定性依赖这一点——重放同一轮不会因渲染顺序/格式漂移而改变已发出
 * 的历史消息）。
 *
 * BEV-378：web 摘要现在恒 citable，[citable]/[not-citable] 标记对模型的信息量下降——
 * 改标候选来历：[snippet]=检索摘要（origin='search' 或缺省）、[page]=read_page 抽取产物
 * （origin='read_page'）、[book]=书内片段（candidates 里 book 候选不带 origin 字段）。
 *
 * P0-3B（BEV-368 §8.4）：候选带 contextNote 时额外渲染一行 `context_note [non-citable]:`——
 * 显式标签，不能只靠字段名暗示（防误引三处设防之一，另两处见 researcherPrompt.ts /
 * toolDefinitions.ts SEARCH_BOOKS_DESCRIPTION）。正文行（`- alias [tag] source: snippet`）
 * 格式不变，note 是附加信息，不重排/不替换既有结构，无 note 的候选（旧候选/web）渲染与
 * 改动前逐字节一致。snippet 为空串时省略冒号尾巴（`- alias [tag] source`），骨架候选章节
 * 标题已由 source 承载，不再重复空 snippet 冒号（渲染验收修复）。
 *
 * P0-4b（BEV-368 §8.5「模型可见预算」）：不再逐次展示剩余检索/读页次数（那是安全计数器，
 * 不是任务进度条，持续下降的数字会诱导模型把"用完预算"当成收口条件）。改为二值化的能力
 * 状态——available=本轮仍可发起该类调用，closure_required=预算已耗尽、下一轮将进入只能
 * submit_answer 的收口轮。内部精确计数（result.budgetRemaining）原样保留在
 * SearchToolResult 里，供 guard/trace/成本统计使用，只是不再字面渲染进模型可见文本。
 *
 * 特斯拉方案 3：web 候选（[snippet]/[page]）在来历标记后多一个日期标记——有 publishedAt 时
 * `[日期: 2026-08-07]`，缺省时 `[日期未知]`。缺省一定要显式写出来：省略会让模型默认候选是新的，
 * 于是「三个月前的收盘价」被当成「最新收盘价」输出（trace 实证的唯一一条内容错误回答）。
 * book 候选没有发布日期语义，渲染逐字不变。
 *
 * BEV-386 层 2：closure_required 不再只看预算余量——result.sourcesExhausted/
 * pageReadPermanentlyUnavailable（toolExecutor.ts 用与坍缩检测同源的 allSourcesExhausted
 * 判定）任一为真也判 closure_required，避免"拒绝消息说来源已耗尽，可用性却仍报 available"
 * 的自相矛盾（BEV-386 验收 trace 暴露的死循环根因之一）。
 */
export function renderSearchToolResult(result: SearchToolResult): string {
  const lines: string[] = [`status: ${result.status}`];
  if (result.rejection) {
    lines.push(`rejection: ${result.rejection.code} — ${result.rejection.message}`);
  }
  if (result.candidates.length > 0) {
    lines.push('candidates:');
    for (const c of result.candidates) {
      const tag = c.origin === 'read_page' ? 'page' : (c.origin === 'search' ? 'snippet' : 'book');
      const locator = c.locatorHint ? ` · ${c.locatorHint}` : '';
      const snippetSuffix = c.snippet ? `: ${c.snippet}` : '';
      // 方案 3：web 候选恒带日期标记（未知也要显式写出来），book 候选没有发布日期语义不带。
      const date = tag === 'book' ? '' : ` ${publishedDateTag(c.publishedAt)}`;
      lines.push(`- ${c.alias} [${tag}]${date} ${c.source}${locator}${snippetSuffix}`);
      // P0-3B：non-citable 导航说明，独立一行、显式标签——不得被误读为可引用正文。
      if (c.contextNote) {
        lines.push(`  context_note [non-citable]: ${c.contextNote}`);
      }
    }
  }
  // BEV-377 P0-1：直读命中的断言性提示，渲染在候选列表之后、budgetRemaining 之前——只在
  // toolExecutor 判定"全部命中都来自直读"时才存在，渲染逻辑本身不做任何额外判断。
  if (result.notice) {
    lines.push(`notice: ${result.notice}`);
  }
  const searchAvailable = result.budgetRemaining.searchCalls > 0 && !result.sourcesExhausted;
  const pageReadAvailable = result.budgetRemaining.pageReads > 0 && !result.pageReadPermanentlyUnavailable;
  lines.push(
    `searchAvailability: ${searchAvailable ? 'available' : 'closure_required'}, `
    + `pageReadAvailability: ${pageReadAvailable ? 'available' : 'closure_required'}`,
  );
  // BEV-368 方案 D：交付层上下文（短书全文 / 长书邻接 chunk）单独成段，附在候选列表之后——
  // 展示层内容，不是引用锚点，模型引用仍只能用 candidates 里的 alias。
  if (result.contextText) {
    lines.push('', result.contextText);
  }
  return lines.join('\n');
}

/** unknown_tool / research_ended 结构化拒绝的 tool_result 文本，渲染形状与 renderSearchToolResult 对齐 */
export function renderStructuredRejection(code: string, message: string): string {
  return `status: rejected\nrejection: ${code} — ${message}`;
}
