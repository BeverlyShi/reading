/**
 * contextAnnotationService.ts — 上下文注释（Contextual Retrieval，BEV-377 第三步）
 *
 * 职责：为 paragraph_chunks 逐条生成 50~100 字的「定位上下文」（context_text）：
 * 说明该片段在本章的位置与讨论内容，并消解片段内的关键指代（"他""这个方案"具体指什么）。
 * 落库后三路索引（embedding/FTS/rerank，见 semanticSearchService / embeddingService）
 * 统一以 `context_text + text` 参与检索，展示/引用仍只用原 text（不动 UI 消费点）。
 *
 * 门控：仅由主题工作台入口（ensureBooksIndexed）后台触发，导入路径的单书兜底
 * （ensureBookIndexed）不挂——避免拖慢导入体验，注释是可延后的增强项。
 *
 * DeepSeek 前缀缓存：同一章节内逐 chunk 调用共享同一份 system 消息（书名+章题+
 * 整章全文，逐字节一致），DeepSeek 按 token 前缀自动命中缓存——只有 user 消息
 * （单个 chunk 文本）变化，同章后续调用成本骤降。这正是本模块坚持「章间串行、
 * 章内逐 chunk 串行」而非并发/乱序调用的原因：并发会打乱前缀连续性，抵消缓存收益。
 */

import { invoke } from '@tauri-apps/api/core';
import { getDb } from './db';
import { getSiliconflowKey, embedChapterChunks } from './embeddingService';
import { chatComplete } from './llm/llmClient';
import { NoApiKeyError } from './llm/types';
import type { ParagraphChunk } from '../types/mindmap';

/** 单条注释输出的合理长度上限：明显超出（异常输出，如模型跑题长篇大论）视为失败，跳过落库。 */
const MAX_CONTEXT_LEN = 500;

/** 章全文喂给 LLM 的字数上限，超出截断并附注（避免单章巨长把 system 消息撑爆）。 */
const CHAPTER_TEXT_MAX_CHARS = 30000;

/** 同书并发重入防护：一本书的注释任务同一时刻只跑一份。 */
const annotatingBooks = new Set<string>();

interface PendingChunkRow {
  id: string;
  chapterChunkId: string;
  text: string;
  seq: number;
}

interface ChunkContextItem {
  chunkId: string;
  bookId: string;
  contextText: string;
}

/** 组装某章的 system 消息：书名 + 章题 + 全文（>30000 字截断）+ 任务说明。同章逐字节一致。 */
function buildChapterSystemMessage(bookTitle: string, chapterTitle: string | null, chapterFullText: string): string {
  let text = chapterFullText;
  if (text.length > CHAPTER_TEXT_MAX_CHARS) {
    text = `${text.slice(0, CHAPTER_TEXT_MAX_CHARS)}（章节过长已截断）`;
  }
  const titleForDisplay = chapterTitle || '未命名章节';
  return `以下是《${bookTitle}》章节「${titleForDisplay}」的全文：\n\n${text}\n\n你的任务：用户会给出上述章节中的一个片段，请用 50-100 字说明该片段在本章中的位置与讨论内容，并消解片段内的关键指代（如"他""这个方案"具体指什么）。开头以「本段出自《${bookTitle}》…」定位。只输出说明文字，不要任何前后缀。`;
}

/** 生成单条 chunk 的定位上下文；输出为空或异常超长视为失败，返回 null。 */
async function annotateOneChunk(systemMessage: string, chunkText: string): Promise<string | null> {
  const { content } = await chatComplete(
    'chunkContext',
    [
      { role: 'system', content: systemMessage },
      { role: 'user', content: chunkText },
    ],
    { maxTokens: 300, temperature: 0.3, thinking: false, timeoutMs: 30000 },
  );
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > MAX_CONTEXT_LEN) return null;
  return trimmed;
}

function rowToParagraphChunk(r: Record<string, unknown>): ParagraphChunk {
  return {
    id: r.id as string,
    bookId: r.book_id as string,
    chapterChunkId: r.chapter_chunk_id as string,
    text: r.text as string,
    charCount: (r.char_count as number) ?? 0,
    cfiStart: (r.cfi_start as string | null) ?? null,
    cfiEnd: (r.cfi_end as string | null) ?? null,
    seq: (r.seq as number) ?? 0,
    contextText: (r.context_text as string | null) ?? null,
  };
}

/**
 * 为一本书补齐缺失的 context_text（按章串行处理，章内逐 chunk 串行以命中前缀缓存）。
 * 每章注释完成后立即重嵌入该章全部 chunk（含此前已注释的），使向量与新拼接文本同步。
 *
 * @returns null：已有同书任务在跑，或未配置 DeepSeek key（整体静默跳过，不写库）；
 *          否则返回累计 { ok, fail } 计数（无待注释 chunk 时为 { ok: 0, fail: 0 }）。
 */
export async function annotateBookChunks(bookId: string): Promise<{ ok: number; fail: number } | null> {
  if (annotatingBooks.has(bookId)) return null;
  annotatingBooks.add(bookId);

  try {
    const db = await getDb();

    const pendingRows = await db.select<Record<string, unknown>[]>(
      `SELECT id, chapter_chunk_id, text, seq FROM paragraph_chunks
        WHERE book_id = $1 AND context_text IS NULL
        ORDER BY chapter_chunk_id, seq`,
      [bookId],
    );
    if (pendingRows.length === 0) return { ok: 0, fail: 0 };

    const pending: PendingChunkRow[] = pendingRows.map((r) => ({
      id: r.id as string,
      chapterChunkId: r.chapter_chunk_id as string,
      text: r.text as string,
      seq: r.seq as number,
    }));

    const bookRows = await db.select<Array<{ title: string }>>(`SELECT title FROM books WHERE id = $1`, [bookId]);
    const bookTitle = bookRows[0]?.title ?? '未命名书籍';

    // 按 chapter_chunk_id 分组（查询已按该列排序，Map 保留分组内插入顺序即可）
    const groups = new Map<string, PendingChunkRow[]>();
    for (const row of pending) {
      const arr = groups.get(row.chapterChunkId);
      if (arr) arr.push(row);
      else groups.set(row.chapterChunkId, [row]);
    }

    const embedKey = await getSiliconflowKey();
    if (!embedKey) {
      console.info(`[annotate] book=${bookId} 无 siliconflow key，本次仅写注释不重嵌入`);
    }
    let totalOk = 0;
    let totalFail = 0;
    let embedOk = 0;
    let embedFail = 0;

    // 章间串行
    for (const [chapterChunkId, chunksToAnnotate] of groups) {
      const chapterTitleRows = await db.select<Array<{ chapter_title: string | null }>>(
        `SELECT chapter_title FROM chapter_chunks WHERE id = $1`,
        [chapterChunkId],
      );
      const chapterTitle = chapterTitleRows[0]?.chapter_title ?? null;

      // 章全文取全部 paragraph_chunks（含已注释的），而非仅待注释部分
      const allChunkRows = await db.select<Array<{ text: string }>>(
        `SELECT text FROM paragraph_chunks WHERE chapter_chunk_id = $1 ORDER BY seq`,
        [chapterChunkId],
      );
      const chapterFullText = allChunkRows.map((r) => r.text).join('\n\n');
      const systemMessage = buildChapterSystemMessage(bookTitle, chapterTitle, chapterFullText);

      // 章内逐 chunk 串行（前缀缓存 + 限速）
      const items: ChunkContextItem[] = [];
      let chapterFail = 0;
      for (const chunk of chunksToAnnotate) {
        try {
          const contextText = await annotateOneChunk(systemMessage, chunk.text);
          if (contextText === null) {
            chapterFail++;
            continue;
          }
          items.push({ chunkId: chunk.id, bookId, contextText });
        } catch (e) {
          if (e instanceof NoApiKeyError) throw e; // 无 key：整体静默中止，不写库
          console.warn(`[annotate] chunk ${chunk.id} 注释失败:`, e);
          chapterFail++;
        }
      }

      if (items.length > 0) {
        try {
          await invoke('update_chunk_contexts_batch', { items });
          totalOk += items.length;
        } catch (e) {
          console.warn(`[annotate] 章 ${chapterChunkId} 批量写库失败:`, e);
          totalFail += items.length + chapterFail;
          continue; // 该章全部计 fail，跳过重嵌入，继续下一章
        }
        totalFail += chapterFail;

        // 落库成功，立即重嵌入该章：取全部 chunk（含刚写入的新 context_text）
        if (embedKey) {
          const freshRows = await db.select<Record<string, unknown>[]>(
            `SELECT id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq, context_text
               FROM paragraph_chunks WHERE chapter_chunk_id = $1 ORDER BY seq`,
            [chapterChunkId],
          );
          try {
            const embedCounters = await embedChapterChunks(freshRows.map(rowToParagraphChunk), embedKey);
            embedOk += embedCounters.ok;
            embedFail += embedCounters.fail;
            if (embedCounters.fail > 0) {
              console.warn(`[annotate] 章 ${chapterChunkId} 重嵌入部分失败：成功 ${embedCounters.ok} / 失败 ${embedCounters.fail} 个 chunk`);
            }
          } catch (e) {
            console.warn(`[annotate] 章 ${chapterChunkId} 重嵌入异常（后续可由 backfill 补齐）:`, e);
          }
        }
      } else {
        // 该章所有待注释 chunk 均失败：无新内容可写，跳过重嵌入
        totalFail += chapterFail;
      }
    }

    if (totalFail > 0) {
      console.warn(`[annotate] book=${bookId} 注释完成：成功 ${totalOk} / 失败 ${totalFail} 个 chunk`);
    } else {
      console.info(`[annotate] book=${bookId} 注释完成：成功 ${totalOk} 个 chunk`);
    }
    if (embedFail > 0) {
      console.warn(`[annotate] book=${bookId} 重嵌入完成：成功 ${embedOk} / 失败 ${embedFail} 个 chunk`);
    } else if (embedOk > 0) {
      console.info(`[annotate] book=${bookId} 重嵌入完成：成功 ${embedOk} 个 chunk`);
    }
    return { ok: totalOk, fail: totalFail };
  } catch (e) {
    if (e instanceof NoApiKeyError) {
      console.info(`[annotate] book=${bookId} 未配置 DeepSeek key，已跳过上下文注释`);
      return null;
    }
    console.warn(`[annotate] book=${bookId} 异常，本轮跳过:`, e);
    return null;
  } finally {
    annotatingBooks.delete(bookId);
  }
}
