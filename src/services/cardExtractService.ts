/**
 * cardExtractService.ts — 把 AI 回复提炼成「结论卡」（BEV-285 阶段1 → BEV-294 Node 树契约）。
 *
 * BEV-294：契约对齐 prototype/结论卡-Node验证-v3.html 的 EVAL_PROMPT——模型输出一棵递归 Node 树
 * （topic/headline/layout?/loop?/children[]，Node = text/layout?/children?/loop?/role?/value?），
 * 而非旧版「平铺 items + slot」。整卡只有两种形态：默认板块式(points) 或 chain；
 * contrast/metric/unit 是叶子、不能成卡，只出现在板块内。
 * 旧 drill 下钻已随 PR1 溯源简化退役，本契约不再有 drill 字段。
 *
 * 落库映射（见 ChatPanel/landing.ts landCard，表结构不变、零迁移）：
 *   topic → cluster.title；headline → cluster.headline；整卡 layout → cluster.archetype；
 *   整卡 loop → cluster.loopNote；顶层 children → 卡的 items（每板块一个 node，label=text）；
 *   板块的 layout/children → node.detail.subCard（孙级 → subCard.items[].children）；edges 恒为空。
 */

import { aiFetch } from './aiHttp';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import type { BookContext } from './aiChatService';
import type { CanvasArchetype, NodeDetail, NodeSubCard, SubCardItem, SubLayout } from './canvasService';
import { EXTRACT_MODEL, THINKING_OFF, THINKING_ON, EXTRACT_MAX_TOKENS } from './deepseekModels';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

const TITLE_MAX = 40;
const HEADLINE_MAX = 120;
const LOOP_MAX = 120;
const QUESTION_MAX = 200;
const MAX_ITEMS = 12;
const MAX_CARDS = 8; // 多轮总结单次最多产出的卡数（护栏）

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface ExtractedCardNode {
  id: string;
  label: string;
  /** 卡内板块恒有 detail（卡片外壳）；子级结构挂 detail.subCard */
  detail: NodeDetail;
  /** 板块槽位：points 卡为 "point"，chain 卡为 "step"（步骤顺序 = orderIndex） */
  slot: string | null;
  /** 卡内阅读顺序（0 起） */
  orderIndex: number;
}

export interface ExtractedCard {
  /** 簇主题（短，作 cluster.title） */
  title: string;
  /** 一句话结论（结论先行） */
  headline: string;
  /** 整卡版式：points（默认板块式）或 chain；叶子版式不能成卡 */
  archetype: CanvasArchetype;
  /** 整卡 chain 的回环说明（循环因果），落 cluster.loopNote */
  loop?: string;
  /** 有序板块；空 = 无可提炼内容（上层提示，不入库） */
  nodes: ExtractedCardNode[];
}

// ── Prompt（对齐原型 v3 EVAL_PROMPT：完整契约放 system，user 只放上下文 + 原文）──────

const SYSTEM_PROMPT = `你是一个「结论卡」提炼器。把给定的 AI 回答内容提炼成一张结构化结论卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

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
const CARDS_SYSTEM_PROMPT = `你是一个「结论卡」提炼器。把给定的【多轮讨论】总结成若干张结构化结论卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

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

function buildHeader(ctx: BookContext): string {
  return `书名：${ctx.title}  作者：${ctx.author || '未知'}  章节：${ctx.currentChapter || '未知'}`;
}

function buildUserPrompt(messageContent: string, ctx: BookContext, question?: string): string {
  const q = question?.trim().slice(0, QUESTION_MAX);
  const qaBlock = q ? `用户问题：${q}\n\nAI 回复：${messageContent}` : `AI 回复：${messageContent}`;
  const qHint = q ? '结合「用户问题 + AI 回复」总结，topic 概括主题、headline 给出结论；结构只从 AI 回复抽取，问题仅用于理解主题。\n\n' : '';
  return `${buildHeader(ctx)}\n\n${qHint}${qaBlock}`;
}

function buildCardsUserPrompt(transcript: string, ctx: BookContext): string {
  return `${buildHeader(ctx)}\n\n━━ 多轮讨论 ━━\n${transcript}`;
}

// BEV-295：same_as 整合重写——两张同话题卡 → 一张消化过的整合卡（替代旧节点两两判重拼接）。
// 输出契约与单卡完全一致（复用 normalizeCard 解析）。
const MERGE_SYSTEM_PROMPT = `你是一个「结论卡」整合器。给定同一话题的两张结构化结论卡（已有卡 + 新卡），把它们整合重写成一张卡，只输出 JSON，不要任何其它文字或 markdown 代码块。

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

// ── 容错解析（Node 树 → 落库结构；嵌套矩阵校验对齐原型 evalNormalize：静默降级、永不抛错）──

interface RawNode { text?: string; layout?: string; children?: RawNode[]; loop?: string; role?: string; value?: string }
interface RawCard { topic?: string; headline?: string; layout?: string; loop?: string; children?: RawNode[] }
interface RawCards { cards?: RawCard[] }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimmed = (v: unknown): string => str(v).trim();

const LEAF_LAYOUTS = new Set<string>(['contrast', 'metric', 'unit']);
const SUB_LAYOUTS = new Set<string>(['points', 'chain', 'contrast', 'metric', 'unit']);
const SUB_MAX_DEPTH = 2; // 子卡内部层数：items(1) → children(2)；相对卡面即第 2/3 层

/** 归一化一个 Node 的版式声明：未知版式剥掉、链路不套链路（相对 parentLayout）。 */
function normalizeLayout(raw: string, parentLayout: string, where: string): string {
  let layout = raw;
  if (layout && !SUB_LAYOUTS.has(layout)) {
    console.warn(`[cardExtract] ${where}：未知版式 "${layout}" → 降级为默认列表`);
    layout = '';
  }
  if (layout === 'chain' && parentLayout === 'chain') {
    console.warn(`[cardExtract] ${where}：链路不套链路 → 降级为默认列表`);
    layout = '';
  }
  return layout;
}

/**
 * 递归归一化子级 Node（板块以下）。嵌套矩阵（全部静默降级、只 warn 不抛错、渲染不中断）：
 * · 未知版式 → 剥 layout；链路不套链路 → 剥 layout
 * · 叶子（contrast/metric/unit）内部条目：剥掉一切 layout/children（原子单元）
 * · depth 超限剪掉更深层；每层最多 MAX_ITEMS 条
 */
function normalizeChild(raw: RawNode | undefined, parentLayout: string, depth: number): SubCardItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const label = trimmed(raw.text);
  if (!label) return null;
  const item: SubCardItem = { label, slot: null };
  if (trimmed(raw.value)) item.value = trimmed(raw.value);
  if (trimmed(raw.role)) item.role = trimmed(raw.role);

  if (LEAF_LAYOUTS.has(parentLayout)) {
    // 叶子内部条目：不允许再带结构
    if (raw.layout || raw.children?.length) console.warn(`[cardExtract] 叶子版式(${parentLayout})内的条目带了 layout/children，已剥除`);
    return item;
  }
  const layout = normalizeLayout(trimmed(raw.layout), parentLayout, '子级');
  if (layout && layout !== 'points') item.layout = layout as SubLayout;
  if (layout === 'chain' && trimmed(raw.loop)) item.loop = trimmed(raw.loop).slice(0, LOOP_MAX);

  if (Array.isArray(raw.children) && raw.children.length > 0) {
    if (depth >= SUB_MAX_DEPTH) {
      console.warn(`[cardExtract] 子级深度超限（第 ${depth + 1} 层），已剪枝 ${raw.children.length} 条`);
    } else {
      const kids = raw.children
        .slice(0, MAX_ITEMS)
        .map(c => normalizeChild(c, layout || 'points', depth + 1))
        .filter((c): c is SubCardItem => c !== null);
      if (kids.length > 0) item.children = kids;
    }
  }
  return item;
}

/** 把一个板块 Node 的 layout/children 收进内联子卡（detail.subCard）。无子级 → undefined。 */
function subFromSection(raw: RawNode, cardArchetype: CanvasArchetype): NodeSubCard | undefined {
  const kids = Array.isArray(raw.children) ? raw.children : [];
  if (kids.length === 0) return undefined;
  const layout = normalizeLayout(trimmed(raw.layout), cardArchetype, '板块');
  const archetype = (layout || 'points') as CanvasArchetype;
  // 子级 depth 从 1 起：subCard.items(1) → items[].children(2)，更深剪枝
  const items = kids
    .slice(0, MAX_ITEMS)
    .map(it => normalizeChild(it, archetype, 1))
    .filter((it): it is SubCardItem => it !== null);
  if (items.length === 0) return undefined;
  const sub: NodeSubCard = { archetype, title: '', items };
  if (archetype === 'chain' && trimmed(raw.loop)) sub.loop = trimmed(raw.loop).slice(0, LOOP_MAX);
  return sub;
}

function normalizeCard(raw: RawCard): ExtractedCard {
  // 整卡版式：只有 points（默认，不写 layout）/ chain；叶子不能成卡 → 降级 points（children 变并列板块）
  let rootLayout = trimmed(raw.layout);
  if (rootLayout && rootLayout !== 'chain') {
    if (LEAF_LAYOUTS.has(rootLayout)) console.warn(`[cardExtract] 整卡版式 "${rootLayout}" 是叶子（不能成卡）→ 降级为默认板块`);
    else if (rootLayout !== 'points') console.warn(`[cardExtract] 未知整卡版式 "${rootLayout}" → 降级为默认板块`);
    rootLayout = '';
  }
  const archetype: CanvasArchetype = rootLayout === 'chain' ? 'chain' : 'points';
  const slot = archetype === 'chain' ? 'step' : 'point';

  const title = trimmed(raw.topic).slice(0, TITLE_MAX);

  const sections = (Array.isArray(raw.children) ? raw.children : [])
    .filter(n => n && typeof n === 'object' && trimmed(n.text).length > 0)
    .slice(0, MAX_ITEMS);

  const nodes: ExtractedCardNode[] = sections.map((n, i) => ({
    id: crypto.randomUUID(),
    label: trimmed(n.text),
    detail: { role: 'point', summary: '', sections: [], subCard: subFromSection(n, archetype) },
    slot,
    orderIndex: i,
  }));

  // headline 缺失兜底：用 topic；再兜底用首个板块（避免空结论卡）
  const headline = (trimmed(raw.headline) || title || nodes[0]?.label || '').slice(0, HEADLINE_MAX);

  const card: ExtractedCard = { title, headline, archetype, nodes };
  if (archetype === 'chain' && trimmed(raw.loop)) card.loop = trimmed(raw.loop).slice(0, LOOP_MAX);
  return card;
}

function normalizeCards(raw: RawCards): ExtractedCard[] {
  const arr = Array.isArray(raw.cards) ? raw.cards : [];
  return arr.slice(0, MAX_CARDS).map(normalizeCard).filter(c => c.nodes.length > 0);
}

// ── 主流程 ────────────────────────────────────────────────────────────────────

async function callModel(systemPrompt: string, userPrompt: string, opts: { think?: boolean } = {}): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('未配置 DeepSeek API Key，请在设置中填写。');

  // 单卡（think=false）：关思考 + 强制 JSON（response_format），temperature 对齐原型 0.3。
  // 多话题切分（think=true）：开思考，让"有几个独立话题"的语义判断更准；开思考后不可传 temperature / response_format。
  const body: Record<string, unknown> = {
    model: EXTRACT_MODEL,
    thinking: opts.think ? THINKING_ON : THINKING_OFF,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_tokens: EXTRACT_MAX_TOKENS,
  };
  if (!opts.think) {
    body.temperature = 0.3;
    body.response_format = { type: 'json_object' };
  }

  // BEV-298 P1：走 aiFetch（超时 + 429/5xx/网络错重试）。非流式响应头在生成完毕后才
  // 到达，超时须覆盖整段生成；开思考的多话题切分耗时更长，给更大预算。
  const res = await aiFetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, { timeoutMs: opts.think ? 240_000 : 120_000 });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }
  return choice?.message?.content ?? '';
}

/**
 * 把单条 AI 回复提炼成一张结论卡（单轮、单卡）。
 * 单轮：调用方负责「一次触发 = 一次调用」。
 */
export async function extractCard(
  messageContent: string,
  ctx: BookContext,
  question?: string,
): Promise<ExtractedCard> {
  const content = await callModel(SYSTEM_PROMPT, buildUserPrompt(messageContent, ctx, question));
  return normalizeCard(parseJsonLoose<RawCard>(content));
}

/**
 * 多轮总结：把一段多轮讨论按话题切分成多张结论卡（单次调用返回 {cards:[…]}）。
 * 范围由调用方圈定（上次总结之后的增量）；空话题 / 无结论的不出卡。
 */
export async function extractCards(transcript: string, ctx: BookContext): Promise<ExtractedCard[]> {
  // 开思考：多话题语义切分是推理判断（"这段讨论有几个独立话题"），关思考易切粗。
  const content = await callModel(CARDS_SYSTEM_PROMPT, buildCardsUserPrompt(transcript, ctx), { think: true });
  return normalizeCards(parseJsonLoose<RawCards>(content));
}

/**
 * BEV-295 same_as 整合重写：两张同话题卡的文本 → 一张整合卡（单次调用）。
 * 入参是调用方渲染好的卡片纯文本（标题/结论/板块树），解析复用单卡契约。
 * 空卡（nodes.length===0）由调用方兜底退回拼接合并。
 */
export async function mergeCards(existingCardText: string, incomingCardText: string): Promise<ExtractedCard> {
  const user = `━━ 已有卡 ━━\n${existingCardText}\n\n━━ 新卡（同一话题的新讨论） ━━\n${incomingCardText}`;
  const content = await callModel(MERGE_SYSTEM_PROMPT, user);
  return normalizeCard(parseJsonLoose<RawCard>(content));
}
