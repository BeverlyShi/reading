/**
 * spikeUtils.ts — BEV-319 spike 的通用工具与类型（纯函数/纯数据）
 */

import type { LlmToolCall, LlmUsage } from '../../llm/types';
import {
  parseStateText,
  parseStateToolArgs,
  type RoundMetrics,
} from './structSpikeMetrics';
import type { SpikeState, QuestionShape } from './structSpikeProtocol';

// ──────────────────────────────────────────────────────────────────
// 记录类型（与 runStructSpike 共用）
// ──────────────────────────────────────────────────────────────────

export interface RoundRecord {
  kind: 'round';
  channel: 'text' | 'tool';
  questionId: string;
  shape: QuestionShape;
  round: number;
  metrics: RoundMetrics;
  stateJson: string;
  usage?: LlmUsage;
  timeMs: number;
  /**
   * 轮次类型：
   * - 'state'：有完整状态 JSON（无论是否同时有 search 调用）→ 成功
   * - 'search'：无状态但有 search_book_content 调用 → 合法检索轮
   * - 'invalid'：既无状态也无 search → 需纠偏
   */
  roundType: 'state' | 'search' | 'invalid';
}

export interface QuestionRecord {
  kind: 'question';
  channel: 'text' | 'tool';
  questionId: string;
  shape: QuestionShape;
  rounds: number;
  endReason: 'done' | 'abort' | 'max_rounds';
  successRate: number;
  toolChoiceUsed?: 'required' | 'auto';
  error?: string;
  /** 通道 B：toolChoice:required 首次失败的错误原文（回退 auto 后仍留档） */
  requiredFallbackError?: string;
  /** 轮次分布统计 */
  stateRounds: number;
  searchRounds: number;
  invalidRounds: number;
  /** 最后一次成功解析的状态是否 done=true */
  finalStateDone: boolean;
}

export interface SummaryRecord {
  kind: 'summary';
  channel: 'text' | 'tool';
  totalQuestions: number;
  totalRounds: number;
  stateRounds: number;
  searchRounds: number;
  invalidRounds: number;
  parseSuccessRate: number;
  verbatimPassRate: number;
  dupIdCount: number;
  danglingRefCount: number;
  statusIllegalCount: number;
  finalDoneCount: number;
  abortCount: number;
  totalTokens: number;
}

// ──────────────────────────────────────────────────────────────────
// 工具函数
// ──────────────────────────────────────────────────────────────────

/**
 * 尝试从响应中解析状态（两通道不同方式）。
 * 失败时返回原文截断（500 字）供诊断。
 */
export function parseState(
  channel: 'text' | 'tool',
  content: string | null,
  toolCalls: LlmToolCall[] | undefined,
): [SpikeState | null, string] {
  if (channel === 'text') {
    const state = parseStateText(content ?? '');
    // 成功返回状态 JSON；失败返回原文前 500 字（诊断用）
    const json = state ? JSON.stringify(state) : (content ?? '').slice(0, 500);
    return [state, json];
  } else {
    // 通道 B：从 toolCalls 中找 update_research_state
    const call = toolCalls?.find(tc => tc.function?.name === 'update_research_state');
    if (!call?.function?.arguments) return [null, ''];
    const state = parseStateToolArgs(call.function.arguments);
    // 成功返回状态 JSON；失败返回工具参数前 500 字
    const json = state ? JSON.stringify(state) : call.function.arguments.slice(0, 500);
    return [state, json];
  }
}

/**
 * 为解析失败的轮生成失败占位指标（parseOk:false, schemaOk:false）。
 */
export function failedRoundMetrics(): RoundMetrics {
  return {
    parseOk: false,
    schemaOk: false,
    verbatimTotal: 0,
    verbatimPass: 0,
    dupIds: [],
    danglingRefs: [],
    nonMonotonic: false,
    statusIllegal: [],
    supportedWithoutEvidence: [],
  };
}
