/**
 * structSpikeMetrics.ts — BEV-319 spike 的指标计算（纯函数，可单测）
 *
 * 功能：
 *  - parseStateText: 从通道 A（正文 JSON 块）解析状态
 *  - parseStateToolArgs: 从通道 B（工具参数 JSON）解析状态
 *  - checkSchema: 字段/类型/枚举校验
 *  - checkRound: 单轮完整性检查（逐字校验、编号单调性、悬空引用等）
 */

import { parseJsonLoose } from '../../jsonParse';
import type { SpikeState } from './structSpikeProtocol';

export interface RoundMetrics {
  parseOk: boolean; // 状态解析成功
  schemaOk: boolean; // 字段/类型/枚举校验通过
  verbatimTotal: number; // 总证据数
  verbatimPass: number; // 逐字校验通过数
  dupIds: string[]; // 重复编号列表
  danglingRefs: string[]; // 悬空引用（引用但未定义的证据编号）
  nonMonotonic: boolean; // 是否非单调编号
  statusIllegal: string[]; // 非法 status 值列表
  supportedWithoutEvidence: string[]; // 已支撑但无证据的问题列表
}

// ──────────────────────────────────────────────────────────────────
// 规范化（逐字校验）
// ──────────────────────────────────────────────────────────────────

/**
 * 规范化用于逐字校验：
 * - 去所有空白（空格、换行、制表符）
 * - 统一中英文引号为直引号（""）
 * - 统一中英文冒号为中文冒号（：）
 *
 * 照抄 citationLocator.ts 的 verifyQuote 规范化规则。
 */
function normalizeForVerification(s: string): string {
  return s
    .replace(/\s+/g, '') // 去除所有空白
    .replace(/['']/g, '"') // 中英文单引号 → 直引号
    .replace(/[""]/g, '"') // 中文双引号 → 直引号
    .replace(/[:：]/g, '：'); // 中英文冒号 → 中文冒号
}

/**
 * 逐字验证：检查 quote 是否真的出现在 paraText 中（规范化后）。
 */
function verifyVerbatim(quote: string, paraText: string): boolean {
  if (!quote || !paraText) return false;
  const q = normalizeForVerification(quote).toLowerCase();
  const text = normalizeForVerification(paraText).toLowerCase();
  return text.includes(q);
}

// ──────────────────────────────────────────────────────────────────
// 解析
// ──────────────────────────────────────────────────────────────────

/**
 * 通道 A：从正文中提取 ```json 围栏块，解析为 SpikeState。
 * 失败返回 null（调用方决定如何处理）。
 */
export function parseStateText(content: string): SpikeState | null {
  if (!content) return null;
  try {
    // 提取 ```json ... ``` 围栏
    const fence = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const jsonStr = fence ? fence[1].trim() : content;
    const state = parseJsonLoose<unknown>(jsonStr);
    return checkSchema(state) ? (state as SpikeState) : null;
  } catch {
    return null;
  }
}

/**
 * 通道 B：从工具调用参数 JSON 直接解析。
 * 失败则回退 parseJsonLoose；最终失败返回 null。
 */
export function parseStateToolArgs(argsJson: string): SpikeState | null {
  if (!argsJson) return null;
  try {
    const state = JSON.parse(argsJson);
    return checkSchema(state) ? (state as SpikeState) : null;
  } catch {
    try {
      const state = parseJsonLoose<unknown>(argsJson);
      return checkSchema(state) ? (state as SpikeState) : null;
    } catch {
      return null;
    }
  }
}

// ──────────────────────────────────────────────────────────────────
// Schema 校验
// ──────────────────────────────────────────────────────────────────

/**
 * 类型守护：检查 state 是否符合 SpikeState schema。
 * 逐字段校验类型与枚举值。
 */
export function checkSchema(state: unknown): state is SpikeState {
  if (!state || typeof state !== 'object') return false;
  const s = state as Record<string, unknown>;

  // thought
  if (!s.thought || typeof s.thought !== 'object') return false;
  const thought = s.thought as Record<string, unknown>;
  if (typeof thought.reconcile !== 'string') return false;
  if (typeof thought.gap !== 'string') return false;
  if (typeof thought.action !== 'string') return false;

  // questions
  if (!Array.isArray(s.questions)) return false;
  for (const q of s.questions) {
    if (typeof q !== 'object') return false;
    const qobj = q as Record<string, unknown>;
    if (typeof qobj.id !== 'string') return false;
    if (typeof qobj.text !== 'string') return false;
    const validStatus = ['待检索', '部分支撑', '已支撑', '书中无覆盖'];
    if (!validStatus.includes(qobj.status as string)) return false;
    if (!Array.isArray(qobj.evidence)) return false;
    for (const e of qobj.evidence) {
      if (typeof e !== 'string') return false;
    }
  }

  // new_evidence
  if (!Array.isArray(s.new_evidence)) return false;
  for (const ev of s.new_evidence) {
    if (typeof ev !== 'object') return false;
    const evobj = ev as Record<string, unknown>;
    if (typeof evobj.id !== 'string') return false;
    if (typeof evobj.source_para !== 'number') return false;
    if (typeof evobj.quote !== 'string') return false;
    if (!Array.isArray(evobj.supports)) return false;
    for (const sup of evobj.supports) {
      if (typeof sup !== 'string') return false;
    }
  }

  // done
  if (typeof s.done !== 'boolean') return false;

  return true;
}

// ──────────────────────────────────────────────────────────────────
// 单轮检查
// ──────────────────────────────────────────────────────────────────

/**
 * 检查单轮状态的完整性与一致性。
 *
 * @param state 当前轮的状态
 * @param paraTexts 段落文本数组（index 与 [段落 N] 对齐）
 * @param seenIds 前轮累计的证据编号集合
 * @param maxSeenIdNum 前轮最大证据编号（用于检查单调性）
 */
export function checkRound(
  state: SpikeState,
  paraTexts: string[],
  seenIds: Set<string>,
  maxSeenIdNum: number,
): RoundMetrics {
  const metrics: RoundMetrics = {
    parseOk: true,
    schemaOk: true,
    verbatimTotal: 0,
    verbatimPass: 0,
    dupIds: [],
    danglingRefs: [],
    nonMonotonic: false,
    statusIllegal: [],
    supportedWithoutEvidence: [],
  };

  // 本轮新增的证据编号
  const thisRoundIds = new Set<string>();
  let maxThisRound = maxSeenIdNum;

  // ── 检查 new_evidence ──
  for (const ev of state.new_evidence) {
    metrics.verbatimTotal++;

    // 检查编号是否重复
    if (seenIds.has(ev.id)) {
      metrics.dupIds.push(ev.id);
    }
    if (thisRoundIds.has(ev.id)) {
      metrics.dupIds.push(ev.id);
    }
    thisRoundIds.add(ev.id);

    // 解析编号数字用于单调性检查（假设格式为 E[数字]）
    const match = ev.id.match(/^E(\d+)$/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num <= maxThisRound) {
        metrics.nonMonotonic = true;
      } else {
        maxThisRound = num;
      }
    }

    // 检查 source_para 是否越界
    const paraIdx = ev.source_para - 1;
    if (paraIdx < 0 || paraIdx >= paraTexts.length) {
      metrics.verbatimPass; // 越界，不计入 pass
    } else {
      // 逐字校验
      const pass = verifyVerbatim(ev.quote, paraTexts[paraIdx]);
      if (pass) {
        metrics.verbatimPass++;
      }
    }
  }

  // ── 检查 questions ──
  const allReferencedIds = new Set<string>();
  for (const q of state.questions) {
    // 检查 status 枚举
    const validStatus = ['待检索', '部分支撑', '已支撑', '书中无覆盖'];
    if (!validStatus.includes(q.status)) {
      metrics.statusIllegal.push(`${q.id}: ${q.status}`);
    }

    // 检查已支撑的问题是否有证据
    if (q.status === '已支撑' && q.evidence.length === 0) {
      metrics.supportedWithoutEvidence.push(q.id);
    }

    // 收集本问题引用的证据编号
    for (const ref of q.evidence) {
      allReferencedIds.add(ref);
    }
  }

  // 检查悬空引用（引用但未定义的证据）
  const allAvailable = new Set([...seenIds, ...thisRoundIds]);
  for (const ref of allReferencedIds) {
    if (!allAvailable.has(ref)) {
      metrics.danglingRefs.push(ref);
    }
  }

  return metrics;
}
