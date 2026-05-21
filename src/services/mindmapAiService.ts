import type { Book } from '@/types/book';
import type {
  MindmapNode, NodeType, AiFirstGenResult, AiIncrementalResult, AiArgument,
} from '@/types/mindmap';
import {
  createMindmapTrace,
  mindmapDebug,
  mindmapError,
  summarizeText,
} from '@/utils/mindmapDebug';
import { appFetch } from './httpClient';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

// ── Token helpers ──────────────────────────────────────────────────────────

export function truncateText(text: string, max = 7000): string {
  if (text.length <= max) return text;
  const headLen = Math.round(max * (6 / 7));
  const tailLen = max - headLen;
  return text.slice(0, headLen) + '\n[中间内容已省略]\n' + text.slice(-tailLen);
}

// Strategy: root node + one argument per chapter (min sort_order) as skeleton,
// then fill remaining quota with current-chapter nodes.
export function trimNodeList(
  nodes: MindmapNode[],
  currentChapterHref: string,
  max = 50,
): MindmapNode[] {
  if (nodes.length <= max) return nodes;

  const skeleton: MindmapNode[] = [];
  const skeletonIds = new Set<string>();

  const root = nodes.find(n => n.nodeType === 'core_claim');
  if (root) { skeleton.push(root); skeletonIds.add(root.id); }

  const repByChapter = new Map<string, MindmapNode>();
  for (const n of nodes) {
    if (n.nodeType !== 'argument' || !n.chapterRef) continue;
    const cur = repByChapter.get(n.chapterRef);
    if (!cur || n.sortOrder < cur.sortOrder) repByChapter.set(n.chapterRef, n);
  }
  for (const rep of repByChapter.values()) {
    if (skeleton.length >= max) break;
    if (!skeletonIds.has(rep.id)) { skeleton.push(rep); skeletonIds.add(rep.id); }
  }

  const fill = nodes
    .filter(n => n.chapterRef === currentChapterHref && !skeletonIds.has(n.id))
    .slice(0, Math.max(0, max - skeleton.length));

  return [...skeleton, ...fill];
}

// ── Prompt builders ────────────────────────────────────────────────────────

export function buildFirstGenPrompt(
  book: Book,
  chapterTitle: string,
  text: string,
  traceId?: string,
): { system: string; user: string } {
  const prompt = {
    system:
      '你是一位专业的读书分析师，擅长提炼书籍的核心论点和知识结构。' +
      '请严格返回 JSON，不要包含任何 markdown 代码块或其他格式。',
    user:
      `书名：《${book.title}》\n作者：${book.author}\n章节：${chapterTitle}\n\n` +
      `正文内容：\n${truncateText(text)}\n\n` +
      '请分析这段内容并返回以下 JSON 结构：\n' +
      '{\n' +
      '  "book_type": "knowledge" | "narrative",\n' +
      '  "core_claim_suggestion": "书籍的核心主张（一句话）",\n' +
      '  "arguments": [\n' +
      '    {\n' +
      '      "label": "论点标题（15字内）",\n' +
      '      "detail": "论点说明（50字内）",\n' +
      '      "evidence": [\n' +
      '        {\n' +
      '          "label": "证据标题（15字内）",\n' +
      '          "detail": "证据说明（50字内）",\n' +
      '          "source_quote": "原文引用（30字内，无则为 null）"\n' +
      '        }\n' +
      '      ],\n' +
      '      "action": "行动建议（可选，20字内，无则省略此字段）"\n' +
      '    }\n' +
      '  ]\n' +
      '}\n\n' +
      'arguments 数组 3-5 个元素，每个 argument 的 evidence 1-3 个元素。',
  };
  mindmapDebug(traceId, 'buildFirstGenPrompt', {
    bookId: book.id,
    title: book.title,
    chapterTitle,
    sourceText: summarizeText(text),
    promptLength: prompt.user.length,
    promptPreview: summarizeText(prompt.user),
  });
  return prompt;
}

export function buildIncrementalPrompt(
  book: Book,
  chapterTitle: string,
  chapterHref: string,
  existingNodes: MindmapNode[],
  text: string,
  pageCount: number,
  traceId?: string,
): { system: string; user: string } {
  const trimmed = trimNodeList(existingNodes, chapterHref);
  const nodesJson = JSON.stringify(
    trimmed.map(n => ({ id: n.id, type: n.nodeType, label: n.label, chapter: n.chapterRef })),
    null,
    2,
  );
  const prompt = {
    system:
      '你是一位专业的读书分析师，负责维护一本书的知识脑图。' +
      '请严格返回 JSON，不要包含任何 markdown 代码块或其他格式。',
    user:
      `书名：《${book.title}》\n作者：${book.author}\n章节：${chapterTitle}\n已读页数：约 ${pageCount} 页\n\n` +
      `当前脑图节点（精简）：\n${nodesJson}\n\n` +
      `新阅读内容：\n${truncateText(text)}\n\n` +
      '请根据新内容更新脑图，返回以下 JSON 结构：\n' +
      '{\n' +
      '  "update_root": "更新后的核心主张（若需调整），不需要则为 null",\n' +
      '  "append_evidence": [\n' +
      '    {\n' +
      '      "parent_node_id": "已有 argument 节点的 id",\n' +
      '      "label": "新证据标题（15字内）",\n' +
      '      "detail": "新证据说明（50字内）",\n' +
      '      "source_quote": "原文引用（30字内，无则为 null）"\n' +
      '    }\n' +
      '  ],\n' +
      '  "new_arguments": [\n' +
      '    {\n' +
      '      "label": "新论点标题（15字内）",\n' +
      '      "detail": "新论点说明（50字内）",\n' +
      '      "evidence": [],\n' +
      '      "action": "行动建议（可选，20字内，无则省略此字段）"\n' +
      '    }\n' +
      '  ]\n' +
      '}\n\n' +
      '只添加新内容中出现的新论点/证据，不要重复已有节点。两个数组都可以为空。',
  };
  mindmapDebug(traceId, 'buildIncrementalPrompt', {
    bookId: book.id,
    chapterTitle,
    chapterHref,
    pageCount,
    existingNodes: existingNodes.length,
    trimmedNodes: trimmed.length,
    sourceText: summarizeText(text),
    promptLength: prompt.user.length,
    promptPreview: summarizeText(prompt.user),
  });
  return prompt;
}

export function buildReorganizePrompt(
  book: Book,
  allText: string,
  existingNodes: MindmapNode[],
  traceId?: string,
): { system: string; user: string } {
  const userNodes = existingNodes.filter(n => n.nodeSource === 'user');
  const userNodesJson =
    userNodes.length > 0
      ? JSON.stringify(userNodes.map(n => ({ id: n.id, label: n.label, type: n.nodeType })), null, 2)
      : '（无用户自定义节点）';
  const prompt = {
    system:
      '你是一位专业的读书分析师，负责从全书视角重新整理知识脑图。' +
      '请严格返回 JSON，不要包含任何 markdown 代码块或其他格式。',
    user:
      `书名：《${book.title}》\n作者：${book.author}\n\n` +
      `用户自定义节点（必须保留，不要修改）：\n${userNodesJson}\n\n` +
      `全书内容摘要：\n${truncateText(allText, 8000)}\n\n` +
      '请重新整理脑图，返回与首次生成相同的 JSON 结构：\n' +
      '{\n' +
      '  "book_type": "knowledge" | "narrative",\n' +
      '  "core_claim_suggestion": "书籍核心主张",\n' +
      '  "arguments": [ ... ]\n' +
      '}\n\n' +
      'arguments 5-8 个，全面覆盖全书主要论点。',
  };
  mindmapDebug(traceId, 'buildReorganizePrompt', {
    bookId: book.id,
    existingNodes: existingNodes.length,
    userNodes: userNodes.length,
    allText: summarizeText(allText),
    promptLength: prompt.user.length,
    promptPreview: summarizeText(prompt.user),
  });
  return prompt;
}

// ── Response parsers ────────────────────────────────────────────────────────

function extractJson(raw: string): string {
  const matches = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  if (matches.length > 0) {
    return matches[matches.length - 1][1].trim();
  }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return raw.slice(start, end + 1).trim();
  }
  return raw.trim();
}

export function parseFirstGenResponse(raw: string): AiFirstGenResult {
  const traceId = createMindmapTrace('parse-first');
  mindmapDebug(traceId, 'parseFirstGenResponse:raw', summarizeText(raw, 1200));
  const parsed = JSON.parse(extractJson(raw));
  if (!parsed.book_type || !parsed.core_claim_suggestion || !Array.isArray(parsed.arguments)) {
    throw new Error('Invalid first-gen response: missing required fields');
  }
  mindmapDebug(traceId, 'parseFirstGenResponse:parsed', {
    bookType: parsed.book_type,
    coreClaim: parsed.core_claim_suggestion,
    argumentCount: parsed.arguments.length,
    evidenceCounts: parsed.arguments.map((a: AiArgument) => a.evidence?.length ?? 0),
  });
  return parsed as AiFirstGenResult;
}

export function parseIncrementalResponse(raw: string): AiIncrementalResult {
  const traceId = createMindmapTrace('parse-incremental');
  mindmapDebug(traceId, 'parseIncrementalResponse:raw', summarizeText(raw, 1200));
  const parsed = JSON.parse(extractJson(raw));
  if (!Array.isArray(parsed.append_evidence) || !Array.isArray(parsed.new_arguments)) {
    throw new Error('Invalid incremental response: missing required arrays');
  }
  const result = {
    update_root: parsed.update_root ?? null,
    append_evidence: parsed.append_evidence,
    new_arguments: parsed.new_arguments.map((a: Record<string, unknown>) => ({
      ...a,
      action: a.action != null ? String(a.action) : undefined,
    })),
  };
  mindmapDebug(traceId, 'parseIncrementalResponse:parsed', {
    hasRootUpdate: result.update_root != null,
    appendEvidenceCount: result.append_evidence.length,
    newArgumentCount: result.new_arguments.length,
  });
  return result;
}

// ── AI result mappers ──────────────────────────────────────────────────────

export interface FirstGenMapResult {
  rootNode: MindmapNode;
  allNodes: MindmapNode[];
}

function makeAiNode(
  id: string,
  bookId: string,
  parentId: string | null,
  label: string,
  detail: string | null,
  sourceQuote: string | null,
  cfiHint: string | null,
  nodeType: NodeType,
  chapterRef: string,
  sortOrder: number,
  now: number,
): MindmapNode {
  return {
    id, bookId, parentId, label, detail, sourceQuote, cfiHint,
    nodeType, nodeSource: 'ai', chapterRef,
    isLocked: false, isDeleted: false,
    sortOrder, positionX: null, positionY: null,
    createdAt: now, updatedAt: now,
  };
}

function appendArgChildren(
  arg: AiArgument,
  argId: string,
  bookId: string,
  chapterRef: string,
  cfiHint: string | null,
  now: number,
  out: MindmapNode[],
): void {
  arg.evidence.forEach((ev, i) => {
    out.push(makeAiNode(
      crypto.randomUUID(), bookId, argId,
      ev.label, ev.detail || null, ev.source_quote, cfiHint,
      'evidence', chapterRef, i, now,
    ));
  });
  if (arg.action) {
    out.push(makeAiNode(
      crypto.randomUUID(), bookId, argId,
      arg.action, null, null, cfiHint,
      'action', chapterRef, arg.evidence.length, now,
    ));
  }
}

export function mapFirstGenToNodes(
  result: AiFirstGenResult,
  bookId: string,
  chapterHref: string,
  cfiHint: string | null = null,
  traceId?: string,
): FirstGenMapResult {
  const now = Date.now();
  const rootId = crypto.randomUUID();

  const rootNode = makeAiNode(
    rootId, bookId, null,
    result.core_claim_suggestion, null, null, cfiHint,
    'core_claim', chapterHref, 0, now,
  );

  const allNodes: MindmapNode[] = [rootNode];
  result.arguments.forEach((arg, i) => {
    const argId = crypto.randomUUID();
    allNodes.push(makeAiNode(
      argId, bookId, rootId,
      arg.label, arg.detail || null, null, cfiHint,
      'argument', chapterHref, i, now,
    ));
    appendArgChildren(arg, argId, bookId, chapterHref, cfiHint, now, allNodes);
  });

  mindmapDebug(traceId, 'mapFirstGenToNodes', {
    bookId,
    chapterHref,
    root: { id: rootNode.id, label: rootNode.label },
    nodeCount: allNodes.length,
    nodes: allNodes.map(n => ({
      id: n.id,
      parentId: n.parentId,
      label: n.label,
      type: n.nodeType,
      sortOrder: n.sortOrder,
    })),
  });

  return { rootNode, allNodes };
}

export function mapIncrementalToNodes(
  result: AiIncrementalResult,
  bookId: string,
  chapterHref: string,
  existingNodes: MindmapNode[],
  cfiHint: string | null = null,
  traceId?: string,
): MindmapNode[] {
  const now = Date.now();
  const newNodes: MindmapNode[] = [];

  const maxSortByParent = new Map<string, number>();
  for (const n of existingNodes) {
    if (n.parentId !== null) {
      const cur = maxSortByParent.get(n.parentId) ?? -1;
      if (n.sortOrder > cur) maxSortByParent.set(n.parentId, n.sortOrder);
    }
  }

  for (const ev of result.append_evidence) {
    if (!existingNodes.some(n => n.id === ev.parent_node_id)) continue;
    const sort = (maxSortByParent.get(ev.parent_node_id) ?? -1) + 1;
    maxSortByParent.set(ev.parent_node_id, sort);
    newNodes.push(makeAiNode(
      crypto.randomUUID(), bookId, ev.parent_node_id,
      ev.label, ev.detail || null, ev.source_quote, cfiHint,
      'evidence', chapterHref, sort, now,
    ));
  }

  const root = existingNodes.find(n => n.nodeType === 'core_claim');
  if (root) {
    let baseSort = (maxSortByParent.get(root.id) ?? -1) + 1;
    result.new_arguments.forEach((arg) => {
      const argId = crypto.randomUUID();
      newNodes.push(makeAiNode(
        argId, bookId, root.id,
        arg.label, arg.detail || null, null, cfiHint,
        'argument', chapterHref, baseSort, now,
      ));
      maxSortByParent.set(root.id, baseSort);
      baseSort++;
      appendArgChildren(arg, argId, bookId, chapterHref, cfiHint, now, newNodes);
    });
  }

  mindmapDebug(traceId, 'mapIncrementalToNodes', {
    bookId,
    chapterHref,
    existingNodes: existingNodes.length,
    newNodes: newNodes.length,
    skippedAppendEvidence: result.append_evidence.length -
      newNodes.filter(n => n.nodeType === 'evidence').length,
    nodes: newNodes.map(n => ({
      id: n.id,
      parentId: n.parentId,
      label: n.label,
      type: n.nodeType,
      sortOrder: n.sortOrder,
    })),
  });

  return newNodes;
}

// ── AI call ────────────────────────────────────────────────────────────────

export async function callDeepSeek(
  prompt: { system: string; user: string },
  apiKey: string,
  maxTokens = 2000,
  traceId = createMindmapTrace('deepseek'),
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  const t0 = Date.now();
  mindmapDebug(traceId, 'callDeepSeek:start', {
    model: 'deepseek-chat',
    maxTokens,
    systemLength: prompt.system.length,
    userLength: prompt.user.length,
  });
  try {
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user',   content: prompt.user },
        ],
        max_tokens: maxTokens,
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`DeepSeek ${res.status}: ${text.slice(0, 120)}`);
    }

    const data = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('Empty response from DeepSeek');
    mindmapDebug(traceId, 'callDeepSeek:success', {
      durationMs: Date.now() - t0,
      responseText: summarizeText(content, 1200),
    });
    return content;
  } catch (e) {
    if (controller.signal.aborted) {
      mindmapError(traceId, 'callDeepSeek:timeout', e, { durationMs: Date.now() - t0 });
      throw new Error('DeepSeek 请求超时 (60s)');
    }
    mindmapError(traceId, 'callDeepSeek:error', e, { durationMs: Date.now() - t0 });
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
