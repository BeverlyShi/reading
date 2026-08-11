/**
 * agent/guards.ts — 循环护栏（硬切阶段 3，方案 §2.6）
 *
 * 护栏是**拦截者**，不是驱动者：它不决定下一步搜什么、也不判断证据够不够，只做三件事——
 * 拦下重复调用、数预算、在预算见底时逼一次收口。旧 loopGuard 的 noProgress /
 * MAX_GAP_TURNS / forced_closure 那一套防的是「Gate 原地打转」，agent 形态下没有 Gate，
 * 同一职责由「去重拦截 + 预算注入」承担。
 *
 * 纯模块：不做 IO、不发事件，事件由驱动器透传给调用方。
 */

import { FETCH_URL, SEARCH_BOOK, SEARCH_WEB } from './tools';
import { DEFAULT_AGENT_LIMITS, type AgentLimits } from './limits';

export type AgentGuardKind =
  | 'dedup'
  | 'budget_exhausted'
  | 'round_exhausted'
  | 'page_reads_exhausted'
  | 'token_cap';

export interface AgentGuardEvent {
  kind: AgentGuardKind;
  detail: string;
}

/** 预算计数快照，供事件与返回值展示 */
export interface AgentBudgetSnapshot {
  searchCalls: number;
  pageReads: number;
  totalTokens: number;
}

export interface AgentGuards {
  /**
   * 调用前问一次：命中精确去重则返回一条 dedup 事件（detail 即回灌给模型的 tool 消息文案），
   * 未命中返回 null。去重命中不消耗任何预算——被拦下的调用根本没发生。
   */
  checkCall: (name: string, argsJson: string) => AgentGuardEvent | null;
  /** 调用真的执行完之后登记：记去重键与本次产出的别名，并按工具类别记一笔预算 */
  recordCall: (name: string, argsJson: string, aliases: string[]) => void;
  /** 累加一轮模型调用的 token 用量（provider 未返回 usage 时不调） */
  addTokens: (totalTokens: number) => void;
  /**
   * 每轮开始时问一次要不要收口。返回非 null 即本轮为强制收口轮（注入 detail 作 user 消息 +
   * toolChoice:'none'）。只触发一次：第一次触发后循环必定在本轮结束，再问也没有意义。
   */
  checkClosure: (round: number) => AgentGuardEvent | null;
  snapshot: () => AgentBudgetSnapshot;
}

/**
 * 工具调用去重键：工具名 + 规范化参数（JSON 解析后按 key 排序再 stringify；解析失败退化为
 * 原始字符串）。只做精确去重，不做语义近似——近似判定误伤「换个措辞再搜一次」这类正当重试。
 */
function dedupKeyOf(name: string, argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return `${name}:${argsJson}`;
    }
    const record = parsed as Record<string, unknown>;
    const canonical: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) canonical[key] = record[key];
    return `${name}:${JSON.stringify(canonical)}`;
  } catch {
    return `${name}:${argsJson}`;
  }
}

/** 别名区间文案：src_3~src_5；只有一条时不写区间 */
function aliasRangeOf(aliases: string[]): string {
  if (aliases.length === 0) return '';
  if (aliases.length === 1) return aliases[0];
  return `${aliases[0]}~${aliases[aliases.length - 1]}`;
}

const CLOSURE_SUFFIX = '预算已尽，请基于现有证据作答，允许如实说找不到。';

export function createAgentGuards(limits: AgentLimits = DEFAULT_AGENT_LIMITS): AgentGuards {
  // dedupKey → 上次该调用登记下来的别名（重复调用时直接指回去，不重新执行）
  const seen = new Map<string, string[]>();
  let searchCalls = 0;
  let pageReads = 0;
  let totalTokens = 0;
  let closureFired = false;

  function checkCall(name: string, argsJson: string): AgentGuardEvent | null {
    const aliases = seen.get(dedupKeyOf(name, argsJson));
    if (!aliases) return null;
    const range = aliasRangeOf(aliases);
    const detail = range
      ? `该调用已执行过，结果同 ${range}，请换措辞或换工具。`
      : '该调用已执行过（没有拿到任何结果），请换措辞或换工具。';
    return { kind: 'dedup', detail };
  }

  function recordCall(name: string, argsJson: string, aliases: string[]): void {
    seen.set(dedupKeyOf(name, argsJson), aliases);
    if (name === SEARCH_BOOK || name === SEARCH_WEB) searchCalls += 1;
    else if (name === FETCH_URL) pageReads += 1;
  }

  function addTokens(tokens: number): void {
    if (Number.isFinite(tokens) && tokens > 0) totalTokens += tokens;
  }

  function checkClosure(round: number): AgentGuardEvent | null {
    if (closureFired) return null;
    let event: AgentGuardEvent | null = null;
    if (searchCalls >= limits.maxSearchCalls) {
      event = {
        kind: 'budget_exhausted',
        detail: `检索次数已用尽（${searchCalls}/${limits.maxSearchCalls}）。${CLOSURE_SUFFIX}`,
      };
    } else if (pageReads >= limits.maxPageReads) {
      event = {
        kind: 'page_reads_exhausted',
        detail: `网页读取次数已用尽（${pageReads}/${limits.maxPageReads}）。${CLOSURE_SUFFIX}`,
      };
    } else if (totalTokens >= limits.tokenHardCap) {
      event = {
        kind: 'token_cap',
        detail: `本次检索的 token 用量已达上限（${totalTokens}/${limits.tokenHardCap}）。${CLOSURE_SUFFIX}`,
      };
    } else if (round >= limits.maxRounds) {
      event = {
        kind: 'round_exhausted',
        detail: `已达最大轮次（${limits.maxRounds}）。${CLOSURE_SUFFIX}`,
      };
    }
    if (event) closureFired = true;
    return event;
  }

  return {
    checkCall,
    recordCall,
    addTokens,
    checkClosure,
    snapshot: () => ({ searchCalls, pageReads, totalTokens }),
  };
}
