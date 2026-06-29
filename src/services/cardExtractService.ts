/**
 * cardExtractService.ts — BEV-285 / 阶段1：把一条 AI 回复提炼成一张「结论卡」。
 *
 * 与旧 canvasExtractService（出「节点+边」图）并行、互不影响：本服务出「结论卡」——
 *   结论先行(headline) + 版式(archetype) + 有序要点(items)；关系写进要点文本、不产边。
 * 每个要点可带 drill（下钻溯源），收敛进 node.detail.sections（复用 5 积木 + sanitizeSections）。
 *
 * 复用 aiChatService 同款 appFetch + getApiKey；模型/思考开关见 deepseekModels（v4-pro + 关思考）。
 * 输出契约对应 prototype/结论卡-全流程原型.html 的 system prompt（单卡版）。
 *
 * 落库映射（见 ChatPanel.landCard）：
 *   topic → cluster.title；headline → cluster.headline；archetype → cluster.archetype；
 *   每个 item → 一个 node（label=text、slot、orderIndex；detail.sections=drill）；edges 恒为空。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import type { BookContext } from './aiChatService';
import { sanitizeSections } from './canvasService';
import type { CanvasArchetype, NodeDetail, NodeRole } from './canvasService';
import { EXTRACT_MODEL, THINKING_OFF, EXTRACT_MAX_TOKENS } from './deepseekModels';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

const TITLE_MAX = 40;
const HEADLINE_MAX = 120;
const QUESTION_MAX = 200;
const MAX_ITEMS = 12;
const MAX_CARDS = 8; // 多轮总结单次最多产出的卡数（护栏）

const ARCHETYPES: CanvasArchetype[] = ['points', 'hublist', 'chain', 'contrast', 'unit', 'problem_solution'];

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface ExtractedCardNode {
  id: string;
  label: string;
  /** 卡内要点恒有 detail（卡片外壳）；sections 为下钻溯源，可空 */
  detail: NodeDetail;
  /** 版式槽位：'point'|'left'|'right'|'hub'|'item'|'step'|'unit'|'problem'|'solution' 等；渲染层据此排布 */
  slot: string | null;
  /** 卡内阅读顺序（0 起） */
  orderIndex: number;
}

export interface ExtractedCard {
  /** 簇主题（短，作 cluster.title） */
  title: string;
  /** 一句话结论（结论先行） */
  headline: string;
  /** 版式（固定菜单；不合法时回落 points） */
  archetype: CanvasArchetype;
  /** 有序要点；空 = 无可提炼内容（上层提示，不入库） */
  nodes: ExtractedCardNode[];
}

// ── Prompt ──────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = '你是阅读结论卡生成器，只返回 JSON，不输出任何其他内容。';

function buildHeader(ctx: BookContext): string {
  return `书名：${ctx.title}  作者：${ctx.author || '未知'}  章节：${ctx.currentChapter || '未知'}`;
}

const CARD_RULES = `把这段内容总结成一张「结论卡」——结论先行、可线性阅读。只返回 JSON。

工作顺序（必须遵守）：
1. 先想清楚：核心结论是什么？支撑它的要点/证据有哪些？
2. 再判断结论的逻辑形状，从固定菜单选一个 archetype：
   · points 要点式：一个论点 + 几条支撑（最通用）
   · hublist 清单·枢纽式：一个中心概念 + 一组并列要素
   · chain 链路式：因果链 / 流程 / 循环（有先后）
   · contrast 对比式：A 与 B 两方对照
   · unit 单元式：一个定义，或一个公式/关系式
   · problem_solution 问题→方案：先点出问题，再给方案
3. 形状不明显时一律回落 points；不要为了用花哨版式而硬套结构。
4. 关系（对比/因果/反驳/依赖）用语言写进 item.text，不要画边、不要产生节点间关系。
5. 尽量给每个要点配 drill：把它依据的原文片段 / 讨论原话放进去，供下钻溯源。

各 archetype 的 item.slot 取值：
· points → 每条 "point"
· hublist → 中心要素 "hub"，其余 "item"
· chain → 每一步 "step"（items 顺序即先后）
· contrast → 左栏 "left"，右栏 "right"
· unit → "unit"
· problem_solution → 问题 "problem"，方案及其步骤 "solution"

drill（下钻溯源，可省略；只在确有依据时给）：
· {"view":"points","items":["要点1","要点2"]}
· {"view":"list","items":[["名称","说明"]]}
· {"view":"quotes","items":[{"q":"逐字原文片段"},{"g":"中文解读"}]}
· {"view":"qa","items":[{"role":"user","text":"提问"},{"role":"ai","text":"回答"}]}
· {"view":"chain","nodes":["A","B"],"loop":"回环说明（可省）"}

返回格式（只返回这个 JSON 对象，不要 markdown、不要解释）：
{
  "topic": "簇主题，≤20 字，完整成词",
  "headline": "一句话结论",
  "archetype": "points",
  "items": [
    { "text": "要点文本", "slot": "point", "drill": {"view":"points","items":["依据片段"]} }
  ]
}`;

function buildUserPrompt(messageContent: string, ctx: BookContext, question?: string): string {
  const q = question?.trim().slice(0, QUESTION_MAX);
  const qaBlock = q ? `用户问题：${q}\n\nAI 回复：${messageContent}` : `AI 回复：${messageContent}`;
  return `${buildHeader(ctx)}

${CARD_RULES}

${q ? '结合「用户问题 + AI 回复」总结，topic 概括主题、headline 给出结论；结构只从 AI 回复抽取，问题仅用于理解主题。' : ''}

${qaBlock}`;
}

// 多轮总结：按话题切分成多张卡（自包含 slot / drill 规格，单次返回 {cards:[…]}）
const CARDS_RULES = `把下面这段【多轮讨论】总结成若干张「结论卡」——先按【话题】切分，每个独立话题一张卡。只返回 JSON。

工作顺序：
1. 先识别讨论涉及几个【独立话题】：同一话题的多轮合并成一张卡；不同话题分开；闲聊 / 无结论的不出卡。
2. 每张卡：先抽结论 → 从菜单选 archetype（points/hublist/chain/contrast/unit/problem_solution，不明显回落 points）→ 列要点；关系写进 item.text、不画边；尽量给 drill 溯源。

item.slot 取值：points→"point"；hublist→中心"hub"其余"item"；chain→"step"；contrast→"left"/"right"；unit→"unit"；problem_solution→"problem"/"solution"。
drill（可省）：{"view":"points","items":[...]} / {"view":"list","items":[["名","说明"]]} / {"view":"quotes","items":[{"q":"原文"},{"g":"解读"}]} / {"view":"qa","items":[{"role":"user","text":""},{"role":"ai","text":""}]} / {"view":"chain","nodes":[...],"loop":""}

返回格式（只返回这个 JSON 对象）：
{ "cards": [
  { "topic":"话题主题，≤20 字", "headline":"该话题一句话结论", "archetype":"points",
    "items":[ {"text":"要点文本","slot":"point","drill":{"view":"points","items":["依据片段"]}} ] }
] }`;

function buildCardsUserPrompt(transcript: string, ctx: BookContext): string {
  return `${buildHeader(ctx)}

${CARDS_RULES}

━━ 多轮讨论 ━━
${transcript}`;
}

// ── 容错解析 ────────────────────────────────────────────────────────────────

interface RawDrill { view?: string; items?: unknown; nodes?: unknown; loop?: unknown }
interface RawItem { text?: string; slot?: string; drill?: RawDrill }
interface RawCard { topic?: string; headline?: string; archetype?: string; items?: RawItem[] }
interface RawCards { cards?: RawCard[] }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimmed = (v: unknown): string => str(v).trim();

/**
 * 把一个 drill 转成 sections（再过 sanitizeSections 净化，复用 5 积木单一事实源）。
 * view 缺失 / 非法 / 内容空 → 返回 []（该要点无下钻，渲染层只显示 label）。本函数永不抛错。
 */
function drillToSections(drill: RawDrill | undefined): NodeDetail['sections'] {
  if (!drill || typeof drill !== 'object') return [];
  const built: unknown[] = [];
  const items = Array.isArray(drill.items) ? drill.items : [];

  switch (drill.view) {
    case 'points':
      built.push({ type: 'list', title: '', items: items.map(trimmed).filter(Boolean) });
      break;
    case 'list':
      built.push({
        type: 'list', title: '',
        items: items
          .filter(Array.isArray)
          .map(pair => {
            const name = trimmed((pair as unknown[])[0]);
            const desc = trimmed((pair as unknown[])[1]);
            return desc ? `${name} — ${desc}` : name;
          })
          .filter(Boolean),
      });
      break;
    case 'quotes':
      for (const it of items) {
        if (!it || typeof it !== 'object') continue;
        const o = it as Record<string, unknown>;
        if (trimmed(o.q)) built.push({ type: 'quote', title: '', body: trimmed(o.q) });
        else if (trimmed(o.g)) built.push({ type: 'text', title: '', body: trimmed(o.g) });
      }
      break;
    case 'qa':
      for (const it of items) {
        if (!it || typeof it !== 'object') continue;
        const o = it as Record<string, unknown>;
        const body = trimmed(o.text);
        if (body) built.push({ type: 'text', title: o.role === 'user' ? '你的提问' : 'AI 回答', body });
      }
      break;
    case 'chain': {
      const nodes = (Array.isArray(drill.nodes) ? drill.nodes : []).map(trimmed).filter(Boolean);
      if (nodes.length) built.push({ type: 'list', title: '', items: nodes });
      if (trimmed(drill.loop)) built.push({ type: 'text', title: '', body: trimmed(drill.loop) });
      break;
    }
    default:
      return [];
  }
  return sanitizeSections(built);
}

/** 槽位的角色映射：枢纽/单元/问题视为 concept（更突出），其余为 point */
function roleForSlot(slot: string): NodeRole {
  return slot === 'hub' || slot === 'unit' || slot === 'problem' ? 'concept' : 'point';
}

function defaultSlot(archetype: CanvasArchetype): string {
  switch (archetype) {
    case 'hublist': return 'item';
    case 'chain': return 'step';
    case 'unit': return 'unit';
    case 'problem_solution': return 'solution';
    default: return 'point';
  }
}

function normalizeCard(raw: RawCard): ExtractedCard {
  const archetype: CanvasArchetype = ARCHETYPES.includes(raw.archetype as CanvasArchetype)
    ? (raw.archetype as CanvasArchetype)
    : 'points'; // 形状不明显 / 非法 → 回落 points

  const title = trimmed(raw.topic).slice(0, TITLE_MAX);

  const rawItems = (raw.items ?? [])
    .filter(it => trimmed(it?.text).length > 0)
    .slice(0, MAX_ITEMS);

  const nodes: ExtractedCardNode[] = rawItems.map((it, i) => {
    const slot = trimmed(it.slot) || defaultSlot(archetype);
    return {
      id: crypto.randomUUID(),
      label: trimmed(it.text),
      detail: { role: roleForSlot(slot), summary: '', sections: drillToSections(it.drill) },
      slot,
      orderIndex: i,
    };
  });

  // headline 缺失兜底：用 topic；再兜底用首个要点（避免空结论卡）
  const headline = (trimmed(raw.headline) || title || nodes[0]?.label || '').slice(0, HEADLINE_MAX);

  return { title, headline, archetype, nodes };
}

function normalizeCards(raw: RawCards): ExtractedCard[] {
  const arr = Array.isArray(raw.cards) ? raw.cards : [];
  return arr.slice(0, MAX_CARDS).map(normalizeCard).filter(c => c.nodes.length > 0);
}

// ── 主流程 ────────────────────────────────────────────────────────────────────

async function callModel(userPrompt: string): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('未配置 DeepSeek API Key，请在设置中填写。');

  const res = await appFetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: EXTRACT_MODEL,
      thinking: THINKING_OFF, // 关思考：token 预算全留给 JSON 正文，规避截断
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.1,
      max_tokens: EXTRACT_MAX_TOKENS,
    }),
  });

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
 * 单轮：调用方负责「一次触发 = 一次调用」。多轮总结（cards[]）在阶段3 另做。
 */
export async function extractCard(
  messageContent: string,
  ctx: BookContext,
  question?: string,
): Promise<ExtractedCard> {
  const content = await callModel(buildUserPrompt(messageContent, ctx, question));
  return normalizeCard(parseJsonLoose<RawCard>(content));
}

/**
 * 多轮总结：把一段多轮讨论按话题切分成多张结论卡（单次调用返回 {cards:[…]}）。
 * 范围由调用方圈定（上次总结之后的增量）；空话题 / 无结论的不出卡。
 */
export async function extractCards(transcript: string, ctx: BookContext): Promise<ExtractedCard[]> {
  const content = await callModel(buildCardsUserPrompt(transcript, ctx));
  return normalizeCards(parseJsonLoose<RawCards>(content));
}
