import type { Book } from '@/types/book';
import type {
  MindmapNode, AiFirstGenResult, AiIncrementalResult,
} from '@/types/mindmap';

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
): { system: string; user: string } {
  return {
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
}

export function buildIncrementalPrompt(
  book: Book,
  chapterTitle: string,
  chapterHref: string,
  existingNodes: MindmapNode[],
  text: string,
  pageCount: number,
): { system: string; user: string } {
  const trimmed = trimNodeList(existingNodes, chapterHref);
  const nodesJson = JSON.stringify(
    trimmed.map(n => ({ id: n.id, type: n.nodeType, label: n.label, chapter: n.chapterRef })),
    null,
    2,
  );
  return {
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
}

export function buildReorganizePrompt(
  book: Book,
  allText: string,
  existingNodes: MindmapNode[],
): { system: string; user: string } {
  const userNodes = existingNodes.filter(n => n.nodeSource === 'user');
  const userNodesJson =
    userNodes.length > 0
      ? JSON.stringify(userNodes.map(n => ({ id: n.id, label: n.label, type: n.nodeType })), null, 2)
      : '（无用户自定义节点）';
  return {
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
}

// ── Response parsers ────────────────────────────────────────────────────────

function extractJson(raw: string): string {
  const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  return match ? match[1].trim() : raw.trim();
}

export function parseFirstGenResponse(raw: string): AiFirstGenResult {
  const parsed = JSON.parse(extractJson(raw));
  if (!parsed.book_type || !parsed.core_claim_suggestion || !Array.isArray(parsed.arguments)) {
    throw new Error('Invalid first-gen response: missing required fields');
  }
  return parsed as AiFirstGenResult;
}

export function parseIncrementalResponse(raw: string): AiIncrementalResult {
  const parsed = JSON.parse(extractJson(raw));
  if (!Array.isArray(parsed.append_evidence) || !Array.isArray(parsed.new_arguments)) {
    throw new Error('Invalid incremental response: missing required arrays');
  }
  return {
    update_root: parsed.update_root ?? null,
    append_evidence: parsed.append_evidence,
    new_arguments: parsed.new_arguments.map((a: Record<string, unknown>) => ({
      ...a,
      action: a.action != null ? String(a.action) : undefined,
    })),
  };
}

// ── AI call ────────────────────────────────────────────────────────────────

export async function callDeepSeek(
  prompt: { system: string; user: string },
  apiKey: string,
  maxTokens = 2000,
): Promise<string> {
  const res = await fetch(DEEPSEEK_API_URL, {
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
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${text.slice(0, 120)}`);
  }

  const data = await res.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response from DeepSeek');
  return content;
}
