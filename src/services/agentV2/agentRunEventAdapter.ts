/**
 * agentRunEventAdapter.ts — 驱动器事件 → runtime 事件 + trace。
 *
 * 从 agentAnswerActor 拆出来：actor 的职责是跑一轮任务，「进度 UI 想看什么」是另一回事。
 * 事件 schema 一律不动——进度 UI（appEntry progressEventFrom）与评测采集器读的还是原来
 * 那几个 kind，换的只是发射点。
 */

import type { AgentRunEvent } from './agent/agentDriver';
import type { FrozenTaskPacket } from './agent/contextAssembly';
import { SEARCH_BOOK, SEARCH_WEB } from './agent/tools';
import type { TranscriptEntry } from './protocol';
import { emitRuntimeEvent } from './runtimeEvents';
import { CLOSURE_GUARD_KINDS } from './answer/finalizeAgentAnswer';
import { traceV2AgentLoop, traceV2Transcript } from './traceAdapter';

/** 事前范围里最多列几本书名，超过就只报总数（一行副标题装不下一整份书单） */
const SCOPE_SUMMARY_TITLE_LIMIT = 5;

/** 工具参数摘要：进度文案只展示 query / url，不外泄完整参数对象 */
export function summarizeToolArgs(argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson || '{}');
    if (typeof parsed !== 'object' || parsed === null) return '';
    const args = parsed as Record<string, unknown>;
    const value = args.query ?? args.url;
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

/**
 * 第一轮工具调用暴露出来的检索范围（C.3）。
 *
 * 范围判断内化进 prompt 之后，「模型到底决定搜哪几本」只有第一轮的 tool_calls 看得出来——
 * 这里读那一轮的参数拼展示串，零额外模型调用。不传 bookId = 在全部可检索的书内搜，不拼
 * 四十个书名（书单进不了一行副标题，也不是用户想看的信息）。
 */
function scopeSummaryOf(
  calls: ReadonlyArray<{ name: string; args: string }>,
  packet: FrozenTaskPacket,
): string {
  const titles: string[] = [];
  let allBooks = false;
  let web = false;
  for (const call of calls) {
    if (call.name === SEARCH_WEB) web = true;
    if (call.name !== SEARCH_BOOK) continue;
    const bookId = bookIdOf(call.args);
    if (!bookId) {
      allBooks = true;
      continue;
    }
    const title = `《${packet.bookTitles.get(bookId) ?? bookId}》`;
    if (!titles.includes(title)) titles.push(title);
  }
  const parts: string[] = [];
  if (allBooks) parts.push(`全部可检索的书（${packet.searchableBookIds.length} 本）`);
  else if (titles.length > 0) parts.push(titles.join('、'));
  if (web) parts.push('联网');
  return parts.join(' + ');
}

/**
 * 事前范围（research_loop_started 的 scopeSummary）：本轮**沙箱**里的书，不是整份书目。
 *
 * 曾经这条按「焦点 ∪ 全库清单（最多 40 本）」拼：范围被收窄到 3 本时用户看到的却是 40 个书名；
 * 而模型首轮直接作答（不调工具）时 research_scope_decided 根本不会发，这条错的就是用户唯一
 * 看到的范围。书多到列不下时沿用 scopeSummaryOf 的说法（「全部可检索的书（N 本）」），
 * 不新造第二种文案风格——书单进不了一行副标题，也不是用户想看的信息。
 */
export function sandboxScopeSummary(packet: FrozenTaskPacket): string {
  const ids = packet.searchableBookIds;
  if (ids.length === 0) return '无可检索的书（仅联网）';
  if (ids.length > SCOPE_SUMMARY_TITLE_LIMIT) return `全部可检索的书（${ids.length} 本）`;
  return ids.map(id => `《${packet.bookTitles.get(id) ?? id}》`).join('、');
}

function bookIdOf(argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson || '{}');
    if (typeof parsed !== 'object' || parsed === null) return '';
    const bookId = (parsed as Record<string, unknown>).bookId;
    return typeof bookId === 'string' ? bookId.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 驱动器事件 → runtime 事件的适配器（带一次性的范围外显）。
 *
 * 之所以要工厂而不是纯函数：research_scope_decided 每次运行只发一次，去重位得挂在这一次
 * 运行上。第一轮直接 final_answer（不调工具）时不发——那时没有「范围」这回事，三阶段卡
 * 靠 hasContent 推进，不会留白。
 */
export function createDriverEventAdapter(
  packet: FrozenTaskPacket,
  researchSessionId: string,
  emit: (event: Parameters<typeof emitRuntimeEvent>[2]) => void,
): (event: AgentRunEvent) => void {
  let scopeEmitted = false;
  return event => {
    if (
      !scopeEmitted
      && event.type === 'model_call'
      && event.round === 1
      && event.decision.kind === 'tool_calls'
    ) {
      const scopeSummary = scopeSummaryOf(event.decision.calls, packet);
      // 一个工具都认不出来时不发空事件：宁可退回 loop_started 的兜底文案
      if (scopeSummary) {
        scopeEmitted = true;
        emit({ type: 'research_scope_decided', scopeSummary });
      }
    }
    adaptDriverEvent(event, researchSessionId, emit);
  };
}

/**
 * 驱动器事件 → runtime 事件 + trace。事件 schema 一律不动：进度 UI（appEntry
 * progressEventFrom）与评测采集器读的还是原来那几个 kind，只是发射点换了人。
 *
 * 轮次口径：驱动器的 round 从 1 起，runtime 的 turnIndex 从 0 起（progressEventFrom 会 +1
 * 展示），这里减一对齐，不改事件语义。
 */
function adaptDriverEvent(
  event: AgentRunEvent,
  researchSessionId: string,
  emit: (event: Parameters<typeof emitRuntimeEvent>[2]) => void,
): void {
  switch (event.type) {
    case 'round_started':
      emit({ type: 'research_turn_started', turnIndex: event.round - 1 });
      break;
    case 'model_call': {
      const entry: TranscriptEntry = {
        kind: 'assistant',
        turnIndex: event.round - 1,
        ordinal: 0,
        toolCalls: event.decision.kind === 'tool_calls'
          ? event.decision.calls.map((call, index) => ({
              toolUseId: `agent_${event.round}_${index}`,
              tool: call.name,
              input: { args: call.args },
            }))
          : [],
      };
      traceV2Transcript(researchSessionId, entry);
      break;
    }
    case 'tool_result':
      emit({
        type: 'research_tool_finished',
        tool: event.tool,
        status: event.resultCount > 0 ? 'ok' : 'empty',
        summary: summarizeToolArgs(event.args),
        hits: event.resultCount,
      });
      // 导入结果单独走一条事件：进度行说的是「这次工具跑完了」，这条说的是
      // 「处理了几项、其中哪几本已经在架上可以点开」，不该挤进同一个 hits 计数里。
      // 一项都没落地（全失败/全转后台）也要发——过程卡要照它把「检索」措辞换成「导入」
      if (event.importProcessed !== undefined) {
        emit({
          type: 'books_imported',
          processed: event.importProcessed,
          books: event.importedBooks ?? [],
        });
      }
      // 大纲变更同理：进度行只说「提交处理完了」，改了什么、哪几项等确认由这条事件承担
      if (event.outlineChange) emit({ type: 'outline_changed', change: event.outlineChange });
      // 回执落 trace 的口径：有证据就记别名（`src_N` 是后续引用校验的抓手），没证据就记
      // 模型真正读到的那段回执。只记别名会让 scope_denied / import_denied / 零命中 /
      // 参数错误在 trace 里长得一模一样——全是空字符串，而那正是最该看清的几种返回。
      traceV2Transcript(researchSessionId, {
        kind: 'tool_result',
        turnIndex: event.round - 1,
        ordinal: 1,
        toolUseId: `agent_${event.round}_${event.tool}`,
        content: event.evidenceAliases.length > 0
          ? event.evidenceAliases.join('、')
          : event.resultPreview,
      });
      break;
    case 'guard':
      if (CLOSURE_GUARD_KINDS.has(event.kind)) {
        emit({ type: 'research_forced_closure', reason: event.kind, turnIndex: event.round - 1 });
      }
      // dedup 拦截没有对应的 runtime 事件（进度 UI 不该展示「这次调用被去重吞了」），
      // 但它是「模型原地打转」的唯一证据，落 trace
      traceV2AgentLoop(researchSessionId, {
        stage: 'guard',
        kind: event.kind,
        detail: event.detail,
        round: event.round,
      });
      break;
    case 'context_compiled':
      // 只落 trace，不发 runtime 事件：Manifest 带内部 message/evidence id，
      // 而 runtime 事件是给进度 UI 看的、禁止携带内部 id
      traceV2AgentLoop(researchSessionId, { stage: 'context_manifest', manifest: event.manifest });
      break;
    case 'tool_context_compacted':
      // 同 context_compiled：只落 trace。回执带 toolCallId 这类内部 id，
      // 而且「上下文被压过」是工程侧的记账，不是进度 UI 该展示的事
      traceV2AgentLoop(researchSessionId, {
        stage: 'tool_context_compacted',
        round: event.round,
        receipts: event.receipts,
        beforeTokens: event.beforeTokens,
        afterTokens: event.afterTokens,
      });
      break;
    case 'exit_check':
      traceV2AgentLoop(researchSessionId, { stage: 'exit_check', ...event.result });
      break;
    case 'final':
      traceV2AgentLoop(researchSessionId, {
        stage: 'final',
        status: event.kind,
        rounds: event.rounds,
        usageTotal: event.usageTotal,
        ...(event.message ? { message: event.message } : {}),
      });
      break;
    default:
      break;
  }
}
