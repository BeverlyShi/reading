/**
 * canvasDedupService.ts — 去重共享原语（BEV-200 → BEV-262 收敛后）
 *
 * 全局节点去重（runDedupForNodes / 召回池 / 待确认队列 / 整理重复）已于 BEV-262 删除，
 * 去重收口到簇级（canvasClusterDedupService）。本文件只保留被簇级局部去重复用的两个纯原语：
 *   - normalizeLabel：标题规范化（簇级召回用）。
 *   - judgeDuplicate：两张卡是否同一实体的三档判定（簇级「包含→并入」后局部去重用）。
 */

import { chatComplete } from './llm/llmClient';
import { NoApiKeyError } from './llm/types';
import { JUDGE_SYSTEM, buildJudgeUser } from './prompts/dedup';
import { parseJsonLoose } from './jsonParse';
import type { CanvasNode } from './canvasService';

// ── 标题规范化（BEV-200 §静默门槛）──────────────────────────────────────────────
// 去首尾空格 + 全角→半角 + 去首尾标点 + 转小写；**不剥括号注释**
//（「多巴胺（神经递质）」≠「多巴胺」，留给模型判）。括号 / 方括号一律不动，只剥松散标点。
const STRIP = `\\s.,;:!?~·…—'"。，、；：！？～‘’“”\\-`;
const RE_LEAD = new RegExp(`^[${STRIP}]+`);
const RE_TRAIL = new RegExp(`[${STRIP}]+$`);

export function normalizeLabel(raw: string): string {
  let s = (raw ?? '').trim();
  // 全角字符（U+FF01–FF5E）→ 半角；全角空格 → 普通空格
  s = s.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/　/g, ' ');
  s = s.replace(RE_LEAD, '').replace(RE_TRAIL, '');
  return s.trim().toLowerCase();
}

// ── 三档判定（模型读两张卡完整内容）──────────────────────────────────────────────
export type DedupVerdict = 'duplicate' | 'facet' | 'different';
export interface JudgeResult {
  verdict: DedupVerdict;
  /** 卡B（候选/新）中与卡A（主/已有）实质重复的积木下标 */
  dupBlocks: number[];
}
const SAFE_DIFFERENT: JudgeResult = { verdict: 'different', dupBlocks: [] };

// Prompt 与卡片文本渲染已集中到 prompts/dedup.ts（JUDGE_SYSTEM / buildJudgeUser）

/** 调模型判定两张卡是否同一实体。primary=主/已有，candidate=副/新。任何失败按 different 兜底。 */
export async function judgeDuplicate(primary: CanvasNode, candidate: CanvasNode): Promise<JudgeResult> {
  try {
    const { content } = await chatComplete('dedup', [
      { role: 'system', content: JUDGE_SYSTEM },
      { role: 'user', content: buildJudgeUser(primary, candidate) },
    ], { thinking: false, temperature: 0.1, maxTokens: 512 });
    const raw = parseJsonLoose<{ verdict?: string; dupBlocks?: unknown }>(content);
    const verdict: DedupVerdict =
      raw.verdict === 'duplicate' || raw.verdict === 'facet' ? raw.verdict : 'different';
    const nSec = candidate.detail?.sections.length ?? 0;
    const dupBlocks = Array.isArray(raw.dupBlocks)
      ? [...new Set(raw.dupBlocks.filter((x): x is number => Number.isInteger(x) && x >= 0 && x < nSec))]
      : [];
    return { verdict, dupBlocks };
  } catch (e) {
    // 无 Key 属正常未配置态，静默兜底（沿原行为）；其余失败记警告
    if (!(e instanceof NoApiKeyError)) console.warn('[dedup] 判定失败，按 different 兜底:', e);
    return SAFE_DIFFERENT;
  }
}

