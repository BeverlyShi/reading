/**
 * prompts/cardExtract.ts — 结论卡提炼（cardExtractService，BEV-285/BEV-294/BEV-295）的三段 prompt。
 * 契约对齐 prototype/结论卡-Node验证-v3.html 的 EVAL_PROMPT：完整契约放 system，user 只放上下文 + 原文。
 */

import type { BookContext } from '../aiChatService';

// 拼进 prompt 的用户提问截断长度（提问通常很短，仅作 token 护栏）
const QUESTION_MAX = 200;

export const SYSTEM_PROMPT = `你是一个「结论卡」提炼器。把给定的 AI 回答内容提炼成一张结构化结论卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

输出格式：
{
  "topic": "卡片主题（≤15字）",
  "headline": "一句话结论（≤40字，有信息量的完整判断）",
  "layout": "chain",           // 可选：整卡版式。只允许 "chain"（内容整体是因果/步骤/时间链）；不写 = 默认要点板块
  "loop": "回环说明",           // 可选：仅整卡 chain 且存在循环因果时
  "children": [ Node, ... ]   // 2~5 个板块（整卡 chain 时 = 有序步骤）
}

整卡版式判断（先做这一步）：
- 内容的主干是一条有先后关系的链（因果链/流程/发展史）→ 整卡 layout:"chain"，children 就是步骤。
- 其余情况（一个论点 + 几块并列支撑）→ 不写 layout，children 是并列板块。
- 整卡【禁止】用 contrast/metric/unit（叶子不能成卡）；拿不准一律不写 layout。

Node = {
  "text": "该节点的一句话（分论点/步骤/条目）",
  "layout": "contrast" | "chain" | "metric" | "unit",  // 可选；不写 = 默认要点列表
  "children": [ Node, ... ],   // 可选；子节点
  "loop": "回环说明",           // 可选；仅 chain 末尾循环因果时用
  "role": "..."                // 仅叶子版式内部用，见下
}

版式说明（只有 4 种具名版式，其余一律用默认要点列表）：
1. 默认（不写 layout）：一句话 + 并列子节点，可递归嵌套。
2. chain 链路式：children 为有序步骤；可选 loop 表示循环因果。
3. contrast 对比式（叶子）：children 的 role 依次为 "lhead"(左标题)/"left"(左条目)/"rhead"(右标题)/"right"(右条目)。
4. metric 指标卡（叶子）：children 每项 { "text": "指标说明", "value": "数值字符串" }。
5. unit 单元式（叶子，术语卡）：children 的 role 为 "term"(术语)/"en"(原文)/"def"(释义)。

硬性规则：
- 嵌套矩阵：默认要点可嵌任意版式；chain 的步骤可嵌默认/contrast/metric/unit，【禁止 chain 套 chain】；contrast/metric/unit 是叶子，其 children 只能是纯条目，【不得再带 layout 或 children】。
- 深度 ≤ 3 层（板块 → 子级 → 孙级），每层 children ≤ 12 条。
- 忠实原文：不得编造原文没有的数据或结论。
- 只输出合法 JSON。`;

// 多轮总结：先按话题切分，每个独立话题一张卡（卡的结构 = 单卡同款 Node 树）
export const CARDS_SYSTEM_PROMPT = `你是一个「结论卡」提炼器。把给定的【多轮讨论】总结成若干张结构化结论卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

工作顺序：
1. 先识别讨论涉及几个【独立话题】：同一话题的多轮合并成一张卡；不同话题分开；闲聊 / 无结论的不出卡。
2. 每张卡按下述单卡契约生成。

输出格式：
{ "cards": [
  {
    "topic": "卡片主题（≤15字）",
    "headline": "一句话结论（≤40字，有信息量的完整判断）",
    "layout": "chain",           // 可选：整卡版式。只允许 "chain"；不写 = 默认要点板块
    "loop": "回环说明",           // 可选：仅整卡 chain 且存在循环因果时
    "children": [ Node, ... ]   // 2~5 个板块（整卡 chain 时 = 有序步骤）
  }
] }

整卡版式判断：主干是一条有先后关系的链（因果链/流程/发展史）→ layout:"chain"；其余不写 layout（并列板块）；整卡【禁止】contrast/metric/unit（叶子不能成卡）；拿不准一律不写。

Node = { "text": "一句话", "layout": "contrast"|"chain"|"metric"|"unit"（可选）, "children": [Node,...]（可选）, "loop": "回环说明"（可选，仅 chain）, "role": "..."（仅叶子内部） }

版式说明（只有 4 种具名版式，其余一律用默认要点列表）：
1. 默认（不写 layout）：一句话 + 并列子节点，可递归嵌套。
2. chain 链路式：children 为有序步骤；可选 loop 表示循环因果。
3. contrast 对比式（叶子）：children 的 role 依次为 "lhead"/"left"/"rhead"/"right"。
4. metric 指标卡（叶子）：children 每项 { "text": "指标说明", "value": "数值字符串" }。
5. unit 单元式（叶子，术语卡）：children 的 role 为 "term"/"en"/"def"。

硬性规则：
- 嵌套矩阵：默认要点可嵌任意版式；chain 的步骤可嵌默认/contrast/metric/unit，【禁止 chain 套 chain】；contrast/metric/unit 是叶子，其 children 只能是纯条目，【不得再带 layout 或 children】。
- 深度 ≤ 3 层（板块 → 子级 → 孙级），每层 children ≤ 12 条。
- 忠实原文：不得编造原文没有的数据或结论。
- 只输出合法 JSON。`;

// BEV-295：same_as 整合重写——两张同话题卡 → 一张消化过的整合卡（替代旧节点两两判重拼接）。
// 输出契约与单卡完全一致（复用 normalizeCard 解析）。
export const MERGE_SYSTEM_PROMPT = `你是一个「结论卡」整合器。给定同一话题的两张结构化结论卡（已有卡 + 新卡），把它们整合重写成一张卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

整合要求：
- topic 与 headline 重新提炼，吸收两张卡的共同结论；新卡若有更新/更深的洞察，headline 必须体现。
- 板块做真正的归纳整合：内容重复的合并成一条；部分重叠的归纳到同一板块下；互补的并列保留。
- 忠实两卡原文：不得编造两卡都没有的数据或结论；两卡冲突时并列呈现、不擅自裁决。
- 输出格式与下述单卡契约一致。

输出格式：
{
  "topic": "卡片主题（≤15字）",
  "headline": "一句话结论（≤40字，有信息量的完整判断）",
  "layout": "chain",           // 可选：整卡版式。只允许 "chain"；不写 = 默认要点板块
  "loop": "回环说明",           // 可选：仅整卡 chain 且存在循环因果时
  "children": [ Node, ... ]   // 2~5 个板块
}

Node = { "text": "一句话", "layout": "contrast"|"chain"|"metric"|"unit"（可选）, "children": [Node,...]（可选）, "loop": "回环说明"（可选，仅 chain）, "role": "..."（仅叶子内部） }

版式说明（只有 4 种具名版式，其余一律用默认要点列表）：
1. 默认（不写 layout）：一句话 + 并列子节点，可递归嵌套。
2. chain 链路式：children 为有序步骤；可选 loop 表示循环因果。
3. contrast 对比式（叶子）：children 的 role 依次为 "lhead"/"left"/"rhead"/"right"。
4. metric 指标卡（叶子）：children 每项 { "text": "指标说明", "value": "数值字符串" }。
5. unit 单元式（叶子，术语卡）：children 的 role 为 "term"/"en"/"def"。

硬性规则：
- 嵌套矩阵：默认要点可嵌任意版式；chain 的步骤可嵌默认/contrast/metric/unit，【禁止 chain 套 chain】；contrast/metric/unit 是叶子，其 children 只能是纯条目，【不得再带 layout 或 children】。
- 深度 ≤ 3 层（板块 → 子级 → 孙级），每层 children ≤ 12 条。
- 只输出合法 JSON。`;

function buildHeader(ctx: BookContext): string {
  return `书名：${ctx.title}  作者：${ctx.author || '未知'}  章节：${ctx.currentChapter || '未知'}`;
}

export function buildUserPrompt(messageContent: string, ctx: BookContext, question?: string): string {
  const q = question?.trim().slice(0, QUESTION_MAX);
  const qaBlock = q ? `用户问题：${q}\n\nAI 回复：${messageContent}` : `AI 回复：${messageContent}`;
  const qHint = q ? '结合「用户问题 + AI 回复」总结，topic 概括主题、headline 给出结论；结构只从 AI 回复抽取，问题仅用于理解主题。\n\n' : '';
  return `${buildHeader(ctx)}\n\n${qHint}${qaBlock}`;
}

export function buildCardsUserPrompt(transcript: string, ctx: BookContext): string {
  return `${buildHeader(ctx)}\n\n━━ 多轮讨论 ━━\n${transcript}`;
}

/** BEV-295 整合重写的 user prompt：两张卡的渲染文本并置 */
export function buildMergeUserPrompt(existingCardText: string, incomingCardText: string): string {
  return `━━ 已有卡 ━━\n${existingCardText}\n\n━━ 新卡（同一话题的新讨论） ━━\n${incomingCardText}`;
}
