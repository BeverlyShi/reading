/**
 * cardExtractService.ts — 把 AI 回复提炼成「结论卡」（BEV-297 统一卡片模型）。
 *
 * BEV-297：模型输出 {topic, conclusion, summary, blocks}——卡片 = 结论（必填）+ 摘要（可选）
 * + 积木堆叠（text/list/table/timeline/quote，扁平不嵌套），与 CanvasNode 的存储结构
 * （label + detail_json{summary, sections}）一比一对齐。旧 Node 树契约（archetype/slot/subCard）
 * 已随本版退役：不再生成，存量卡由渲染层照常显示。
 *
 * 落库映射（见 ChatPanel/landing.ts landCard，表结构不变、零迁移）：
 *   topic → cluster.title；archetype 恒写哨兵 'card'（渲染层据此走 CanvasNode 单轨）；
 *   conclusion → node.label；summary + blocks → node.detail_json（sections 经 sanitizeSections
 *   净化，块 id 由写入层 serializeNodeDetail 分配）；headline/loopNote/slot/order_index 停止写入。
 *
 * 容错纪律（对齐原型「由真实坏例驱动，不预防性堆规则」）：
 *   conclusion 缺失 → 兜底 topic，再缺 = 空卡（调用方提示，不入库）；
 *   未知积木类型 → 有正文则降级 text，否则丢弃；积木内嵌套结构 → 经 sanitizeSections 剥除。
 */

import { chatComplete } from './llm/llmClient';
import { EXTRACT_MAX_TOKENS, LEAD_MAX_TOKENS, type LlmTaskName } from './llm/models';
import {
  SYSTEM_PROMPT, CARDS_SYSTEM_PROMPT, MERGE_SYSTEM_PROMPT,
  buildUserPrompt, buildCardsUserPrompt, buildMergeUserPrompt,
  SHARED_SYSTEM, buildLeadUserPrompt, buildBlocksUserPrompt, buildDimsUserPrompt,
} from './prompts/cardExtract';
import { parseJsonLoose } from './jsonParse';
import { sanitizeSections, type Section } from './canvasService';
import type { BookContext } from './aiChatService';

const TITLE_MAX = 40;
const CONCLUSION_MAX = 120;
const SUMMARY_MAX = 200;
const LOOP_MAX = 120;
const MAX_BLOCKS = 8;  // prompt 约定 1~6，解析层宽容到 8（护栏）
const MAX_CARDS = 8;   // 多轮总结单次最多产出的卡数（护栏）
const DIM_TITLE_MAX = 20;
const DIM_ITEM_MAX = 40;
const MAX_DIM_ITEMS = 8;
const MAX_DIMENSIONS = 16; // prompt 约定 3~12，解析层宽容到 16（护栏）

// ── 对外类型 ────────────────────────────────────────────────────────────────

/** BEV-297 统一卡片：一张卡 = 一行 canvas_nodes。空卡判据：conclusion 为空。 */
export interface ExtractedCard {
  /** 卡片主题（短，作 cluster.title） */
  title: string;
  /** 结论行（必填；空 = 提炼失败/无可提炼内容，调用方不入库） */
  conclusion: string;
  /** 一句话摘要（可选，落 detail.summary） */
  summary: string;
  /** 积木堆叠（已净化；空数组 = 纯结论卡，合法） */
  sections: Section[];
  /** 形态：card=卡片、framework=研究框架（并列维度）。安全默认见 normalizeCard 注释。 */
  kind: 'card' | 'framework';
}

/** 空卡判据（提炼失败/无内容）。 */
export const isEmptyCard = (c: ExtractedCard): boolean => !c.conclusion;

/** 框架维度（第二段·框架分支的输出单元） */
export interface ExtractedDimension {
  title: string;
  items: string[];
}

/** 少于 2 个维度不成其为框架，调用方据此回退（阶段 2 用）。 */
export const isEmptyDimensions = (d: ExtractedDimension[]): boolean => d.length < 2;

// ── 容错解析（模型 JSON → ExtractedCard；静默降级、永不抛错）──────────────────

interface RawBlock {
  type?: unknown; title?: unknown;
  content?: unknown; body?: unknown; text?: unknown;
  items?: unknown; headers?: unknown; rows?: unknown;
  steps?: unknown; loop?: unknown; source?: unknown;
}
interface RawCard { topic?: unknown; conclusion?: unknown; summary?: unknown; blocks?: unknown; kind?: unknown }
interface RawCards { cards?: unknown }
interface RawDimension { title?: unknown; items?: unknown }
interface RawDimensions { dimensions?: unknown }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimmed = (v: unknown): string => str(v).trim();

const KNOWN_TYPES = new Set(['text', 'list', 'table', 'timeline', 'quote']);

/** timeline 的 steps：宽容接受 {time,label} 对象或纯字符串（字符串 → time 留空）。 */
function stepToItem(raw: unknown): { time: string; label: string } | null {
  if (typeof raw === 'string') {
    const label = raw.trim();
    return label ? { time: '', label } : null;
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    const label = trimmed(o.label) || trimmed(o.text) || trimmed(o.content);
    return label ? { time: trimmed(o.time), label } : null;
  }
  return null;
}

/**
 * 单块积木：模型字段名 → 存储字段名（content→body、steps→items），未知类型降级 text。
 * 只做名字翻译与降级，形状校验交给 sanitizeSections（与手动编辑写入同一套纪律）。
 */
function blockToSection(raw: RawBlock): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const type = trimmed(raw.type);
  const title = trimmed(raw.title);
  const body = trimmed(raw.content) || trimmed(raw.body) || trimmed(raw.text);

  if (!KNOWN_TYPES.has(type)) {
    if (body) {
      console.warn(`[cardExtract] 未知积木类型 "${type}" → 降级为 text`);
      return { type: 'text', title, body };
    }
    console.warn(`[cardExtract] 未知积木类型 "${type}" 且无正文 → 丢弃`);
    return null;
  }
  switch (type) {
    case 'text':  return { type, title, body };
    case 'list':  return { type, title, items: raw.items };
    case 'table': return { type, title, headers: raw.headers, rows: raw.rows };
    case 'timeline': {
      const steps = Array.isArray(raw.steps) ? raw.steps : Array.isArray(raw.items) ? raw.items : [];
      const items = steps.map(stepToItem).filter(Boolean);
      const loop = trimmed(raw.loop).slice(0, LOOP_MAX);
      return loop ? { type, title, items, loop } : { type, title, items };
    }
    case 'quote': return { type, title, body, source: raw.source };
    default: return null;
  }
}

/**
 * blocks 字段单独抽出：normalizeCard（旧三段/lead 段兜底）与 extractCardBlocks（第二段·卡片分支）
 * 共用同一条解析路径，不复制粘贴。
 */
function normalizeBlocks(raw: { blocks?: unknown }): Section[] {
  const blocks = (Array.isArray(raw.blocks) ? raw.blocks : [])
    .slice(0, MAX_BLOCKS)
    .map(b => blockToSection(b as RawBlock))
    .filter((b): b is Record<string, unknown> => b !== null);
  return sanitizeSections(blocks);
}

export function normalizeCard(raw: RawCard): ExtractedCard {
  const title = trimmed(raw.topic).slice(0, TITLE_MAX);
  // conclusion 必填：缺失兜底 topic；再缺 = 空卡（调用方据 isEmptyCard 提示，不入库）
  const conclusion = (trimmed(raw.conclusion) || title).slice(0, CONCLUSION_MAX);
  const summary = trimmed(raw.summary).slice(0, SUMMARY_MAX);
  const sections = normalizeBlocks(raw);
  // 安全默认：只有严格等于 'framework' 才当框架，其余一律 card。
  // 内容型误判成框架 = 画布被一堆空壳污染（灾难）；框架型误判成内容 = 压成一张卡
  // （就是现在的样子，无损）。所以宁可漏判。
  const kind = raw.kind === 'framework' ? 'framework' : 'card';

  return { title, conclusion, summary, sections, kind };
}

export function normalizeCards(raw: RawCards): ExtractedCard[] {
  const arr = Array.isArray(raw.cards) ? raw.cards : [];
  return arr.slice(0, MAX_CARDS).map(c => normalizeCard(c as RawCard)).filter(c => !isEmptyCard(c));
}

/** dimensions 字段：静默降级、永不抛错（与 normalizeCard 同纪律）。 */
export function normalizeDimensions(raw: RawDimensions): ExtractedDimension[] {
  const arr = Array.isArray(raw.dimensions) ? raw.dimensions : [];
  return arr
    .slice(0, MAX_DIMENSIONS)
    .map((d): ExtractedDimension | null => {
      const dim = d as RawDimension;
      const title = trimmed(dim.title).slice(0, DIM_TITLE_MAX);
      if (!title) return null;
      const items = (Array.isArray(dim.items) ? dim.items : [])
        .map(i => trimmed(i).slice(0, DIM_ITEM_MAX))
        .filter(i => i.length > 0)
        .slice(0, MAX_DIM_ITEMS);
      return { title, items };
    })
    .filter((d): d is ExtractedDimension => d !== null);
}

// ── 主流程 ────────────────────────────────────────────────────────────────────

interface CallModelOpts {
  think?: boolean;
  /** 任务名，缺省 'cardExtract'（旧三段沿用）；两段式新入口各传各的任务名以独立记账/配模型 */
  task?: LlmTaskName;
  /** 缺省 EXTRACT_MAX_TOKENS（旧三段沿用）；lead/dims 段传各自的预算 */
  maxTokens?: number;
  /** 缺省按 think 派生（旧三段沿用）；两段式新入口各传各的超时预算 */
  timeoutMs?: number;
}

/**
 * 打点纪律（本期决策依据）：每次调用后打一行 [提炼耗时]，成功记 ms + token 用量，
 * 失败也要记 ms + err=1——否则超时样本会从统计里消失，看不出真实的失败率/耗时分布。
 * 注意：这里量的是整段调用耗时（非流式响应头在生成完毕才到达，测不出 TTFT），
 * 但这恰是两段式要优化的目标本身——lead 段的总时长就是用户等待的地板。
 */
async function callModel(systemPrompt: string, userPrompt: string, opts: CallModelOpts = {}): Promise<string> {
  const task = opts.task ?? 'cardExtract';
  const maxTokens = opts.maxTokens ?? EXTRACT_MAX_TOKENS;
  // 单卡（think=false）：关思考 + 强制 JSON（responseFormat），temperature 对齐原型 0.3。
  // 多话题切分（think=true）：开思考，让"有几个独立话题"的语义判断更准；开思考后不可传
  // temperature / responseFormat。非流式响应头在生成完毕后才到达，超时须覆盖整段生成；
  // 开思考的多话题切分耗时更长，给更大预算。
  const timeoutMs = opts.timeoutMs ?? (opts.think ? 240_000 : 120_000);

  const t0 = performance.now();
  let result;
  try {
    result = await chatComplete(task, [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ], {
      thinking: opts.think === true,
      maxTokens,
      ...(opts.think ? {} : { temperature: 0.3, responseFormat: 'json' as const }),
      timeoutMs,
    });
  } catch (err) {
    console.log(`[提炼耗时] task=${task} ms=${Math.round(performance.now() - t0)} err=1`);
    throw err;
  }

  const { content, finishReason, usage } = result;
  // 截断是失败，日志里必须带 err=1：它同样会让整条提炼抛错，若记成成功样本，
  // §2.4 要量的失败率会被系统性低估（lead 段 512 预算下截断是真实风险）。
  const tail = `ms=${Math.round(performance.now() - t0)} in=${usage?.promptTokens ?? '?'} out=${usage?.completionTokens ?? '?'}`;
  if (finishReason === 'length') {
    console.log(`[提炼耗时] task=${task} ${tail} err=1 trunc=1`);
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }
  console.log(`[提炼耗时] task=${task} ${tail}`);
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
 * 入参是调用方渲染好的卡片纯文本（主题/结论/积木），解析复用单卡契约。
 * 空卡（isEmptyCard）由调用方兜底退回拼接合并。
 */
export async function mergeCards(existingCardText: string, incomingCardText: string): Promise<ExtractedCard> {
  const content = await callModel(MERGE_SYSTEM_PROMPT, buildMergeUserPrompt(existingCardText, incomingCardText));
  return normalizeCard(parseJsonLoose<RawCard>(content));
}

// ── 两段式新入口（拆分提炼延迟；本期仅 service 层，UI/落盘/store 未接入）──────────

/**
 * 第一段（lead）：秒级出 topic/conclusion/summary + 形态判别（kind）。
 * system/user 前缀与 extractCardBlocks/extractFrameworkDimensions 逐字相同（吃 DeepSeek 前缀缓存）。
 * 本段不出 blocks；normalizeCard 对缺失 blocks 天然解析为 sections: []，无需特判。
 */
export async function extractCardLead(
  messageContent: string,
  ctx: BookContext,
  question?: string,
): Promise<ExtractedCard> {
  const content = await callModel(SHARED_SYSTEM, buildLeadUserPrompt(messageContent, ctx, question), {
    task: 'cardExtractLead',
    maxTokens: LEAD_MAX_TOKENS,
    timeoutMs: 30_000,
  });
  return normalizeCard(parseJsonLoose<RawCard>(content));
}

/**
 * 第二段·卡片分支：吃 lead 结果（不重新生成 topic/conclusion/summary）补齐积木。
 * 任务名沿用 'cardExtract'，与旧三段共享同一模型配置/预算。
 */
export async function extractCardBlocks(
  messageContent: string,
  ctx: BookContext,
  question: string | undefined,
  lead: ExtractedCard,
): Promise<Section[]> {
  const content = await callModel(
    SHARED_SYSTEM,
    buildBlocksUserPrompt(messageContent, ctx, question, lead),
    { task: 'cardExtract', maxTokens: EXTRACT_MAX_TOKENS, timeoutMs: 120_000 },
  );
  return normalizeBlocks(parseJsonLoose<{ blocks?: unknown }>(content));
}

/**
 * 第二段·框架分支：吃 lead 结果抽取并列维度（研究框架形态）。
 */
export async function extractFrameworkDimensions(
  messageContent: string,
  ctx: BookContext,
  question: string | undefined,
  lead: ExtractedCard,
): Promise<ExtractedDimension[]> {
  const content = await callModel(
    SHARED_SYSTEM,
    buildDimsUserPrompt(messageContent, ctx, question, lead),
    { task: 'frameworkDims', maxTokens: 2048, timeoutMs: 60_000 },
  );
  return normalizeDimensions(parseJsonLoose<RawDimensions>(content));
}
