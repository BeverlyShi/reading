/**
 * mindmapAiServiceV2.ts
 * 新脑图系统的 AI Prompt 构建 + 响应解析
 *
 * 设计要点：
 * - AI 输出 sentence_indices（本章句子列表的下标），服务端查表填充句子 ID
 * - 不由 AI 输出 node_id，由代码统一生成（nanoid / uuid）
 * - 可在 Web Worker 内使用（无 DOM 依赖，无 appFetch）
 */

import { appFetch } from './httpClient';
import type {
  NewMindmapNode,
  NodeSentenceRow,
  AccumulatedStructure,
  AccumulativeBatchContext,
} from '../types/mindmap';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const MAX_TOKENS = 2000;
const TIMEOUT_MS = 60_000;

// ── 工具函数 ─────────────────────────────────────────────────────────────────

/** 从 AI 响应中提取 JSON（处理 ```json 包裹、裸 JSON、部分 JSON）*/
export function extractJson(raw: string): string {
  // 尝试提取 ```json ... ``` 块
  const fenced = raw.match(/```json\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();

  // 尝试提取 ``` ... ``` 块
  const fenced2 = raw.match(/```\s*([\s\S]*?)```/);
  if (fenced2) return fenced2[1].trim();

  // 找最外层的 { } 对
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) return raw.slice(start, end + 1);

  return raw.trim();
}

/** 截断文本，避免超出 token 限制 */
export function truncateForPrompt(text: string, max = 6000): string {
  if (text.length <= max) return text;
  const headLen = Math.round(max * 0.7);
  const tailLen = max - headLen;
  return text.slice(0, headLen) + '\n[…中间内容已省略…]\n' + text.slice(-tailLen);
}

/** 生成唯一节点 ID */
function generateNodeId(chapterHref: string, index: number): string {
  const slug = chapterHref.replace(/[^a-zA-Z0-9]/g, '_').slice(-20);
  return `nd_${slug}_${index}_${Date.now().toString(36)}`;
}

// ── AI 响应的内部类型 ─────────────────────────────────────────────────────────

interface AiEvidence {
  label: string;
  /** v3 新格式：sentence ID 列表，如 ["pc_xxx_001_s1"]  */
  source_sentence_ids?: string[];
  /** v2 旧格式向后兼容：整数下标 */
  sentence_indices?: number[];
}

interface AiSubArgument {
  label: string;
  detail?: string;
  evidence: AiEvidence[];
  /** v3 新格式 */
  source_sentence_ids?: string[];
  /** v2 旧格式向后兼容 */
  sentence_indices?: number[];
}

interface AiChapterResponse {
  core_argument: string;
  sub_arguments: AiSubArgument[];
}

// ── Prompt 构建 ───────────────────────────────────────────────────────────────

/**
 * 构建章节论点抽取 Prompt（v3：chunk 格式）
 *
 * @param bookTitle    书名
 * @param bookAuthor   作者
 * @param chapterTitle 章节标题
 * @param summaryChain 前序章节摘要链（最多 5 章，纯文本）
 * @param chunks       段落组块列表（每块包含句子列表）
 */
export function buildChapterPromptV2(
  bookTitle: string,
  bookAuthor: string,
  chapterTitle: string,
  summaryChain: string,
  chunks: Array<{
    chunkId: string;
    sentences: Array<{ seqInChunk: number; text: string }>;
  }>,
): { system: string; user: string } {
  // 构建带 chunk_id 前缀的句子列表（需求 7.3 节格式）
  const chunkText = chunks
    .map((chunk) => {
      const sentLines = chunk.sentences
        .map((s) => `[s${s.seqInChunk}] ${s.text}`)
        .join('\n');
      return `[chunk_id: ${chunk.chunkId}]\n${sentLines}`;
    })
    .join('\n\n');

  const system = `你是一个专业的论述类书籍分析助手，专注于提取论证结构。
请严格按照要求的 JSON 格式输出，不要输出任何额外内容。`;

  const user = `## 任务

分析以下章节，提取三层论证结构并输出 JSON：
- core_argument：本章最核心的论断（20字以内），全章围绕它展开
- sub_arguments：支撑核心论点的分论点（2-5个，每个15字以内）
- evidence：每个子论点下的具体论据（1-3条，30字以内）

source_sentence_ids：从下方句子列表中选择最能支撑该论点/论据的句子ID（格式：chunk_id_sN，每项1-3个）。若无合适句子，返回空数组 []。

## 层级规则

- 最多三层：core_argument → sub_arguments → evidence
- 不要强行填充，内容不支持三层则用两层
- sub_arguments 下若没有 evidence，evidence 字段返回空数组

## 输出格式（仅输出 JSON，不加 markdown 标记）

{
  "core_argument": "核心论断（20字内）",
  "sub_arguments": [
    {
      "label": "子论点（15字内）",
      "detail": "补充说明（可选，50字内）",
      "source_sentence_ids": ["pc_abc123_001_s1", "pc_abc123_002_s3"],
      "evidence": [
        {
          "label": "论据（30字内）",
          "source_sentence_ids": ["pc_abc123_001_s2"]
        }
      ]
    }
  ]
}

## 背景上下文（前序章节摘要）

${summaryChain || '（这是第一章，无前序摘要）'}

## 书籍信息

书名：${bookTitle}
作者：${bookAuthor}
本章标题：${chapterTitle}

## 本章内容（按段落组块排列）

${chunkText || '（本章无可用内容）'}`;

  return { system, user };
}

// ── 响应解析 ─────────────────────────────────────────────────────────────────

export interface ParseChapterResult {
  nodes: NewMindmapNode[];
  nodeSentences: NodeSentenceRow[];
  /** 本章摘要（前 50 句拼接，用于下一章的 summaryChain）*/
  summary: string;
}

/**
 * 解析 AI 响应，生成节点树和节点-句子关联
 *
 * 支持两种 AI 输出格式（向后兼容）：
 * - v3（新）：source_sentence_ids 字符串数组，如 ["pc_xxx_001_s1"]
 * - v2（旧）：sentence_indices 整数数组，如 [0, 3]
 *
 * @param raw          AI 原始响应文本
 * @param sentences    本章句子列表（带 chunkId / seqInChunk）
 * @param bookId       书籍 ID
 * @param chapterHref  章节 href
 * @param rootNodeId   根节点 ID（书名节点，整本书共享）
 */
export function parseChapterResponseV2(
  raw: string,
  sentences: Array<{
    id: string;
    text: string;
    cfiRange: string;
    ordinal: number;
    chunkId?: string | null;
    seqInChunk?: number | null;
  }>,
  bookId: string,
  chapterHref: string,
  rootNodeId: string,
): ParseChapterResult {
  const now = Date.now();
  const nodes: NewMindmapNode[] = [];
  const nodeSentences: NodeSentenceRow[] = [];

  // 生成本章摘要（前 50 句文本拼接，用于下一章的 summaryChain）
  const summary = sentences
    .slice(0, 50)
    .map((s) => s.text)
    .join('');

  let parsed: AiChapterResponse;
  try {
    parsed = JSON.parse(extractJson(raw)) as AiChapterResponse;
  } catch {
    console.warn('[mindmapAiServiceV2] JSON 解析失败，跳过本章:', raw.slice(0, 200));
    return { nodes, nodeSentences, summary };
  }

  if (!parsed.core_argument) return { nodes, nodeSentences, summary };

  let nodeIndex = 0;

  // ── 句子 ID 查表（v3 新格式）─────────────────────────────────────────────
  // key: "${chunkId}_s${seqInChunk}"  →  value: sentence.id
  const sentenceRefMap = new Map<string, string>();
  for (const s of sentences) {
    if (s.chunkId && s.seqInChunk != null) {
      sentenceRefMap.set(`${s.chunkId}_s${s.seqInChunk}`, s.id);
    }
  }

  /**
   * 将 AI 返回的 source_sentence_ids（v3）或 sentence_indices（v2）转为 NodeSentenceRow
   * 自动检测格式，优先使用 v3
   */
  function addSentenceLinks(
    nodeId: string,
    sourceIds?: string[],
    indices?: number[],
  ): void {
    let seq = 0;

    // v3：通过 source_sentence_ids 查表
    if (sourceIds && sourceIds.length > 0) {
      for (const refKey of sourceIds) {
        const sentId = sentenceRefMap.get(refKey);
        if (sentId) {
          nodeSentences.push({ nodeId, sentenceId: sentId, seq });
          seq++;
        }
      }
      return;
    }

    // v2 降级：通过 sentence_indices 按数组下标找句子
    if (indices && indices.length > 0) {
      for (const idx of indices) {
        const s = sentences[idx];
        if (!s) continue;
        nodeSentences.push({ nodeId, sentenceId: s.id, seq });
        seq++;
      }
    }
  }

  // ── 核心论点节点 ──────────────────────────────────────────────────────────
  const coreId = generateNodeId(chapterHref, nodeIndex++);
  nodes.push({
    id: coreId,
    bookId,
    parentId: rootNodeId,
    label: (parsed.core_argument ?? '').slice(0, 50),
    detail: null,
    nodeType: 'core_argument',
    nodeSource: 'ai',
    chapterRef: chapterHref,
    sortOrder: nodes.length,
    isLocked: false,
    isDeleted: false,
    createdAt: now,
    updatedAt: now,
  });

  // ── 子论点 ────────────────────────────────────────────────────────────────
  const subArguments = Array.isArray(parsed.sub_arguments) ? parsed.sub_arguments : [];
  for (const sub of subArguments) {
    if (!sub.label) continue;

    const subId = generateNodeId(chapterHref, nodeIndex++);
    nodes.push({
      id: subId,
      bookId,
      parentId: coreId,
      label: sub.label.slice(0, 50),
      detail: sub.detail?.slice(0, 200) ?? null,
      nodeType: 'sub_argument',
      nodeSource: 'ai',
      chapterRef: chapterHref,
      sortOrder: nodes.length,
      isLocked: false,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    });
    addSentenceLinks(subId, sub.source_sentence_ids, sub.sentence_indices);

    // ── 论据 ──────────────────────────────────────────────────────────────
    const evidences = Array.isArray(sub.evidence) ? sub.evidence : [];
    for (const ev of evidences) {
      if (!ev.label) continue;

      const evId = generateNodeId(chapterHref, nodeIndex++);
      nodes.push({
        id: evId,
        bookId,
        parentId: subId,
        label: ev.label.slice(0, 80),
        detail: null,
        nodeType: 'evidence',
        nodeSource: 'ai',
        chapterRef: chapterHref,
        sortOrder: nodes.length,
        isLocked: false,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      });
      addSentenceLinks(evId, ev.source_sentence_ids, ev.sentence_indices);
    }
  }

  return { nodes, nodeSentences, summary };
}

// ── 分批累积分析 ──────────────────────────────────────────────────────────────

/**
 * 将段落组块按字数分组，每组不超过 maxCharsPerGroup 字。
 * 用于将长章节拆成多批，每批独立调用一次 AI。
 *
 * 规则：
 * - 单个 chunk 超过上限时独占一组（内部不再拆分）
 * - 当前组加入下一 chunk 会超出上限时，先保存当前组，再开新组
 */
export function splitChunksIntoGroups<T extends { text: string }>(
  chunks: T[],
  maxCharsPerGroup = 6000,
): T[][] {
  const groups: T[][] = [];
  let currentGroup: T[] = [];
  let currentChars = 0;

  for (const chunk of chunks) {
    const chunkChars = chunk.text.length;

    // 单 chunk 超出上限 → 先保存当前组，再独占一组
    if (chunkChars >= maxCharsPerGroup) {
      if (currentGroup.length > 0) {
        groups.push(currentGroup);
        currentGroup = [];
        currentChars = 0;
      }
      groups.push([chunk]);
      continue;
    }

    // 加入当前组会超限 → 先保存当前组
    if (currentChars + chunkChars > maxCharsPerGroup && currentGroup.length > 0) {
      groups.push(currentGroup);
      currentGroup = [];
      currentChars = 0;
    }

    currentGroup.push(chunk);
    currentChars += chunkChars;
  }

  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  return groups;
}

/**
 * 构建第一批的 Prompt（与 buildChapterPromptV2 基本相同，增加批次感知说明）
 */
export function buildAccumulativeFirstPrompt(
  bookTitle: string,
  bookAuthor: string,
  chapterTitle: string,
  summaryChain: string,
  chunks: Array<{
    chunkId: string;
    sentences: Array<{ seqInChunk: number; text: string }>;
  }>,
  totalBatches: number,
): { system: string; user: string } {
  const base = buildChapterPromptV2(bookTitle, bookAuthor, chapterTitle, summaryChain, chunks);

  // 单批次无需额外说明，直接复用现有 Prompt
  if (totalBatches <= 1) return base;

  return {
    system: base.system,
    user:
      base.user +
      `\n\n## 分析说明\n\n这是本章第 1 批内容（共 ${totalBatches} 批），请仅基于本批内容提取初始论证结构。` +
      `后续批次将在此结构上累积扩展。若内容不足以支撑某个层级，可以简化输出，不要强行填充。`,
  };
}

/**
 * 构建后续批次的 Prompt（携带已有论证结构，要求 AI 在已有结构上累积扩展）
 *
 * @param currentStructure  上一批返回的累积结构（已规范化）
 * @param batchCtx          批次上下文（index、total）
 */
export function buildAccumulativeIncrementalPrompt(
  bookTitle: string,
  bookAuthor: string,
  chapterTitle: string,
  chunks: Array<{
    chunkId: string;
    sentences: Array<{ seqInChunk: number; text: string }>;
  }>,
  currentStructure: AccumulatedStructure,
  batchCtx: AccumulativeBatchContext,
): { system: string; user: string } {
  const { batchIndex, totalBatches } = batchCtx;

  // 格式化已有结构（完整 JSON，AI 需要保留其中的 source_sentence_ids）
  const structureJson = JSON.stringify(currentStructure, null, 2);

  // 格式化本批次段落内容
  const chunkText = chunks
    .map((chunk) => {
      const sentLines = chunk.sentences
        .map((s) => `[s${s.seqInChunk}] ${s.text}`)
        .join('\n');
      return `[chunk_id: ${chunk.chunkId}]\n${sentLines}`;
    })
    .join('\n\n');

  const system = `你是一个专业的论述类书籍分析助手，专注于提取论证结构。
请严格按照要求的 JSON 格式输出，不要输出任何额外内容。`;

  const user = `## 任务

你正在对《${bookTitle}》（${bookAuthor}）的章节《${chapterTitle}》进行分批论证分析（第 ${batchIndex + 1}/${totalBatches} 批）。

## 当前已提取的论证结构（基于前 ${batchIndex} 批内容）

${structureJson}

## 本批新增内容（第 ${batchIndex + 1} 批，按段落组块排列）

${chunkText || '（无内容）'}

## 更新规则

1. 若新内容为已有子论点提供了更多支撑，在该子论点下追加 evidence 或补充 source_sentence_ids
2. 若新内容引入了已有结构未涵盖的重要新论点，可新增 sub_arguments（总数上限 5 个）
3. 若核心论断需要微调，可更新 core_argument（通常无需修改）
4. source_sentence_ids 只能引用**本批次**句子列表中的 ID（格式：chunk_id_sN）
5. 已有结构中的 source_sentence_ids 保持不变，不要修改

## 输出格式（返回完整更新后的论证结构，不是 diff）

{
  "core_argument": "核心论断（20字以内）",
  "sub_arguments": [
    {
      "label": "子论点（15字以内）",
      "detail": "补充说明（可选，50字以内）",
      "source_sentence_ids": ["保留已有或新增本批 ID"],
      "evidence": [
        {
          "label": "论据（30字以内）",
          "source_sentence_ids": ["ID"]
        }
      ]
    }
  ]
}`;

  return { system, user };
}

/**
 * 解析 AI 返回的累积结构 JSON。
 * 规范化每个 sub_argument / evidence，确保 source_sentence_ids 始终为数组。
 * 解析失败返回 null（调用方保留上一次结构作为降级）。
 */
export function parseAccumulativeResponse(raw: string): AccumulatedStructure | null {
  try {
    const parsed = JSON.parse(extractJson(raw)) as Record<string, unknown>;
    if (typeof parsed.core_argument !== 'string' || !Array.isArray(parsed.sub_arguments)) {
      return null;
    }

    return {
      core_argument: (parsed.core_argument as string).slice(0, 50),
      sub_arguments: (parsed.sub_arguments as Array<Record<string, unknown>>).map((sub) => ({
        label: String(sub.label ?? '').slice(0, 50),
        detail: sub.detail ? String(sub.detail).slice(0, 200) : undefined,
        source_sentence_ids: Array.isArray(sub.source_sentence_ids)
          ? (sub.source_sentence_ids as string[]).filter((id) => typeof id === 'string')
          : [],
        evidence: Array.isArray(sub.evidence)
          ? (sub.evidence as Array<Record<string, unknown>>).map((ev) => ({
              label: String(ev.label ?? '').slice(0, 80),
              source_sentence_ids: Array.isArray(ev.source_sentence_ids)
                ? (ev.source_sentence_ids as string[]).filter((id) => typeof id === 'string')
                : [],
            }))
          : [],
      })),
    };
  } catch {
    console.warn('[mindmapAiServiceV2] parseAccumulativeResponse 解析失败:', raw.slice(0, 200));
    return null;
  }
}

/**
 * 将 AccumulatedStructure 序列化为 AI 响应格式字符串，
 * 供 parseChapterResponseV2 复用现有节点生成逻辑。
 */
export function accumulatedToAiResponse(structure: AccumulatedStructure): string {
  return JSON.stringify(structure);
}

/**
 * 将累积结构格式化为结构化摘要文本，替代原来的原文拼接。
 * 用于更新 summaryChain，给下一章的 AI 调用提供高质量上下文。
 *
 * 输出示例：
 * 核心论点：慢性压力会破坏大脑和身体
 * - 压力-成功循环的陷阱
 * - 慢性压力是致命的
 */
export function formatAccumulatedForSummary(
  structure: AccumulatedStructure,
  maxChars = 600,
): string {
  const lines: string[] = [`核心论点：${structure.core_argument}`];
  for (const sub of structure.sub_arguments) {
    lines.push(`- ${sub.label}${sub.detail ? `：${sub.detail}` : ''}`);
  }
  return lines.join('\n').slice(0, maxChars);
}

// ── DeepSeek API 调用 ────────────────────────────────────────────────────────

/**
 * 主线程版：使用 appFetch（通过 tauri-plugin-http 走 Rust 层）
 * 在 Tauri/WKWebView 中，原生 fetch() 对外网请求静默拦截，必须用此版本
 */
export async function callDeepSeekMain(
  prompt: { system: string; user: string },
  apiKey: string,
  maxTokens = MAX_TOKENS,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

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
          { role: 'user', content: prompt.user },
        ],
        max_tokens: maxTokens,
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`DeepSeek API ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Worker 内备用版：使用原生 fetch（在 Tauri 中已知无效，保留供非 Tauri 环境测试）
 */
export async function callDeepSeekV2(
  prompt: { system: string; user: string },
  apiKey: string,
  maxTokens = MAX_TOKENS,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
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
          { role: 'user', content: prompt.user },
        ],
        max_tokens: maxTokens,
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`DeepSeek API ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
  }
}
