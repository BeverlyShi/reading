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
 *
 * 生成文章收编为 agent 能力（批次B）后，本文件多了一位「写作执行器」executeWriteArticle：
 * 取材照旧（预算逻辑一字不改），但产出物边写边落 canvas_articles、过程走 articleEvents，
 * 且**绝不向上抛错**——它的调用方是工具层，失败要讲给模型听，不是砸运行时。
 * 旧的 generateArticleDraft（面板直连、不落库）保持原样，两条路并存到面板下线。
 */

import { REL_LABEL_CN, type CanvasArticle } from './canvas/types';
import {
  beginArticleWrite, finishArticleWrite, updateArticleContent,
} from './canvas/articles';
import { emitArticleWrite, type ArticleWriteEvent } from './canvas/articleEvents';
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
import { ARTICLE_WRITING_SKILL } from './prompts/skills/articleWriting';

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

// ── 写作执行器（write_article 的执行侧） ──────────────────────────────────────

/** 整纲范围的展示名：回执与产出物标题都用它（章节范围用章节标题）。 */
const WHOLE_OUTLINE_LABEL = '整份大纲';

/**
 * 流式途中的落库间隔。事件按 token 发（内存里便宜），落库按秒节流：正文每来一个字就写一次
 * SQLite，长文能写出几千次 UPDATE，而库里那份的用途是「中途崩了还留着」，秒级足够。
 */
export const ARTICLE_SAVE_INTERVAL_MS = 1000;

export interface WriteArticleReceipt {
  status: 'done' | 'aborted' | 'error' | 'empty_scope';
  /** 「整份大纲」或章节标题 */
  scopeLabel: string;
  /** 最终字数 */
  chars: number;
  errorMessage?: string;
}

/** 执行器依赖：取材与流式同 ArticleDraftDeps，另加产出物 CRUD、事件发射与时钟（单测全可注入）。 */
export interface WriteArticleDeps extends ArticleDraftDeps {
  beginWrite: (input: {
    topicId: string; islandId?: string; title: string; instruction?: string;
  }) => Promise<CanvasArticle>;
  updateContent: (id: string, content: string) => Promise<void>;
  finishWrite: (id: string, input: {
    content: string; status: 'done' | 'aborted' | 'error';
  }) => Promise<void>;
  emit: (event: ArticleWriteEvent) => void;
  /** 落库节流用的时钟 */
  now: () => number;
}

const defaultWriteDeps: WriteArticleDeps = {
  ...defaultDeps,
  beginWrite: beginArticleWrite,
  updateContent: updateArticleContent,
  finishWrite: finishArticleWrite,
  emit: emitArticleWrite,
  now: () => Date.now(),
};

/**
 * 正在写作的产出物 → 它的 AbortController。面板/节点上的「停止」按钮只拿得到 articleId
 * （写作是 agent 在后台发起的，UI 侧没有那个 controller），所以注册表在这里。
 * 收尾一律在 finally 里清，异常路径也不会留下已经死掉的 controller。
 */
const writingControllers = new Map<string, AbortController>();

/** 停止某篇正在生成的文章；返回是否真的停了一篇（不在写作中即 false）。 */
export function abortArticleWrite(articleId: string): boolean {
  const controller = writingControllers.get(articleId);
  if (!controller) return false;
  controller.abort();
  return true;
}

function errorMessageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 写作执行器：确定性取材 → 落占位行 → 一次流式生成 → 边写边落库 → 终态收尾，返回一句回执。
 *
 * 三条纪律：
 *  1. **不向上抛**：空范围、模型报错、库写不进去都翻成回执状态，由工具层讲给模型听；
 *  2. 中断不是失败：半篇照常留在画布上，status='aborted'；
 *  3. 长文与材料都不进主对话——回执里只有范围、字数与结局。
 */
export async function executeWriteArticle(
  input: { topicId: string; islandId?: string; instruction?: string },
  deps: Partial<WriteArticleDeps> = {},
): Promise<WriteArticleReceipt> {
  const d: WriteArticleDeps = { ...defaultWriteDeps, ...deps };
  const scope: ArticleDraftScope = {
    topicId: input.topicId,
    ...(input.islandId ? { islandId: input.islandId } : {}),
  };
  const instruction = input.instruction?.trim() ?? '';

  let context: ArticleDraftContext;
  try {
    context = await loadArticleDraftContext(scope, d);
  } catch (e) {
    return {
      status: 'error',
      scopeLabel: input.islandId ? '所选章节' : WHOLE_OUTLINE_LABEL,
      chars: 0,
      errorMessage: errorMessageOf(e),
    };
  }
  // 空范围不落任何行：画布上多一个永远空着的节点，比一句「这个范围里还没有观点」糟得多
  if (context.nodeCount === 0) {
    return {
      status: 'empty_scope',
      scopeLabel: input.islandId ? '所选章节' : WHOLE_OUTLINE_LABEL,
      chars: 0,
    };
  }
  const scopeLabel = input.islandId
    ? context.chapters[0]?.title ?? '所选章节'
    : WHOLE_OUTLINE_LABEL;

  let article: CanvasArticle;
  try {
    article = await d.beginWrite({
      topicId: input.topicId,
      ...(input.islandId ? { islandId: input.islandId } : {}),
      title: scopeLabel,
      ...(instruction ? { instruction } : {}),
    });
  } catch (e) {
    return { status: 'error', scopeLabel, chars: 0, errorMessage: errorMessageOf(e) };
  }
  d.emit({ type: 'begin', article });

  const messages: LlmMessage[] = [
    { role: 'system', content: ARTICLE_WRITING_SKILL },
    { role: 'user', content: buildArticleDraftUserPrompt(context, { instruction }) },
  ];

  const controller = new AbortController();
  writingControllers.set(article.id, controller);
  let full = '';
  let lastSavedAt = d.now();
  // 节流落库串成一条链：并发的 UPDATE 会让后发的先落，正文倒退回更早的快照
  let saving: Promise<void> = Promise.resolve();
  const save = (content: string): void => {
    saving = saving.then(() => d.updateContent(article.id, content))
      .catch(e => { console.warn('[article] 写作途中落库失败:', e); });
  };

  let status: 'done' | 'aborted' | 'error' = 'done';
  let errorMessage: string | undefined;
  try {
    const result = await d.stream(
      messages,
      {
        onDelta: (_token, acc) => {
          full = acc;
          d.emit({ type: 'delta', articleId: article.id, topicId: article.topicId, content: acc });
          const at = d.now();
          if (at - lastSavedAt >= ARTICLE_SAVE_INTERVAL_MS) {
            lastSavedAt = at;
            save(acc);
          }
        },
      },
      { maxTokens: ARTICLE_DRAFT_MAX_TOKENS, signal: controller.signal },
    );
    full = result.content || full;
  } catch (e) {
    if (isAbortError(e) || controller.signal.aborted) {
      status = 'aborted';
    } else {
      status = 'error';
      errorMessage = errorMessageOf(e);
    }
  } finally {
    writingControllers.delete(article.id);
  }

  // 等节流那条链跑完再写终态：否则一次在途的 UPDATE 可能落在终态之后，把最终全文改回半篇
  await saving;
  try {
    await d.finishWrite(article.id, { content: full, status });
  } catch (e) {
    console.warn('[article] 写作收尾落库失败:', e);
  }
  d.emit({ type: 'finish', articleId: article.id, topicId: article.topicId, status, content: full });

  return {
    status,
    scopeLabel,
    chars: full.length,
    ...(errorMessage ? { errorMessage } : {}),
  };
}
