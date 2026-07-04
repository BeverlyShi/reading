/**
 * prompts/dedup.ts — 两卡同实体三档判定（canvasDedupService，BEV-200/BEV-262）的 prompt
 * 与「卡片 → 模型可读纯文本」渲染。
 */

import type { CanvasNode, Section } from '../canvasService';

export const JUDGE_SYSTEM = `你在判断「两张知识卡片是不是同一个实体」，用于知识画布去重。只输出 JSON，不要任何多余文字。
三档判定：
- "duplicate"（真重复）：同一个实体、同一个侧面，应合并。例：「多巴胺」vs「多巴胺」。
- "facet"（同一实体不同侧面）：同一个实体，但角度/子问题不同，应各自保留、互相标注。例：「多巴胺与成瘾」vs「多巴胺与动机」。
- "different"（不是一回事）：不同实体，或同名异义（名字相同但概念不同）。例：「多巴胺」vs「血清素」；「心智模型（认知）」vs「模型（机器学习）」。**同名异义必须判 different，绝不可判 duplicate。**
再输出 dupBlocks：卡B（候选/新）的「内容积木」里，与卡A（主/已有）实质重复的积木下标数组（无则 []）。
严格输出：{"verdict":"duplicate|facet|different","dupBlocks":[整数,...]}`;

/** 判定用 user prompt：两张卡的纯文本并置（A=主/已有，B=候选/新） */
export function buildJudgeUser(primary: CanvasNode, candidate: CanvasNode): string {
  return `卡A（主/已有）：\n${renderCard(primary)}\n\n卡B（候选/新）：\n${renderCard(candidate)}`;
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
