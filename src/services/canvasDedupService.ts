/**
 * canvasDedupService.ts — 去重共享原语（BEV-200 → BEV-262 收敛后）
 *
 * 全局节点去重（runDedupForNodes / 召回池 / 待确认队列 / 整理重复）已于 BEV-262 删除，
 * 去重收口到簇级（canvasClusterDedupService）。本文件只保留被簇级局部去重复用的两个纯原语：
 *   - normalizeLabel：标题规范化（簇级召回用）。
 *   - judgeDuplicate：两张卡是否同一实体的三档判定（簇级「包含→并入」后局部去重用）。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import { EXTRACT_MODEL, THINKING_OFF } from './deepseekModels';
import type { CanvasNode, Section } from './canvasService';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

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

const JUDGE_SYSTEM = `你在判断「两张知识卡片是不是同一个实体」，用于知识画布去重。只输出 JSON，不要任何多余文字。
三档判定：
- "duplicate"（真重复）：同一个实体、同一个侧面，应合并。例：「多巴胺」vs「多巴胺」。
- "facet"（同一实体不同侧面）：同一个实体，但角度/子问题不同，应各自保留、互相标注。例：「多巴胺与成瘾」vs「多巴胺与动机」。
- "different"（不是一回事）：不同实体，或同名异义（名字相同但概念不同）。例：「多巴胺」vs「血清素」；「心智模型（认知）」vs「模型（机器学习）」。**同名异义必须判 different，绝不可判 duplicate。**
再输出 dupBlocks：卡B（候选/新）的「内容积木」里，与卡A（主/已有）实质重复的积木下标数组（无则 []）。
严格输出：{"verdict":"duplicate|facet|different","dupBlocks":[整数,...]}`;

/** 调模型判定两张卡是否同一实体。primary=主/已有，candidate=副/新。任何失败按 different 兜底。 */
export async function judgeDuplicate(primary: CanvasNode, candidate: CanvasNode): Promise<JudgeResult> {
  try {
    const apiKey = await getApiKey();
    if (!apiKey) return SAFE_DIFFERENT;
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: EXTRACT_MODEL,
        thinking: THINKING_OFF,
        messages: [
          { role: 'system', content: JUDGE_SYSTEM },
          { role: 'user', content: `卡A（主/已有）：\n${renderCard(primary)}\n\n卡B（候选/新）：\n${renderCard(candidate)}` },
        ],
        temperature: 0.1,
        max_tokens: 512,
      }),
    });
    if (!res.ok) return SAFE_DIFFERENT;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content ?? '';
    const raw = parseJsonLoose<{ verdict?: string; dupBlocks?: unknown }>(content);
    const verdict: DedupVerdict =
      raw.verdict === 'duplicate' || raw.verdict === 'facet' ? raw.verdict : 'different';
    const nSec = candidate.detail?.sections.length ?? 0;
    const dupBlocks = Array.isArray(raw.dupBlocks)
      ? [...new Set(raw.dupBlocks.filter((x): x is number => Number.isInteger(x) && x >= 0 && x < nSec))]
      : [];
    return { verdict, dupBlocks };
  } catch (e) {
    console.warn('[dedup] 判定失败，按 different 兜底:', e);
    return SAFE_DIFFERENT;
  }
}

/** 把一张卡渲染成给模型读的纯文本（标题 + 摘要 + 编号积木）。积木下标与 dupBlocks 对齐。 */
function renderCard(node: CanvasNode): string {
  const d = node.detail;
  const lines = [`标题：${node.label}`];
  if (d?.summary) lines.push(`摘要：${d.summary}`);
  const secs = d?.sections ?? [];
  if (secs.length) {
    lines.push('内容积木：');
    secs.forEach((s, i) => lines.push(`[${i}] ${renderSection(s)}`));
  }
  return lines.join('\n');
}

function renderSection(s: Section): string {
  const t = s.title ? `（${s.title}）` : '';
  switch (s.type) {
    case 'text': return `文本${t}：${s.body}`;
    case 'list': return `清单${t}：${s.items.join('；')}`;
    case 'table': return `表格${t}：${[s.headers.join(' | '), ...s.rows.map(r => r.join(' | '))].join(' / ')}`;
    case 'timeline': return `时间线${t}：${s.items.map(it => `${it.time}-${it.label}`).join('；')}`;
    case 'quote': return `引用${t}：${s.body}${s.source ? `（${s.source}）` : ''}`;
  }
}
