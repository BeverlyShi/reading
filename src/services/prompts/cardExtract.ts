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

/**
 * Block 类型清单 + 选型指引（三段 prompt 与两段式 buildBlocksTask 共用，抽出来保证逐字一致）。
 * 单独抽出是为了两段式改造：旧 CARD_CONTRACT 与新 buildBlocksTask 都引用它，
 * 保证旧三段 prompt 的最终字符串与改动前完全一致。
 */
const BLOCK_CONTRACT = `Block 共 5 种类型（type 必填；title 均可选，≤12字）：
1. { "type": "text",     "title": "…", "content": "一段正文（≤120字）" }
2. { "type": "list",     "title": "…", "items": ["条目", ...] }                       // 并列要点，2~10 条
3. { "type": "table",    "title": "…", "headers": ["列名", ...], "rows": [["格", ...], ...] }  // 对比/矩阵，≤4列 ≤8行
4. { "type": "timeline", "title": "…", "steps": [{ "time": "阶段名/序号/时间点（原文有名目必须填，真无名可给才留空串）", "label": "步骤内容（≤40字）" }, ...], "loop": "回环说明（可选，仅存在循环因果时）" }  // 有先后关系的链，2~10 步
5. { "type": "quote",    "title": "…", "content": "摘录原文", "source": "出处（可选）" }

积木选型指引：
- 内容是有先后/因果关系的链 → timeline；并列支撑点 → list；两方或多方对照 → table；
  需要保留原文措辞 → quote；其余成段论述 → text。拿不准一律用 text 或 list。`;

/** 单卡契约主体（三段 prompt 共用；多卡外层包 {cards:[…]}） */
const CARD_CONTRACT = `卡片模型：卡片 = 结论（必填）+ 摘要（可选）+ 积木堆叠（扁平，不嵌套）。

输出格式：
{
  "topic": "卡片主题（≤15字，名词短语）",
  "conclusion": "一句话结论（≤40字，必填。有信息量的完整判断，不是主题词）",
  "summary": "一句话摘要（≤60字，可选。补充结论的背景或限定）",
  "blocks": [ Block, ... ]    // 1~6 块积木，按重要性排序
}

${BLOCK_CONTRACT}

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

// ══════════════════════════════════════════════════════════════════════════
// 两段式（BEV 拆分提炼延迟）：lead 段秒级出 topic/conclusion/summary + 形态判别，
// 第二段按形态后台补 blocks（卡片分支）或 dimensions（框架分支）。
//
// 核心约束：三段调用（lead / blocks / dims）必须共享逐字相同的 system + user 前缀，
// 否则 DeepSeek 前缀缓存失效。因此：
// - system 统一用 SHARED_SYSTEM，不按段拆分；
// - user 消息的公共部分统一走 buildSharedBody，段特有内容一律放在 user 消息末尾
//   （LEAD_TASK / buildBlocksTask / buildDimsTask）。
// ══════════════════════════════════════════════════════════════════════════

/** 两段式三段调用共享的 system（逐字相同，前缀缓存的基础） */
export const SHARED_SYSTEM = `你是一个知识提炼器。把给定的 AI 回答提炼成结构化知识，只输出 JSON，不要任何其它文字或 markdown 代码块。

通用纪律：
- 忠实原文：不得编造原文没有的数据或结论。
- 只输出合法 JSON。
- 本次具体输出什么，见 user 消息末尾的「本次任务」。`;

/**
 * 三段共享的 user 中段，必须逐字相同——任何段特有的提示都不能写进来
 * （旧 buildUserPrompt 的 qHint 就是段特有的，已挪到 LEAD_TASK/buildBlocksTask/buildDimsTask 里）。
 */
export function buildSharedBody(messageContent: string, ctx: BookContext, question?: string): string {
  const q = question?.trim().slice(0, QUESTION_MAX);
  return q
    ? `${buildHeader(ctx)}\n\n用户问题：${q}\n\nAI 回复：${messageContent}`
    : `${buildHeader(ctx)}\n\nAI 回复：${messageContent}`;
}

/** 第一段（lead）尾部指令：定形态与结论。经反复推敲，逐字照抄，不要顺手改通顺。 */
const LEAD_TASK = `━━ 本次任务：定形态与结论 ━━

结合「用户问题 + AI 回复」判断，问题仅用于理解主题。

形态判据（默认 "card"）：
只有同时满足下面两条，才可以输出 "framework"：

1.【是分工，不是侧面】
  一级项把一个大课题切成了几块，每一块本身就是一个可以独立研究的
  课题，几块加起来才覆盖这个大课题。
  检验：把母题拿掉，这一项还是不是一个有意义的研究对象？
    「竞争格局」拿掉「存储行业」→ 还是 → 是分工
    「定义」拿掉「忙碌大脑」→ 什么都不是 → 是侧面
  ✗ 不算框架：围绕同一件事的不同问法——定义 / 含义 / 影响 / 意义 /
    作用 / 举例 / 案例 / 特征 / 表现 / 症状，以及一个概念的若干"维度"。

2.【每一项都还没被回答】
  把任一项单独拎出来，用户还需要再问一轮才能得到结论。
  只要有任何一项本身已经是一条给出的判断（有定义、有机制、有数据
  支撑），这段回答就是 card。

辅助信号（不是硬条件）：用户在问「怎么研究 / 框架 / 从哪些方面入手」，
而不是在问某个具体事实。

反例：「忙碌大脑」的 定义 / 四大症状 / 成因机制 —— 同一件事的侧面，card。
反例：「忙碌大脑」的 定义 / 影响 / 干预（都只有提纲）—— 仍是侧面，card。
正例：「存储行业」的 产品 / 竞争格局 / 供需 / 政策 —— 是分工且未展开，framework。

拿不准一律输出 "card"。

输出格式：
{
  "kind": "card" | "framework",
  "topic": "≤15字名词短语。card=卡片主题；framework=框架名",
  "conclusion": "≤40字，必填，完整判断句。card=这段回答的结论；framework=这个框架整体在讲什么、适用于什么",
  "summary": "≤60字，可选。补充 conclusion 的背景或限定"
}

硬性规则：
- conclusion 必须是有信息量的完整判断，不是主题词的重复。
- 本次不要输出 blocks、dimensions 或任何其它字段。`;

/** 第二段·卡片分支尾部指令：吃 lead 结果，生成积木。 */
export function buildBlocksTask(lead: { title: string; conclusion: string; summary: string }): string {
  const summaryLine = lead.summary ? `\n- 摘要：${lead.summary}` : '';
  return `━━ 本次任务：生成积木 ━━

已确定的卡片信息（不要修改，只据此展开）：
- 主题：${lead.title}
- 结论：${lead.conclusion}${summaryLine}

积木只从「AI 回复」抽取，用户问题仅用于理解主题。

输出格式：{ "blocks": [ Block, ... ] }    // 1~6 块积木，按重要性排序

${BLOCK_CONTRACT}

硬性规则：
- 积木必须支撑上面已定的结论，不要另起一个结论。
- 本次不要输出 topic / conclusion / summary。
- 积木一律扁平：Block 内部不得再嵌 blocks / children / type 之外的结构字段。
- 每种类型只用上面列出的字段；items 每条 ≤40字；steps 的 label ≤40字。
- 忠实原文：不得编造原文没有的数据或结论。
- 只输出合法 JSON。`;
}

/** 第二段·框架分支尾部指令：吃 lead 结果，抽取维度。 */
export function buildDimsTask(lead: { title: string; conclusion: string }): string {
  return `━━ 本次任务：抽取框架维度 ━━

已确定的框架信息（不要修改）：
- 框架名：${lead.title}
- 总判断：${lead.conclusion}

输出格式：
{
  "dimensions": [
    { "title": "维度名（≤12字，名词短语）",
      "items": ["二级要点（≤20字）", ...] }    // 原文该维度下的提纲，0~6 条
  ]                                            // 3~12 个维度
}

硬性规则：
- 维度顺序 = 原文顺序。框架是一条认知路径，顺序本身有含义，
  不得重排、不得按重要性排序、不得合并。
- items 只从原文誊抄要点，不要展开、不要补充原文没有的内容。
  这些维度里的内容是用户后续逐个讨论出来的，不是现在生成的。
- 不要为任何维度编造结论。
- 本次不要输出 blocks。
- 只输出合法 JSON。`;
}

/** 第一段：定形态与结论。 */
export function buildLeadUserPrompt(messageContent: string, ctx: BookContext, question?: string): string {
  return `${buildSharedBody(messageContent, ctx, question)}\n\n${LEAD_TASK}`;
}

/** 第二段·卡片分支：生成积木。 */
export function buildBlocksUserPrompt(
  messageContent: string, ctx: BookContext, question: string | undefined,
  lead: { title: string; conclusion: string; summary: string },
): string {
  return `${buildSharedBody(messageContent, ctx, question)}\n\n${buildBlocksTask(lead)}`;
}

/** 第二段·框架分支：抽取维度。 */
export function buildDimsUserPrompt(
  messageContent: string, ctx: BookContext, question: string | undefined,
  lead: { title: string; conclusion: string },
): string {
  return `${buildSharedBody(messageContent, ctx, question)}\n\n${buildDimsTask(lead)}`;
}
