/**
 * tools/readSourceContext.ts — read_source_context 的工具语义层。
 *
 * **已从 MCP 对外清单下架**（2026-09-02）：它接在 search_library 的命中后面，那件工具下架
 * 后没有 chunk_id 的来源。实现与单测原样留着，等 RAG 恢复后随 search_library 一并上架。
 *
 * 检索命中的是一个段落块（约千余字），单看常常缺前提缺主语。这件工具把命中块放回它在
 * 章里的位置：同章按 seq 相邻的块按原文顺序拼回来，命中块用 `>>>` / `<<<` 标出来。
 *
 * 纯查表，不做检索——chunk_id 只能来自 search_library 的命中，猜不出来也拼不出来。
 */

import { boolArg, requiredArg, spanArg } from './args.js';
import { McpToolError, type McpChunk, type McpToolDeps } from './types.js';

/** 前后各展开几块：默认各 2 块（约三四千字），上限 20 块防止一次把整本书拖回去 */
const SPAN_DEFAULT = 2;
const SPAN_MAX = 20;

/** 单次返回的正文上限：约 12000 字，再多对话上下文就被一次读取吃光了 */
const CONTEXT_MAX_CHARS = 12000;

/** 命中块的标记：模型要能一眼分清「检索命中的那一段」与「我顺带给你的上下文」 */
const HIT_OPEN = '>>>';
const HIT_CLOSE = '<<<';

/**
 * 按字数预算选块：命中块必须在内，然后从命中处向后、向前交替扩展，装不下就停。
 * 不从头往后装是因为整章模式下预算可能在走到命中块之前就用完，那等于把命中处丢了。
 */
function pickWithinBudget(chunks: McpChunk[], hitIndex: number, from: number, to: number): {
  picked: McpChunk[];
  truncated: boolean;
} {
  let budget = CONTEXT_MAX_CHARS - chunks[hitIndex].text.length;
  let low = hitIndex;
  let high = hitIndex;
  let truncated = false;
  for (let step = 1; low > from || high < to; step += 1) {
    const next = step % 2 === 1 ? (high < to ? high + 1 : low - 1) : (low > from ? low - 1 : high + 1);
    if (next < from || next > to) break;
    const cost = chunks[next].text.length;
    if (cost > budget) { truncated = true; break; }
    budget -= cost;
    if (next > high) high = next;
    else low = next;
  }
  return { picked: chunks.slice(low, high + 1), truncated };
}

/**
 * 读命中处的上下文：定位段落块 → 取同章相邻块 → 按原文顺序拼装。
 * 命中块在章首 / 章尾时那一侧自然少取几块，不报错——那是原文本来的样子。
 */
export async function readSourceContext(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const chunkId = requiredArg(args, 'chunk_id', 'chunkId');
  const before = spanArg(args.before, SPAN_DEFAULT, SPAN_MAX);
  const after = spanArg(args.after, SPAN_DEFAULT, SPAN_MAX);
  const wholeChapter = boolArg(args.whole_chapter ?? args.wholeChapter);

  const hit = await deps.findChunk(chunkId);
  if (!hit) {
    throw new McpToolError(
      `库里没有 id 为「${chunkId}」的段落。chunk_id 只能原样抄自 search_library 命中的 chunk_id 字段，`
      + '不是 book_id，也不能自己拼。重新检索一次拿新的 id。',
    );
  }

  const chapter = await deps.listChapterChunks(hit.chapterChunkId);
  // 章里查不到块（数据被清过 / 只剩这一块）时退回只给命中块本身，不让整件工具失败
  const chunks = chapter.length > 0 ? chapter : [hit];
  const hitIndex = Math.max(0, chunks.findIndex(chunk => chunk.id === hit.id));

  const from = wholeChapter ? 0 : Math.max(0, hitIndex - before);
  const to = wholeChapter ? chunks.length - 1 : Math.min(chunks.length - 1, hitIndex + after);
  const { picked, truncated } = pickWithinBudget(chunks, hitIndex, from, to);

  const firstSeq = chunks.indexOf(picked[0]) + 1;
  const lastSeq = chunks.indexOf(picked[picked.length - 1]) + 1;
  const text = picked
    .map(chunk => (chunk.id === hit.id ? `${HIT_OPEN}\n${chunk.text}\n${HIT_CLOSE}` : chunk.text))
    .join('\n\n');

  const books = await deps.listBooks();
  const bookTitle = books.find(book => book.id === hit.bookId)?.title ?? hit.bookId;

  return {
    chunk_id: hit.id,
    book_id: hit.bookId,
    book_title: bookTitle,
    ...(hit.chapterTitle ? { chapter: hit.chapterTitle } : {}),
    position: `本章共 ${chunks.length} 块，本次返回第 ${firstSeq}~${lastSeq} 块，命中块为第 ${hitIndex + 1} 块`
      + `（命中块已用 ${HIT_OPEN} ${HIT_CLOSE} 标出）。`,
    text,
    ...(truncated
      ? {
        truncated: true,
        note: `正文超过约 ${CONTEXT_MAX_CHARS} 字已截断，只给了命中处附近这一段。`
          + '要接着读就调整 before / after 再调一次。',
      }
      : {}),
  };
}
