/**
 * prompts/cardExtract.ts — 结论卡提炼（cardExtractService）的三段 prompt。
 *
 * BEV-297 统一卡片模型：卡片 = 结论（必填）+ 摘要（可选）+ 积木堆叠（扁平，不嵌套）。
 * 契约对齐 docs/prototype-followup-interaction.html 第六节的 v3 定稿 prompt，两处按实现需要扩展：
 *   1. 加 "topic"（簇标题需要，收窄版保留簇容器）；
 *   2. timeline 的 steps 输出 {time, label} 结构（与存储 SectionTimeline 同形，不写拆分规则）。
 * 块 id 不进 prompt（写入层分配，见 canvasService.serializeNodeDetail）。
 */

import type { BookContext } from '../aiChatService';

// 拼进 prompt 的用户提问截断长度（提问通常很短，仅作 token 护栏）
const QUESTION_MAX = 200;

/** 单卡契约主体（三段 prompt 共用；多卡外层包 {cards:[…]}） */
const CARD_CONTRACT = `卡片模型：卡片 = 结论（必填）+ 摘要（可选）+ 积木堆叠（扁平，不嵌套）。

输出格式：
{
  "topic": "卡片主题（≤15字，名词短语）",
  "conclusion": "一句话结论（≤40字，必填。有信息量的完整判断，不是主题词）",
  "summary": "一句话摘要（≤60字，可选。补充结论的背景或限定）",
  "blocks": [ Block, ... ]    // 1~6 块积木，按重要性排序
}

Block 共 5 种类型（type 必填；title 均可选，≤12字）：
1. { "type": "text",     "title": "…", "content": "一段正文（≤120字）" }
2. { "type": "list",     "title": "…", "items": ["条目", ...] }                       // 并列要点，2~10 条
3. { "type": "table",    "title": "…", "headers": ["列名", ...], "rows": [["格", ...], ...] }  // 对比/矩阵，≤4列 ≤8行
4. { "type": "timeline", "title": "…", "steps": [{ "time": "时间/阶段（没有就留空串）", "label": "步骤内容（≤40字）" }, ...], "loop": "回环说明（可选，仅存在循环因果时）" }  // 有先后关系的链，2~10 步
5. { "type": "quote",    "title": "…", "content": "摘录原文", "source": "出处（可选）" }

积木选型指引：
- 内容是有先后/因果关系的链 → timeline；并列支撑点 → list；两方或多方对照 → table；
  需要保留原文措辞 → quote；其余成段论述 → text。拿不准一律用 text 或 list。

硬性规则：
- conclusion 必填且必须是完整判断句——没有结论就是提炼失败。
- 积木一律扁平：Block 内部不得再嵌 blocks / children / type 之外的结构字段。
- 每种类型只用上面列出的字段；items 每条 ≤40字；steps 的 label ≤40字。
- 忠实原文：不得编造原文没有的数据或结论。
- 只输出合法 JSON。`;

export const SYSTEM_PROMPT = `你是一个「结论卡」提炼器。把给定的 AI 回答内容提炼成一张结构化结论卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

${CARD_CONTRACT}`;

// 多轮总结：先按话题切分，每个独立话题一张卡（卡的结构 = 单卡同款契约）
export const CARDS_SYSTEM_PROMPT = `你是一个「结论卡」提炼器。把给定的【多轮讨论】总结成若干张结构化结论卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

工作顺序：
1. 先识别讨论涉及几个【独立话题】：同一话题的多轮合并成一张卡；不同话题分开；闲聊 / 无结论的不出卡。
2. 每张卡按下述单卡契约生成。

输出格式：{ "cards": [ 单卡, ... ] }，单卡契约如下。

${CARD_CONTRACT}`;

// BEV-295：same_as 整合重写——两张同话题卡 → 一张消化过的整合卡（替代旧节点两两判重拼接）。
// 输出契约与单卡完全一致（复用 normalizeCard 解析）。
export const MERGE_SYSTEM_PROMPT = `你是一个「结论卡」整合器。给定同一话题的两张结构化结论卡（已有卡 + 新卡），把它们整合重写成一张卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

整合要求：
- topic 与 conclusion 重新提炼，吸收两张卡的共同结论；新卡若有更新/更深的洞察，conclusion 必须体现。
- 积木做真正的归纳整合：内容重复的合并成一块；部分重叠的归纳到同一块下；互补的并列保留。
- 忠实两卡原文：不得编造两卡都没有的数据或结论；两卡冲突时并列呈现、不擅自裁决。
- 输出格式与下述单卡契约一致。

${CARD_CONTRACT}`;

function buildHeader(ctx: BookContext): string {
  return `书名：${ctx.title}  作者：${ctx.author || '未知'}  章节：${ctx.currentChapter || '未知'}`;
}

export function buildUserPrompt(messageContent: string, ctx: BookContext, question?: string): string {
  const q = question?.trim().slice(0, QUESTION_MAX);
  const qaBlock = q ? `用户问题：${q}\n\nAI 回复：${messageContent}` : `AI 回复：${messageContent}`;
  const qHint = q ? '结合「用户问题 + AI 回复」总结，topic 概括主题、conclusion 给出结论；积木只从 AI 回复抽取，问题仅用于理解主题。\n\n' : '';
  return `${buildHeader(ctx)}\n\n${qHint}${qaBlock}`;
}

export function buildCardsUserPrompt(transcript: string, ctx: BookContext): string {
  return `${buildHeader(ctx)}\n\n━━ 多轮讨论 ━━\n${transcript}`;
}

/** BEV-295 整合重写的 user prompt：两张卡的渲染文本并置 */
export function buildMergeUserPrompt(existingCardText: string, incomingCardText: string): string {
  return `━━ 已有卡 ━━\n${existingCardText}\n\n━━ 新卡（同一话题的新讨论） ━━\n${incomingCardText}`;
}
