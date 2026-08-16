/**
 * articleDraftService.ts — 从大纲生成文章草稿（大纲 2.0 · 阶段 5）
 *
 * PRD 6.4：用户选整纲或某一章 → 大纲的章序 / 观点序 / 层级决定文章结构、观点成为各级小节的
 * 核心表达、材料生成正文，范围内两端都在的语义关系只作论证与过渡的辅助。
 * 待整理区（PRD 5.7）与画布坐标（PRD 5.8）一律不进上下文。
 *
 * 结果是一次性草稿快照：流式吐给调用方，不落库、不反向改大纲、不成为新的内容事实源。
 * 上下文读取全部复用 outlineRead 的骨架档 / 详情档（材料的「新表优先、旧卡回退」双源口径
 * 在那里，只此一份）；超长大纲靠材料预算收口，见 MATERIAL_TOTAL_BUDGET。
 */

import { REL_LABEL_CN } from './canvas/types';
import {
  loadOutlineNodeDetails, loadOutlineSkeleton,
  type OutlineNodeDetail, type OutlineSkeleton, type OutlineSkeletonNode,
} from './canvas/outlineRead';
import { chatStream } from './llm/llmClient';
import { ARTICLE_DRAFT_MAX_TOKENS } from './llm/models';
import type { ChatOptions, ChatResult, LlmMessage, StreamHandlers } from './llm/types';
import { isAbortError } from './llm/types';
import {
  ARTICLE_DRAFT_SYSTEM_PROMPT, buildArticleDraftUserPrompt,
  type DraftChapter, type DraftNode, type DraftRelation,
} from './prompts/articleDraft';

/** 生成范围：给了 islandId 就是单章草稿，否则整纲。 */
export interface ArticleDraftScope {
  topicId: string;
  islandId?: string;
}

export interface ArticleDraftContext {
  scopeKind: 'outline' | 'chapter';
  chapters: DraftChapter[];
  relations: DraftRelation[];
  materialsTruncated: boolean;
  /** 范围内的观点 / 问题节点总数；0 = 空范围，不发起调用。 */
  nodeCount: number;
}

/**
 * 单条材料正文上限：材料本就是归纳后的短文本，超过这个长度多半是旧卡回退拼出来的整张卡，
 * 截断比整条丢弃好——前半段通常就是结论。
 */
export const MATERIAL_MAX_CHARS = 800;

/**
 * 全篇材料总预算。超长大纲的收口策略：按大纲顺序（章序 → 观点序 → 材料序）先来先得，
 * 预算耗尽后靠后的观点只保留陈述句、材料记成「另有 N 条未列出」并在 prompt 里明说。
 * 不做智能取舍（截断谁由顺序决定，可预期），也不因此丢结构——结构是文章的骨架。
 */
export const MATERIAL_TOTAL_BUDGET = 24000;

/** 语义关系条数上限：关系是辅助信息，多到刷屏就会挤掉材料的位置。 */
export const RELATION_MAX = 60;

export interface ArticleDraftDeps {
  loadSkeleton: (topicId: string) => Promise<OutlineSkeleton>;
  loadDetails: (topicId: string, nodeIds: string[]) => Promise<OutlineNodeDetail[]>;
  stream: (messages: LlmMessage[], handlers: StreamHandlers, opts: ChatOptions) => Promise<ChatResult>;
}

const defaultDeps: ArticleDraftDeps = {
  loadSkeleton: loadOutlineSkeleton,
  loadDetails: loadOutlineNodeDetails,
  stream: (messages, handlers, opts) => chatStream('articleDraft', messages, handlers, opts),
};

/** 先序收集范围内的节点 id（顺序 = 文章顺序，材料预算据此先来先得）。 */
function collectIds(nodes: OutlineSkeletonNode[], out: string[]): void {
  for (const node of nodes) {
    out.push(node.id);
    if (node.children) collectIds(node.children, out);
  }
}

/**
 * 组装生成上下文：骨架档给结构与顺序，详情档给材料正文与语义关系。
 * 单章范围只取那一章；待整理区（skeleton.inbox）任何情况下都不进。
 */
export async function loadArticleDraftContext(
  scope: ArticleDraftScope,
  deps: ArticleDraftDeps = defaultDeps,
): Promise<ArticleDraftContext> {
  const skeleton = await deps.loadSkeleton(scope.topicId);
  const chapters = scope.islandId
    ? skeleton.chapters.filter(ch => ch.id === scope.islandId)
    : skeleton.chapters;

  const ids: string[] = [];
  for (const ch of chapters) collectIds(ch.nodes, ids);
  const inScope = new Set(ids);
  const scopeKind: 'outline' | 'chapter' = scope.islandId ? 'chapter' : 'outline';
  if (ids.length === 0) {
    return { scopeKind, chapters: [], relations: [], materialsTruncated: false, nodeCount: 0 };
  }

  const details = await deps.loadDetails(scope.topicId, ids);
  const detailById = new Map(details.map(d => [d.id, d]));

  let budget = MATERIAL_TOTAL_BUDGET;
  let materialsTruncated = false;
  const relations: DraftRelation[] = [];

  const toDraftNode = (node: OutlineSkeletonNode): DraftNode => {
    const detail = detailById.get(node.id);
    const materials: DraftNode['materials'] = [];
    let omitted = 0;
    for (const m of detail?.materials ?? []) {
      const content = m.content.trim();
      if (!content) continue;
      if (budget <= 0) {
        omitted += 1;
        materialsTruncated = true;
        continue;
      }
      const clipped = content.length > MATERIAL_MAX_CHARS ? `${content.slice(0, MATERIAL_MAX_CHARS)}…` : content;
      budget -= clipped.length;
      materials.push({ content: clipped, ...(m.role ? { role: m.role } : {}) });
    }
    // 关系只从起点侧收一次：两端都在范围内时，对端的 in 记录是同一条边（同大纲侧栏口径）
    for (const rel of detail?.relations ?? []) {
      if (rel.direction !== 'out' || !inScope.has(rel.otherId)) continue;
      if (relations.length >= RELATION_MAX) break;
      relations.push({
        fromText: node.text,
        toText: rel.otherText,
        label: rel.label?.trim() || (rel.type ? REL_LABEL_CN[rel.type] : '') || '关联',
      });
    }
    return {
      kind: node.kind,
      text: node.text,
      materials,
      omitted,
      children: (node.children ?? []).map(toDraftNode),
    };
  };

  return {
    scopeKind,
    chapters: chapters.map(ch => ({ title: ch.title, nodes: ch.nodes.map(toDraftNode) })),
    relations,
    materialsTruncated,
    nodeCount: ids.length,
  };
}

export interface ArticleDraftResult {
  text: string;
  /** 用户中途停止：已生成的半篇照样交给调用方（预览 / 复制都还算数）。 */
  aborted: boolean;
}

/** 空范围的报错口径（入口本该置灰，这里兜底，绝不发空调用）。 */
export class EmptyOutlineScopeError extends Error {
  constructor() {
    super('这个范围里还没有观点，先往大纲里加内容再生成草稿。');
    this.name = 'EmptyOutlineScopeError';
  }
}

/**
 * 生成文章草稿（流式）。onDelta 的形状照 llm/types 的 StreamHandlers，中断走 opts.signal：
 * abort 后不抛给调用方，而是把已累积的正文连同 aborted=true 返回。
 */
export async function generateArticleDraft(
  scope: ArticleDraftScope,
  handlers: { onDelta?: (token: string, full: string) => void },
  opts: { signal?: AbortSignal; deps?: ArticleDraftDeps } = {},
): Promise<ArticleDraftResult> {
  const deps = opts.deps ?? defaultDeps;
  const context = await loadArticleDraftContext(scope, deps);
  if (context.nodeCount === 0) throw new EmptyOutlineScopeError();

  const messages: LlmMessage[] = [
    { role: 'system', content: ARTICLE_DRAFT_SYSTEM_PROMPT },
    { role: 'user', content: buildArticleDraftUserPrompt(context) },
  ];

  let full = '';
  try {
    const result = await deps.stream(
      messages,
      { onDelta: (token, acc) => { full = acc; handlers.onDelta?.(token, acc); } },
      {
        maxTokens: ARTICLE_DRAFT_MAX_TOKENS,
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    return { text: result.content || full, aborted: false };
  } catch (e) {
    // 中止不是失败：半篇草稿照常返回，其他错误照抛给调用方上屏
    if (isAbortError(e) || opts.signal?.aborted) return { text: full, aborted: true };
    throw e;
  }
}
