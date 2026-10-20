/**
 * contextAnnotationService.ts — 上下文注释（Contextual Retrieval，BEV-377 第三步）
 *
 * 职责：为 paragraph_chunks 逐条生成约 50 词/字的「检索上下文」（context_text）：
 * 用读者提问时会用到的词写出本章主题与该片段的具体主张，并消解片段内的每处指代
 * （"这个方案""该协议"具体指什么）。落库后三路索引（embedding/FTS/rerank，见
 * semanticSearchService / embeddingService）统一以 `context_text + text` 参与检索，
 * 展示/引用仍只用原 text（不动 UI 消费点）。
 *
 * 定位：这段文本**纯为检索索引服务**，不再承担运行时导航职责——它不会出现在模型眼前，
 * 因此 prompt 只按「能不能被问题的措辞召回」来写，不写给人读。
 *
 * 门控：由 ensureBookIndexed（导入/阅读器单书入口，分块完成后立即触发）与
 * ensureBooksIndexed（主题工作台批量入口，作补漏）共同触发；两处均不 await，
 * 失败静默，不阻塞调用方。
 *
 * DeepSeek 前缀缓存：同一章节内逐 chunk 调用共享同一份 system 消息（书名+章题+
 * 整章全文，逐字节一致），DeepSeek 按 token 前缀自动命中缓存——只有 user 消息
 * （单个 chunk 文本）变化，同章后续调用成本骤降。这正是本模块坚持「章内逐 chunk
 * 严格串行」而非并发/乱序调用的原因：并发会打乱前缀连续性，抵消缓存收益。
 *
 * 章间调度：不同章的前置内容完全不同，本来就不共享缓存，因此章间走全局并发池
 * （ANNOTATE_CHAPTER_CONCURRENCY，模块级单例，跨书共享同一预算），只调度"章"，
 * 章内仍逐 chunk 串行。
 *
 * C3/C4（docs/C组需求-产品真实缺陷.md）：
 * - C3 语言跟书走——注释语言此前一律中文，跨语书（英文书）产出中文注释，检索侧即使
 *   query 语言已对齐正文语言（BEV-380），"中文注释桥"仍是隐性依赖：一旦注释本身
 *   不是中文，检索词与索引文本语言不一致的问题原样复现。取 books.language 后，
 *   英文书整段 system 消息、任务说明、输出要求均用英文，从源头消除这条隐性依赖。
 * - C4 底噪修复——开头格式此前钉死写书名（`本段出自《书名》…`），书名在同一本书内
 *   对全部 chunk 恒定重复，对检索没有区分度，反而占了 FTS/embedding 的 token 预算、
 *   稀释真正有信息量的章题与位置说明。新模板不再写书名，只保留「章题」（检索资产，
 *   见下方 buildChapterSystemMessage 头注释）。存量索引侧同名前缀由
 *   packages/core/src/fts 的 stripBookTitlePrefix 处理，零 AI 成本。
 */

import { invoke } from '@/platform';
import { getDb } from './db';
import { getSiliconflowKey, embedChapterChunks, createLimiter } from './embeddingService';
import { chatComplete } from './llm/llmClient';
import { NoApiKeyError } from './llm/types';
import type { ParagraphChunk } from '../types/mindmap';
import type { ContentLanguage } from '../utils/languageDetect';

/**
 * 全局章节标注并发上限：同时有几"章"在跑标注。
 * 章内仍逐 chunk 串行（前缀缓存前提，见文件头注释），此值只调度"章"。
 * 与 EMBED_CONCURRENCY 对齐——每章标注完立刻重嵌入该章，设得比向量侧高只会堵在下游。
 * 模块级单例：跨书共享同一预算，避免批量导入时 N 本书 × N 章并发。
 */
export const ANNOTATE_CHAPTER_CONCURRENCY = 3;
const annotateLimiter = createLimiter(ANNOTATE_CHAPTER_CONCURRENCY);

/**
 * 某本书在本轮标注中遇到 NoApiKeyError 时记入此集合：并发下第一个抛出的章不能靠
 * Promise.all 的 reject 中止其余已在跑的章（reject 只会让 await 处提前抛错，
 * 但其他章的请求已经发出去了）。其余章在开跑/继续前检查此集合，命中就放弃、
 * 不写库，模拟原串行版「遇 NoApiKeyError 整体中止」的效果。
 */
const abortedBooks = new Set<string>();

/**
 * 单条注释输出的合理长度上限：明显超出（异常输出，如模型跑题长篇大论）视为失败，跳过落库。
 * 英文书放宽到 800——英文表达同等信息量所需字符数约为中文的 2~3 倍，沿用中文阈值会把
 * 正常长度的英文输出误判为异常而丢弃。
 */
const MAX_CONTEXT_LEN_ZH = 500;
const MAX_CONTEXT_LEN_EN = 800;

/** 章全文喂给 LLM 的字数上限，超出截断并附注（避免单章巨长把 system 消息撑爆）。 */
const CHAPTER_TEXT_MAX_CHARS = 30000;

/**
 * 单条注释请求的超时预算。
 *
 * 原值 30s 是错的，且平时被 DeepSeek 的快响应掩盖着：本模块的 system 消息塞的是**整章
 * 全文**（上限 CHAPTER_TEXT_MAX_CHARS=30000 字 ≈ 6000+ prompt token），不是普通的短
 * prompt。2026-08-03 对 deepseek-v4-flash 实测同一请求正常返回耗时 29.6s / 96.0s
 * （单发、无并发、排除 503 的干净样本）——30s 正好压在正常耗时的下沿，服务端稍慢即整条
 * 判失败。现象：一本 341 块的英文书 10 分钟只落 9 条注释，控制台刷「注释失败」。
 *
 * 120s 取自上述实测上界再留余量。注意这是**后台批量**链路，超时长不影响任何交互响应。
 */
const ANNOTATE_TIMEOUT_MS = 120_000;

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

/**
 * 组装某章的 system 消息：书名 + 章题 + 全文（>30000 字截断）+ 任务说明。同章逐字节一致。
 *
 * 任务说明按「为检索索引写一段约 50 词的上下文」来写：要求模型用读者提问会用到的措辞
 * 点出本章主题与本片段的具体主张、消解片段内的每一处指代、保留原文的术语/人名/数字；
 * 并明令禁止描述相邻片段、禁止叙述片段在章内的位置、禁止固定开场句式——固定开场（旧模板
 * 钉死的「本段出自「X」，」）在同一本书内对每个 chunk 恒定重复，对检索没有区分度，只会
 * 稀释真正有信息量的词。
 *
 * 章名为什么要求原样照抄：chapter_title 已从 TOC 补齐，是确定的字符串，而模型自由发挥时
 * 同一章内会混用「第5章」与「第五章」（实测中段几章接近 50/50），引号样式也不统一。向量侧
 * 无所谓（bge-m3 认得二者等价），但 **FTS/BM25 是字面匹配**：用户问「第五章讲了什么」只能
 * 命中写中文数字的那一半，问「第5章」只命中另一半，章节定位这条检索通路的召回直接被砍半。
 * 照抄既消除歧义，又把真实章名文本（用户实际会搜的词，如 "Hormones"）确定性地写进三路索引。
 * 无章题时（PDF/文章无结构、EPUB 无 TOC）退回宽松措辞，让模型用自己的话概括本章主题，
 * 不强行编造章节标签。
 * 注意 opening 末句仍留着「其后接位置与内容说明」，与 task 里的「禁止叙述位置」字面矛盾，
 * 但这是人工测评定稿的原文、实测输出行为正确，不要自作主张"修复"。
 *
 * C4：要求模型写进输出的约束里一律不出现书名——书名在同一本书内对每个 chunk 恒定重复，
 * 检索侧没有区分度，纯粹是稀释章题/内容信息的底噪。system 消息本身的「以下是《书名》章节…」
 * 抬头仍保留书名（这是喂给模型的背景信息，不是要求模型复述的输出内容）。
 *
 * C3：language 跟 books.language 走——中文书维持原措辞，英文书整段改用英文（任务说明 +
 * 输出要求），避免"中文注释桥"成为跨语检索的隐性依赖（见文件头注释）。
 */
function buildChapterSystemMessage(
  bookTitle: string,
  chapterTitle: string | null,
  chapterFullText: string,
  language: ContentLanguage,
): string {
  let text = chapterFullText;
  if (text.length > CHAPTER_TEXT_MAX_CHARS) {
    text = `${text.slice(0, CHAPTER_TEXT_MAX_CHARS)}（章节过长已截断）`; // i18n-exception: 给 LLM 的提示词
  }

  if (language === 'en') {
    const titleForDisplay = chapterTitle || 'Untitled chapter';
    const task = `Write a retrieval context of about 50 words for the passage. It will be prepended to the passage in a search index, so write the words a reader's question would contain: (1) in one clause, name what this chapter of the book is about; (2) state what this specific passage claims or covers, resolving every pronoun or vague reference (e.g. "this pattern", "the protocol") to its explicit name; (3) keep the passage's own key terms, names, and numbers. Do not describe neighboring passages, do not mention the passage's position in the chapter, and do not use a fixed opening phrase. Answer only with the context.`;
    const opening = chapterTitle
      ? `The chapter title must be copied verbatim - do not rewrite it (e.g. as "Chapter 5"), and do not translate, abbreviate, or omit it. Follow with a description of its position and content.`
      : `No chapter title is available - name what the chapter is about in your own words instead of quoting a title.`;
    return `Below is the full text of the chapter "${titleForDisplay}" from "${bookTitle}":\n\n${text}\n\n${task}\n\n${opening}\nRespond in English. Output only the description text, with no prefix or suffix.`;
  }

  const titleForDisplay = chapterTitle || '未命名章节'; // i18n-exception: 给 LLM 的提示词
  // i18n-exception: 给 LLM 的提示词
  const task = `你的任务：为用户给出的片段写一段约 50 字的检索上下文。它会被拼在片段前面进入检索索引，所以要写成读者提问时会用到的词：（1）用一个短句说明本书这一章讲的是什么；（2）说明这个片段具体主张或涉及什么，并把其中每一处代词或含糊指代（如"这个模式""该协议"）还原成明确的名称；（3）保留片段自身的关键术语、人名与数字。不要描述相邻片段，不要提片段在本章中的位置，不要使用固定的开场句式。只输出这段上下文。`;
  const opening = chapterTitle
    // i18n-exception: 给 LLM 的提示词
    ? `章节标题必须原样照抄，不得改写成「第五章」「第5章」「Chapter 5」等任何其他形式，不得翻译、缩写或省略。其后接位置与内容说明。`
    // i18n-exception: 给 LLM 的提示词
    : `本章没有标题，用自己的话说明本章讲的是什么，不要引用或编造章节名。`;
  // i18n-exception: 给 LLM 的提示词
  return `以下是《${bookTitle}》章节「${titleForDisplay}」的全文：\n\n${text}\n\n${task}\n\n${opening}只输出说明文字，不要任何前后缀。`;
}

/** 生成单条 chunk 的定位上下文；输出为空或异常超长（阈值按语言分支，见 MAX_CONTEXT_LEN_*）视为失败，返回 null。 */
async function annotateOneChunk(systemMessage: string, chunkText: string, language: ContentLanguage): Promise<string | null> {
  const { content } = await chatComplete(
    'chunkContext',
    [
      { role: 'system', content: systemMessage },
      { role: 'user', content: chunkText },
    ],
    // retryOnTimeout: false —— 超时不重试。这里的 prompt 大到超时基本等于「这次注定慢」，
    // 重发两次只是把单条耗时从 120s 拖到 360s、prompt token 白烧三遍。失败的 chunk 仍是
    // context_text IS NULL，下一轮触发（进主题工作台/重开阅读器）会原样重试，不会漏。
    // 429/5xx/网络错不受影响，照旧重试。
    {
      maxTokens: 300, temperature: 0.3, thinking: false,
      timeoutMs: ANNOTATE_TIMEOUT_MS, retryOnTimeout: false,
    },
  );
  const trimmed = content.trim();
  const maxLen = language === 'en' ? MAX_CONTEXT_LEN_EN : MAX_CONTEXT_LEN_ZH;
  if (!trimmed || trimmed.length > maxLen) return null;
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
    structGroupId: (r.struct_group_id as string | null) ?? null,
  };
}

interface ChapterResult {
  ok: number;
  fail: number;
  embedOk: number;
  embedFail: number;
}

const ZERO_RESULT: ChapterResult = { ok: 0, fail: 0, embedOk: 0, embedFail: 0 };

/**
 * 处理单章的完整流程：标注 → 写库 → 重嵌入，作为一个整体任务放进并发池。
 * 章内逐 chunk 严格串行（前缀缓存前提）。
 *
 * NoApiKeyError 不向外抛出（并发下 Promise.all 的 reject 无法阻止其他章已发出的
 * 请求）：内部捕获后把 bookId 记入 abortedBooks，返回全 0；其余章在每个 chunk
 * 开跑前检查该集合，命中即放弃、不写库。
 */
async function annotateOneChapter(
  bookId: string,
  bookTitle: string,
  bookLanguage: ContentLanguage,
  chapterChunkId: string,
  chunksToAnnotate: PendingChunkRow[],
  embedKey: string,
): Promise<ChapterResult> {
  if (abortedBooks.has(bookId)) return ZERO_RESULT;

  // 准备阶段（取章题 + 拼章全文）的 DB 读单独兜住：这些读会与并发写库竞争，实测撞到过
  // "database is locked"。此前未包 try/catch，一次瞬时锁冲突就让整章计 fail、进而被
  // runBackfill 用裸文本嵌入并标 done。这里失败直接返回全 0 且**不计 fail**——本章
  // 一个 LLM 调用都还没发，chunk 仍是 context_text IS NULL，下次触发会原样重试。
  let systemMessage: string;
  let db: Awaited<ReturnType<typeof getDb>>;
  try {
    db = await getDb();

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
    systemMessage = buildChapterSystemMessage(bookTitle, chapterTitle, chapterFullText, bookLanguage);
  } catch (e) {
    console.warn(`[annotate] Chapter ${chapterChunkId}: DB read failed during prep; skipping this round (will retry):`, e);
    return ZERO_RESULT;
  }

  // 章内逐 chunk 串行（前缀缓存 + 限速）
  const items: ChunkContextItem[] = [];
  let chapterFail = 0;
  for (const chunk of chunksToAnnotate) {
    if (abortedBooks.has(bookId)) return ZERO_RESULT; // 另一章已触发无 key 中止，放弃、不写库
    try {
      const contextText = await annotateOneChunk(systemMessage, chunk.text, bookLanguage);
      if (contextText === null) {
        chapterFail++;
        continue;
      }
      items.push({ chunkId: chunk.id, bookId, contextText });
    } catch (e) {
      if (e instanceof NoApiKeyError) {
        abortedBooks.add(bookId);
        return ZERO_RESULT; // 无 key：本章已收集的 items 作废，不写库
      }
      console.warn(`[annotate] Chunk ${chunk.id} annotation failed:`, e);
      chapterFail++;
    }
  }

  if (abortedBooks.has(bookId)) return ZERO_RESULT;

  if (items.length === 0) {
    // 该章所有待注释 chunk 均失败：无新内容可写，跳过重嵌入
    return { ok: 0, fail: chapterFail, embedOk: 0, embedFail: 0 };
  }

  try {
    await invoke('update_chunk_contexts_batch', { items });
  } catch (e) {
    console.warn(`[annotate] Chapter ${chapterChunkId}: batch DB write failed:`, e);
    return { ok: 0, fail: items.length + chapterFail, embedOk: 0, embedFail: 0 };
  }

  let embedOk = 0;
  let embedFail = 0;
  // 落库成功，立即重嵌入该章：取全部 chunk（含刚写入的新 context_text）
  if (embedKey) {
    const freshRows = await db.select<Record<string, unknown>[]>(
      `SELECT id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq, context_text
         FROM paragraph_chunks WHERE chapter_chunk_id = $1 ORDER BY seq`,
      [chapterChunkId],
    );
    try {
      const embedCounters = await embedChapterChunks(freshRows.map(rowToParagraphChunk), embedKey);
      embedOk = embedCounters.ok;
      embedFail = embedCounters.fail;
      if (embedCounters.fail > 0) {
        console.warn(`[annotate] 章 ${chapterChunkId} 重嵌入部分失败：成功 ${embedCounters.ok} / 失败 ${embedCounters.fail} 个 chunk`); // i18n-exception: 开发者日志 / 报错，现有测试断言了这段中文
      }
    } catch (e) {
      console.warn(`[annotate] Chapter ${chapterChunkId}: re-embedding error (backfill can fill it later):`, e);
    }
  }

  return { ok: items.length, fail: chapterFail, embedOk, embedFail };
}

/**
 * 为一本书补齐缺失的 context_text。章间走全局并发池（ANNOTATE_CHAPTER_CONCURRENCY），
 * 章内逐 chunk 串行以命中前缀缓存。每章注释完成后立即重嵌入该章全部 chunk
 * （含此前已注释的），使向量与新拼接文本同步。
 *
 * @returns null：已有同书任务在跑，或未配置 DeepSeek key（整体静默跳过，不写库）；
 *          否则返回累计 { ok, fail } 计数（无待注释 chunk 时为 { ok: 0, fail: 0 }）。
 */
export async function annotateBookChunks(bookId: string): Promise<{ ok: number; fail: number } | null> {
  if (annotatingBooks.has(bookId)) return null;
  annotatingBooks.add(bookId);
  abortedBooks.delete(bookId); // 重置上一轮可能残留的中止标记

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

    const bookRows = await db.select<Array<{ title: string; language: string | null }>>(
      `SELECT title, language FROM books WHERE id = $1`,
      [bookId],
    );
    const bookTitle = bookRows[0]?.title ?? '未命名书籍'; // i18n-exception: 给 LLM 的提示词
    // C3：books.language 只区分中/英（BEV-380 正文回填口径，见 utils/languageDetect）。
    // NULL/未知一律按中文处理——沿用改动前的默认行为，避免存量库里尚未跑过语言检测的
    // 书突然被当成英文书套用英文模板。
    const bookLanguage: ContentLanguage = bookRows[0]?.language === 'en' ? 'en' : 'zh';

    // 按 chapter_chunk_id 分组（查询已按该列排序，Map 保留分组内插入顺序即可）
    const groups = new Map<string, PendingChunkRow[]>();
    for (const row of pending) {
      const arr = groups.get(row.chapterChunkId);
      if (arr) arr.push(row);
      else groups.set(row.chapterChunkId, [row]);
    }

    const embedKey = await getSiliconflowKey();
    if (!embedKey) {
      console.info(`[annotate] book=${bookId} 无 siliconflow key，本次仅写注释不重嵌入`); // i18n-exception: 开发者日志 / 报错，现有测试断言了这段中文
    }

    // 章间并发（全局池），章内仍逐 chunk 串行（annotateOneChapter 内部保证）。
    //
    // 必须用 allSettled 而非 all：annotateOneChapter 内的 getDb / db.select 未逐一包
    // try/catch，任一拒绝若让 Promise.all 立即拒绝，本函数会提前走 catch → finally
    // 释放 annotatingBooks，而其余章节仍在并发池里跑、继续写库和重嵌入。锁提前释放后
    // 用户一进主题工作台就能触发第二轮标注，对同一批尚未落库的 chunk 重复发起 LLM
    // 调用（重复付费，两轮结果互相覆盖）。allSettled 保证所有章节落定后才释放锁。
    const entries = [...groups];
    const settled = await Promise.allSettled(
      entries.map(([chapterChunkId, chunks]) =>
        annotateLimiter(() =>
          annotateOneChapter(bookId, bookTitle, bookLanguage, chapterChunkId, chunks, embedKey),
        ),
      ),
    );
    const results: ChapterResult[] = settled.map((s, i) => {
      if (s.status === 'fulfilled') return s.value;
      const [chapterChunkId, chunks] = entries[i];
      console.warn(`[annotate] Chapter ${chapterChunkId}: task error (whole chapter counted as failed):`, s.reason);
      return { ok: 0, fail: chunks.length, embedOk: 0, embedFail: 0 };
    });

    if (abortedBooks.has(bookId)) {
      abortedBooks.delete(bookId);
      console.info(`[annotate] book=${bookId}: no DeepSeek key; skipped context annotation`);
      return null;
    }

    let totalOk = 0;
    let totalFail = 0;
    let embedOk = 0;
    let embedFail = 0;
    for (const r of results) {
      totalOk += r.ok;
      totalFail += r.fail;
      embedOk += r.embedOk;
      embedFail += r.embedFail;
    }

    if (totalFail > 0) {
      console.warn(`[annotate] book=${bookId}: annotation done: ${totalOk} ok / ${totalFail} failed chunks`);
    } else {
      console.info(`[annotate] book=${bookId}: annotation done: ${totalOk} chunks ok`);
    }
    if (embedFail > 0) {
      console.warn(`[annotate] book=${bookId} 重嵌入完成：成功 ${embedOk} / 失败 ${embedFail} 个 chunk`); // i18n-exception: 开发者日志 / 报错，现有测试断言了这段中文
    } else if (embedOk > 0) {
      console.info(`[annotate] book=${bookId}: re-embedding done: ${embedOk} chunks ok`);
    }
    return { ok: totalOk, fail: totalFail };
  } catch (e) {
    if (e instanceof NoApiKeyError) {
      console.info(`[annotate] book=${bookId}: no DeepSeek key; skipped context annotation`);
      return null;
    }
    console.warn(`[annotate] book=${bookId}: error; skipping this round:`, e);
    return null;
  } finally {
    annotatingBooks.delete(bookId);
    abortedBooks.delete(bookId);
  }
}
