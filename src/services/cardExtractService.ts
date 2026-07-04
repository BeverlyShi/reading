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

import { chatComplete } from './llm/llmClient';
import { EXTRACT_MAX_TOKENS } from './llm/models';
import {
  SYSTEM_PROMPT, CARDS_SYSTEM_PROMPT, MERGE_SYSTEM_PROMPT,
  buildUserPrompt, buildCardsUserPrompt, buildMergeUserPrompt,
} from './prompts/cardExtract';
import { parseJsonLoose } from './jsonParse';
import type { BookContext } from './aiChatService';
import type { CanvasArchetype, NodeDetail, NodeSubCard, SubCardItem, SubLayout } from './canvasService';

const TITLE_MAX = 40;
const HEADLINE_MAX = 120;
const LOOP_MAX = 120;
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

// ── Prompt 已集中到 prompts/cardExtract.ts（三段 system + user 构建器）──────────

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
  // 单卡（think=false）：关思考 + 强制 JSON（responseFormat），temperature 对齐原型 0.3。
  // 多话题切分（think=true）：开思考，让"有几个独立话题"的语义判断更准；开思考后不可传
  // temperature / responseFormat。非流式响应头在生成完毕后才到达，超时须覆盖整段生成；
  // 开思考的多话题切分耗时更长，给更大预算。
  const { content, finishReason } = await chatComplete('cardExtract', [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ], {
    thinking: opts.think === true,
    maxTokens: EXTRACT_MAX_TOKENS,
    ...(opts.think ? {} : { temperature: 0.3, responseFormat: 'json' as const }),
    timeoutMs: opts.think ? 240_000 : 120_000,
  });

  if (finishReason === 'length') {
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }
  return content;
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
  const content = await callModel(MERGE_SYSTEM_PROMPT, buildMergeUserPrompt(existingCardText, incomingCardText));
  return normalizeCard(parseJsonLoose<RawCard>(content));
}
