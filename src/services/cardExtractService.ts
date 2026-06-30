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
import type { CanvasArchetype, NodeDetail, NodeRole, NodeSubCard } from './canvasService';
import { EXTRACT_MODEL, THINKING_OFF, THINKING_ON, EXTRACT_MAX_TOKENS } from './deepseekModels';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

const TITLE_MAX = 40;
const HEADLINE_MAX = 120;
const QUESTION_MAX = 200;
const MAX_ITEMS = 12;
const MAX_CARDS = 8; // 多轮总结单次最多产出的卡数（护栏）

const ARCHETYPES: CanvasArchetype[] = ['points', 'chain', 'contrast', 'unit', 'problem_solution', 'metric', 'hierarchy'];

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface ExtractedCardNode {
  id: string;
  label: string;
  /** 卡内要点恒有 detail（卡片外壳）；sections 为下钻溯源，可空 */
  detail: NodeDetail;
  /** 版式槽位：point|step|lhead|left|rhead|right|term|en|def|problem|solution|root|child；
   *  metric 例外：slot 承载该指标的数值字符串（如 "32.8%"）。渲染层据此排布 */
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
   · points 要点式：一个论点 + 几条并列支撑（最通用）
   · chain 链路式：因果 / 步骤 / 时间 / 发展（有先后）
   · contrast 对比式：A 与 B 两方对照
   · unit 单元式：一个概念的定义 / 公式 / 关系式
   · problem_solution 问题→方案：先点出问题，再给对策
   · metric 指标卡：一组关键数字（CAGR、占比、倍数、年限等）的对照
   · hierarchy 分类层级卡：一个大类拆成几个子类（总分 / 归类）
3. 形状不明显时一律回落 points；不要为了用花哨版式而硬套结构。
4. 关系（对比/因果/反驳/依赖）用语言写进 item.text，不要画边、不要产生节点间关系。
5. 尽量给每个要点配 drill：把它依据的原文片段 / 讨论原话放进去，供下钻溯源。

各 archetype 的 item 规则（text 为要点文本，slot 见下）：
· points → 每条 slot "point"
· chain → 每一步 slot "step"（items 顺序即先后）
· contrast → 左栏标题 slot "lhead"、左栏要点 "left"；右栏标题 "rhead"、右栏要点 "right"
· unit → 术语 slot "term"；英文/全称 "en"（可省）；释义 "def"
· problem_solution → 问题 slot "problem"；方案逐条 "solution"
· metric → 每条 text 放指标名称（如"长鑫"），slot 放该指标的数值字符串（如"32.8%"）
· hierarchy → 父类一条 slot "root"；子类每条 slot "child"，text 用「子类名：一句话说明」

嵌套子卡（可选，仅 points / chain 的要点）：若某个要点本身又是一组细化 / 步骤 / 对比，给它加 sub:{"topic":"子卡小标题","archetype":"版式","items":[{"text":"...","slot":"..."}]} —— sub 就是挂在这条要点下的一张子卡（自己的小标题 + 版式 + 子要点）。**子卡内不可再嵌套**（items 里不要再出现 sub）；其余版式的要点不要加 sub；没有真正的细化关系就别硬塞。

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
2. 每张卡：先抽结论 → 从菜单选 archetype（不明显回落 points）→ 列要点；关系写进 item.text、不画边；尽量给 drill 溯源。
   archetype 菜单：points 要点式（论点+并列支撑）· chain 链路式（因果/步骤/时间/发展）· contrast 对比式（两方对照）· unit 单元式（概念定义/公式）· problem_solution 问题→方案 · metric 指标卡（一组关键数字对照）· hierarchy 分类层级卡（大类拆子类）。

item.slot 取值：
· points→"point"；chain→"step"（顺序即先后）；problem_solution→问题"problem"、方案"solution"
· contrast→左栏标题"lhead"/要点"left"，右栏标题"rhead"/要点"right"
· unit→术语"term"、全称"en"(可省)、释义"def"
· metric→每条 text 放指标名、slot 放数值字符串（如"32.8%"）
· hierarchy→父类一条"root"，子类每条"child"（text 用「子类名：说明」）

嵌套子卡（可选，仅 points/chain 的要点）：某个要点本身又是一组细化/步骤时，可给它加 sub:{"topic":"子卡标题","archetype":"版式","items":[{"text":"","slot":""}]}（挂在该要点下的一张子卡，一层，子卡内不可再加 sub）。没有真正的从属/细化关系就别加。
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
interface RawSub { topic?: string; archetype?: string; items?: { text?: string; slot?: string }[] }
interface RawItem { text?: string; slot?: string; drill?: RawDrill; sub?: RawSub }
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

/** 槽位的角色映射：术语/问题/父类视为 concept（更突出），其余为 point */
function roleForSlot(slot: string): NodeRole {
  return slot === 'term' || slot === 'problem' || slot === 'root' ? 'concept' : 'point';
}

function defaultSlot(archetype: CanvasArchetype): string {
  switch (archetype) {
    case 'chain': return 'step';
    case 'unit': return 'def';
    case 'problem_solution': return 'solution';
    case 'hierarchy': return 'child';
    case 'metric': return '';        // metric 的 slot 用于承载数值，缺省留空
    default: return 'point';
  }
}

/** BEV-285 阶段2：把要点的 sub 解析成内联子卡。仅 points/chain 的要点允许带；子卡内不再嵌套。 */
function subFromRaw(raw: RawSub | undefined, parentArchetype: CanvasArchetype): NodeSubCard | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  if (parentArchetype !== 'points' && parentArchetype !== 'chain') return undefined;
  const archetype: CanvasArchetype = ARCHETYPES.includes(raw.archetype as CanvasArchetype)
    ? (raw.archetype as CanvasArchetype) : 'points';
  const items = (raw.items ?? [])
    .filter(it => trimmed(it?.text).length > 0)
    .slice(0, MAX_ITEMS)
    .map(it => ({ label: trimmed(it.text), slot: trimmed(it.slot) || null }));
  if (items.length === 0) return undefined;
  return { archetype, title: trimmed(raw.topic).slice(0, TITLE_MAX), items };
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
      detail: { role: roleForSlot(slot), summary: '', sections: drillToSections(it.drill), subCard: subFromRaw(it.sub, archetype) },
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

async function callModel(userPrompt: string, opts: { think?: boolean } = {}): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('未配置 DeepSeek API Key，请在设置中填写。');

  // 单卡（think=false）：关思考，token 预算全留给 JSON 正文、规避截断。
  // 多话题切分（think=true）：开思考，让"有几个独立话题"的语义判断更准；开思考后不可传 temperature。
  const body: Record<string, unknown> = {
    model: EXTRACT_MODEL,
    thinking: opts.think ? THINKING_ON : THINKING_OFF,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    max_tokens: EXTRACT_MAX_TOKENS,
  };
  if (!opts.think) body.temperature = 0.1;

  const res = await appFetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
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
  // 开思考：多话题语义切分是推理判断（"这段讨论有几个独立话题"），关思考易切粗。
  const content = await callModel(buildCardsUserPrompt(transcript, ctx), { think: true });
  return normalizeCards(parseJsonLoose<RawCards>(content));
}
