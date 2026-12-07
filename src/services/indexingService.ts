/**
 * indexingService.ts
 * 语义索引流水线编排服务（Headless）
 *
 * 职责：脱离 hook 的索引逻辑编排
 * - 阶段一（主线程）：epub.js spine 遍历 → 句子预标注 → 语义分块 → 写 SQLite sentences/chunks 表
 * - 向量化：SiliconFlow embedding 挂载（RAG 语义检索依赖）
 * - 补偿回填：缺失 embedding 后台补跑
 *
 * 触发点（BEV-301：EPUB 现已支持 headless）：
 * 1. 导入完成即索引（bookStore.ts）— PDF/Article/EPUB 皆可
 * 2. 阅读器打开兜底（useBookImportPipeline）— PDF/Article 无需，EPUB 低成本兜底
 *
 * BEV-377 第二步：runBackfill 一进入即先补齐该书 chunk_fts（BM25 索引，与 embedding 补齐
 * 互不依赖、不受其提前 return 影响），覆盖「分块写入时 chunk_fts 表尚未迁移到位」的老库
 * 场景；失败静默降级，不影响向量补跑结果。
 *
 * BEV-377 第三步：EMBEDDING_MODEL 现带版本号（如 @ctx2），标记「向量是否已拼上下文注释」。
 * ensureBooksIndexed 据此驱动两类动作：① 存量书 embeddingModel 落后于当前版本 → 视为
 * 需要重分块+重嵌入的全量重建（runPhase1，安全可重跑）；② 任何 phase1Done 的书后台渐进
 * 触发 annotateBookChunks 补齐缺失的 context_text（内部含章级重嵌入，不阻塞、失败静默）。
 *
 * 上下文注释的触发与嵌入策略（章节定位缺失需求）：
 * - 触发时机：ensureBookIndexed（导入/阅读器单书入口）在 phase1 完成后**立即**触发注释，
 *   不再等用户进主题工作台——原门控导致大量书从未生成注释。ensureBooksIndexed 的触发
 *   保留作补漏（覆盖"导入时无 DeepSeek key、之后才配上"的书），同书重入锁保证不重复跑。
 * - 嵌入策略：有 DeepSeek key 时 runPhase1 **跳过裸嵌入**，由注释流程的章级重嵌入承担
 *   唯一一次向量化（原先裸嵌入一次 + 注释后重嵌入一次，每段算两遍）。无 key 时注释整体
 *   跳过，必须保留裸嵌入，否则书永远搜不到。详见 runPhase1 内的状态流转说明。
 *
 * BEV-380：books.language 字段不可信（导入默认值，非正文真值）——backfillBookLanguage
 * 从 paragraph_chunks 正文跑 CJK 启发式检测并回填。runPhase1 分块完成即触发（新书索引时
 * 写入）；ensureBooksIndexed 对 mm_book_status.language_backfilled 仍为 0 的存量书补跑一次
 * （持久标记，非会话级，只补一次）。
 *
 * 历史：原 useBookImportPipeline.ts 的核心逻辑纯搬家提取而来（BEV-300 向量化时机改造）。
 */

import { invoke } from '@/platform';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { isDesktop } from './env';
import { getDb } from './db';
import { annotateAllChapters, annotateChapterUnits } from './sentenceExtractor';
import { extractChapters } from './deepParse/chapterExtractor';
import { loadHeadlessEpubBook } from './epub/headlessEpub';
import {
  getSiliconflowKey,
  createEmbeddingMounter,
  backfillBookEmbeddings,
  EMBEDDING_MODEL,
} from './embeddingService';
import { annotateBookChunks } from './contextAnnotationService';
import { hasDeepseekKey } from './llm/llmClient';
import {
  getMmBookStatus,
  markPhase1Done,
  markLanguageBackfilled,
  updateEmbeddingStatus,
  setBookStatusError,
} from './bookAnalysisService';
import { detectContentLanguage } from '../utils/languageDetect';
import type { Book } from '../types/book';
import type { EmbeddingStatus } from '../types/mindmap';

// BEV-380：语言检测取正文样本的字数上限（books.language 字段不可信，需从正文推导）
const LANGUAGE_SAMPLE_MAX_CHARS = 5000;

// 超大书籍字数阈值
const LARGE_BOOK_CHAR_THRESHOLD = 500_000;

// BEV-216：phase1 防重——模块级 Set（防 hook 重建后同书双跑）
const phase1Running = new Set<string>();

// 已扫过的书，会话内只补一次
const sweptBooks = new Set<string>();

// 收尾链路（注释 → backfill）防重：同书同一时刻只跑一份，见 settleIndexing
const settlingBooks = new Set<string>();

function resolveEmbeddingStatus(apiKey: string, fail: number): { status: EmbeddingStatus; model: string | null } {
  if (!apiKey) return { status: 'skipped', model: null };
  return {
    status: fail > 0 ? 'partial' : 'done',
    model: EMBEDDING_MODEL,
  };
}

/**
 * BEV-377 第三步：判断 phase1Done 的书是否需要因 embeddingModel 版本落后而全量重建
 * （重分块+重嵌入）。embeddingModel 为空（从未配置 key、skipped 书）不算落后——不能
 * 无 key 也判定为"版本落后"从而反复触发 runPhase1。ensureBookIndexed（单书入口）与
 * ensureBooksIndexed（批量入口）共用同一判据，避免逻辑分叉导致单书路径漏判。
 */
function needsCtxRebuild(status: { embeddingModel: string | null } | null | undefined): boolean {
  return !!status?.embeddingModel && status.embeddingModel !== EMBEDDING_MODEL;
}

// ── 阶段一：句子预标注 + 语义分块 ───────────────────────────────────────

export async function runPhase1(book: Book, getEpubBook?: () => any): Promise<void> {
  if (!isDesktop()) return;
  // 照片集没有正文可分块
  if (book.format === 'photos' || book.format === 'image' || book.format === 'file') return;

  const bookId = book.id;
  if (phase1Running.has(bookId)) return;
  phase1Running.add(bookId);

  // 标记为「在建」状态（BEV-301）：分块前显式写 pending，让检索知道正在索引
  await updateEmbeddingStatus(bookId, 'pending', null);

  // 向量化挂载（BEV-40）：取 key（硬编码在 Rust），无 key 则挂载器内部静默跳过
  const embedKey = await getSiliconflowKey();
  // 有 DeepSeek key 时上下文注释必会跑，其章级重嵌入将承担唯一一次向量化——此处跳过
  // 裸嵌入（给挂载器传空 key，其 mountChapter 内部静默跳过，无需改挂载器）。
  // 无 DeepSeek key 时注释整体跳过，必须保留裸嵌入，否则书永远搜不到。
  const willAnnotate = await hasDeepseekKey();
  const embedMounter = createEmbeddingMounter(willAnnotate ? '' : embedKey);

  const progressCb = (progress: { done: number; total: number; chapterHref: string; charCount: number; chunkCount: number }) => {
    if (progress.chunkCount > 0) {
      console.debug(
        `[Phase1] ${progress.chapterHref}: ${progress.charCount} chars, ${progress.chunkCount} paragraph groups`,
      );
    }
  };

  try {
    if (book.format === 'epub') {
      let epubBook = getEpubBook?.();
      const ownBook = !epubBook;
      if (!epubBook) epubBook = await loadHeadlessEpubBook(book);
      if (!epubBook) return;
      try {
        await annotateAllChapters(
          epubBook, book, bookId,
          progressCb,
          (chunks) => embedMounter.mountChapter(chunks),
        );
      } finally {
        if (ownBook) { try { epubBook.destroy(); } catch { /* ignore */ } }
      }
    } else {
      // PDF / Article：从 chapterExtractor 获取 ChapterUnit[]，走纯文本路径
      const units = await extractChapters(book);
      if (units.length === 0) {
        throw new Error(book.format === 'pdf' ? i18n.t('app:indexing.noTextPdf') : i18n.t('app:indexing.noTextArticle'));
      }
      await annotateChapterUnits(
        units, bookId,
        progressCb,
        (chunks) => embedMounter.mountChapter(chunks),
      );
    }
    // 分块完成即标记 phase1，不等向量化（向量化失败不影响分块主流程）
    await markPhase1Done(bookId);

    // BEV-380：索引时即写入正文语言（books.language 字段不可信，需从正文推导）。
    // 不 await——语言判定不阻塞索引主流程，失败静默。
    void backfillBookLanguage(bookId);

    // 仅为兜错 + 汇总日志：等后台向量化收尾（BEV-46：成功 info / 有失败 warn）
    const embedCounters = await embedMounter.finish();

    if (willAnnotate) {
      // 裸嵌入已跳过，此刻 embedCounters 必为 {0,0}——若在此按它算终态，
      // resolveEmbeddingStatus 会把「一条向量都还没有」的书判成 done，导致
      // runBackfill / needsCtxRebuild / 存量重建判据全部失真（本次改动最易埋的坑）。
      // 故保持 phase1 开头写入的 pending，终态由 settleIndexing 的
      // annotateBookChunks → runBackfill 链路收敛。
      await updateEmbeddingStatus(bookId, 'pending', null);
      console.info('[embedding] Skipped raw embedding; chapter-level re-embedding after context annotation will handle it');
    } else {
      const embeddingStatus = resolveEmbeddingStatus(embedKey, embedCounters.fail);
      await updateEmbeddingStatus(bookId, embeddingStatus.status, embeddingStatus.model);
      if (!embedKey) {
        console.info('[embedding] No siliconflow key; skipped embedding');
      } else if (embedCounters.fail > 0) {
        console.warn(
          `[embedding] Embedding done: ${embedCounters.ok} ok / ${embedCounters.fail} failed chunks`,
        );
      } else {
        console.info(`[embedding] Embedding done: ${embedCounters.ok} chunks ok`);
      }
    }
  } catch (err) {
    console.error('[indexingService] Phase 1 failed:', err);
    await setBookStatusError(bookId, String(err));
  } finally {
    phase1Running.delete(bookId);
  }
}

// ── 正文语言回填（BEV-380）：books.language 字段不可信，须从正文推导 ──────────

/**
 * 从正文判定书籍语言并回填 books.language。取该书前若干段 paragraph_chunks 正文
 * （按章节/段落顺序，合计 ≤5000 字）跑 CJK 占比启发式检测；判不准（null）时保持
 * books.language 原值不动，不瞎猜。
 * 无论检测结果如何都标记 mm_book_status.language_backfilled=1——这不是「检测成功」
 * 的标记，是「已经跑过一次，不必再跑」的标记，避免存量回填反复重算同一本书。
 * 失败静默，不影响索引主流程。
 */
export async function backfillBookLanguage(bookId: string): Promise<void> {
  if (!isDesktop()) return;
  try {
    const db = await getDb();
    const rows = await db.select<Array<{ text: string }>>(
      `SELECT p.text FROM paragraph_chunks p
       JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
       WHERE p.book_id = $1
       ORDER BY c.summary_order, p.seq
       LIMIT 60`,
      [bookId],
    );
    let sample = '';
    for (const row of rows) {
      if (sample.length >= LANGUAGE_SAMPLE_MAX_CHARS) break;
      sample += row.text;
    }
    const detected = detectContentLanguage(sample.slice(0, LANGUAGE_SAMPLE_MAX_CHARS));
    if (detected) {
      await db.execute('UPDATE books SET language = $1 WHERE id = $2', [detected, bookId]);
    }
  } catch (e) {
    console.warn('[indexingService] Language backfill error:', e);
  } finally {
    try {
      await markLanguageBackfilled(bookId);
    } catch (e) {
      console.warn('[indexingService] Failed to mark language backfill status:', e);
    }
  }
}

// ── 缺失 embedding 补偿（BEV-44）：后台补跑，不阻塞阅读、失败静默 ──────────

/**
 * BEV-377 第二步：BM25（chunk_fts）幂等补齐，覆盖「分块写入时 chunk_fts 表尚未迁移
 * 到位」的老库场景。与 embedding 补齐互不依赖，失败静默。
 *
 * 从 runBackfill 里提出来单独成函数：code review #10 曾特意把它挪到 runBackfill 最
 * 前面（所有提前 return 之前），以保证尽早执行；但 settleIndexing 现在会先跑数分钟
 * 的上下文注释再调 runBackfill，等于又把它挡在后面——老库的书在那几分钟里 BM25 通道
 * 持续失效，App 中途关闭则这轮完全补不上。故由 settleIndexing 在注释之前先调一次。
 * 幂等，重复调用无害（runBackfill 自己仍会调，覆盖直接调 runBackfill 的路径）。
 */
async function backfillChunkFts(bookId: string): Promise<void> {
  try {
    await invoke('backfill_chunk_fts', { bookId });
  } catch (e) {
    console.warn('[fts] chunk_fts backfill error:', e);
  }
}

export async function runBackfill(bookId: string): Promise<void> {
  if (!isDesktop()) return;

  await backfillChunkFts(bookId);

  try {
    const status = await getMmBookStatus(bookId);
    if (status?.embeddingStatus === 'done' && status.embeddingModel === EMBEDDING_MODEL) return;

    const key = await getSiliconflowKey();
    if (!key) {
      await updateEmbeddingStatus(bookId, 'skipped', null);
      return;
    }

    const r = await backfillBookEmbeddings(bookId, key);
    if (r === null) return; // 无 key，跳过
    const embeddingStatus = resolveEmbeddingStatus(key, r.fail);
    await updateEmbeddingStatus(bookId, embeddingStatus.status, embeddingStatus.model);
    if (r.ok === 0 && r.fail === 0) {
      // 无缺失 embedding，静默
    } else if (r.fail > 0) {
      console.warn(`[embedding] Backfill done: ${r.ok} ok / ${r.fail} failed chunks`);
    } else {
      console.info(`[embedding] Backfill done: ${r.ok} chunks filled`);
    }
  } catch (e) {
    console.warn('[embedding] Backfill error:', e);
  }
}

/**
 * 清掉一本书的全部索引产物并把状态退回未建（插件导入同 URL 重存：正文被整篇换掉，
 * 旧 chunk 全部失效）。删除顺序与 Rust 的 write_chapter_phase1 一致：chunk_fts（FTS5
 * 虚表，无 FK 级联，必须显式先删）→ sentences → paragraph_chunks → chapter_chunks；
 * chunk_embeddings 挂 paragraph_chunks 的 FK CASCADE，随之而去。
 *
 * 状态退回 phase1_done=0 是关键一步——ensureBookIndexed 只在 phase1 未完成时才重跑分块，
 * 不退回就等于「内容换了、索引还是旧的」。
 */
export async function resetBookIndex(bookId: string): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  try {
    await db.execute(
      `DELETE FROM chunk_fts WHERE chunk_id IN (SELECT id FROM paragraph_chunks WHERE book_id = ?)`,
      [bookId],
    );
  } catch (e) {
    // 老库尚未迁移出 chunk_fts 时删不了，不该拖累主流程（与 Rust 侧同款护栏）
    console.warn('[indexingService] Failed to clear chunk_fts; skipping:', e);
  }
  await db.execute('DELETE FROM sentences WHERE book_id = ?', [bookId]);
  await db.execute('DELETE FROM paragraph_chunks WHERE book_id = ?', [bookId]);
  await db.execute('DELETE FROM chapter_chunks WHERE book_id = ?', [bookId]);
  await db.execute(
    `UPDATE mm_book_status
        SET phase1_done = 0, embedding_status = 'pending', embedding_model = NULL, updated_at = ?
      WHERE book_id = ?`,
    [Date.now(), bookId],
  );
}

/**
 * phase1 完成后的收尾链路：先跑上下文注释，再补齐 embedding 并收敛状态终态。
 *
 * 顺序不可颠倒 —— runBackfill 用「context_text + text」向量化缺失 chunk，若抢在注释
 * 之前跑，那批 chunk 会以裸文本入库，注释完成后又得重嵌一遍，退回"每段算两遍"。
 *
 * runBackfill 在此承担三件事：
 * ① 注释跳过/失败（无 DeepSeek key、单章失败）的 chunk 走裸文本兜底，保证书可被检索到；
 * ② 把 runPhase1 因 willAnnotate 而留在 pending 的 embeddingStatus 收敛到终态；
 * ③ 幂等 —— 状态已是 done + 当前模型版本时直接提前返回，不重复劳动。
 *
 * 不 await、失败静默由调用方保证（各入口均以 void 调用）。
 */
export async function settleIndexing(bookId: string): Promise<void> {
  // 重入防护：ensureBooksIndexed 会先 await ensureBookIndexed（内部已触发一次收尾）、
  // 随后自己再触发一次。若不拦，第二次的 runBackfill 会与第一次仍在跑的注释并发，
  // 抢在注释落库前以裸文本嵌入——正是本次要消除的双重嵌入。
  // 该书正在重分块时一律不收尾。runPhase1 开头的重入保护是**静默 return** 的，调用方
  // 无从区分"被拦下"与"真跑完"，于是会读到上一轮遗留的 phase1Done=true 并触发本函数——
  // 结果是收尾链与仍在写库的重建并发：backfill_chunk_fts 的写事务撞 write_chapter_phase1
  // 报 "database is locked"，annotateOneChapter 的 db.select 同样撞锁导致整章计 fail，
  // 最后 runBackfill 把一本几乎没注释的书用裸文本嵌完并标 done（2026-07-31 实测复现：
  // 339 段只成 2 段）。真正在跑 runPhase1 的那条链路会在自己 await 结束后触发收尾，
  // 这里直接放弃即可，不会漏。
  if (phase1Running.has(bookId)) return;
  if (settlingBooks.has(bookId)) return;
  settlingBooks.add(bookId);
  try {
    // BM25 补齐先行：注释可能跑数分钟，不能让老库的 chunk_fts 一直等着（见 backfillChunkFts）
    await backfillChunkFts(bookId);
    try {
      await annotateBookChunks(bookId);
    } catch (e) {
      console.warn('[indexingService] Context annotation error; backfill will handle it:', e);
    }
    await runBackfill(bookId);
  } finally {
    settlingBooks.delete(bookId);
  }
}

// ── 编排入口 ───────────────────────────────────────────────────────────────

/**
 * 确保书籍已索引。
 * - EPUB：需由调用者传 getEpubBook()；本函数负责提供后续分块/向量化逻辑
 * - PDF/Article：直接提取+分块+向量化
 *
 * 超大书提示仅在 phase1 未完成时触发。
 */
export async function ensureBookIndexed(book: Book, opts?: { getEpubBook?: () => any }): Promise<void> {
  if (!isDesktop()) return;

  const bookId = book.id;
  const status = await getMmBookStatus(bookId);

  if (!status || !status.phase1Done) {
    // 超大书籍提示（需求 3.3 节）
    if (book.totalChars && book.totalChars > LARGE_BOOK_CHAR_THRESHOLD) {
      toast.info(
        i18n.t('app:indexing.largeBook', {
          tenThousands: Math.round(book.totalChars / 10_000),
          chars: (Math.round(book.totalChars / 10_000) * 10_000).toLocaleString('en-US'),
        }),
        { duration: 6000 },
      );
    }
    await runPhase1(book, opts?.getEpubBook);
  } else if (needsCtxRebuild(status)) {
    // BEV-377 第三步：embeddingModel 落后于当前版本——存量书全量重建（重分块+重嵌入），
    // 与 ensureBooksIndexed 保持一致判据，避免阅读器单书入口"假冒"完成上下文注释迁移。
    await runPhase1(book, opts?.getEpubBook);
  }

  const updatedStatus = await getMmBookStatus(bookId);

  // 分块完成即收尾：上下文注释 → embedding 补齐 + 状态终态（不 await，不阻塞导入体验）。
  // 注释内部含章级重嵌入与全局并发队列（ANNOTATE_CHAPTER_CONCURRENCY），
  // 批量导入时多本书天然共享同一预算排队，不会叠加并发。
  if (updatedStatus?.phase1Done) {
    void settleIndexing(bookId);
  }
}

/**
 * 批量补齐书籍索引（按序，非并发）。
 * 主题工作台入口场景：成员书可能因导入时无 EPUB 或导入时 Keychain 无 key 而缺索引。
 * 本函数顺序遍历，避免并发压爆 embedding 代理。
 */
export async function ensureBooksIndexed(books: Book[]): Promise<void> {
  if (!isDesktop()) return;

  for (const book of books) {
    // 会话内每本只扫一次
    if (sweptBooks.has(book.id)) continue;
    sweptBooks.add(book.id);

    try {
      const status = await getMmBookStatus(book.id);

      if (!status || !status.phase1Done) {
        if (book.format === 'pdf' || book.format === 'article' || book.format === 'epub') {
          await ensureBookIndexed(book);
        } else {
          // transcript：正文由转写流程负责索引，跳过
          console.debug(`[ensureBooksIndexed] ${book.format} "${book.title}" has no phase1; skipping (transcripts go through the transcription flow)`);
        }
      } else if (needsCtxRebuild(status)) {
        // BEV-377 第三步：模型版本号落后——存量书全量重建（重分块+重嵌入），runPhase1 对
        // 已索引书安全可重跑（按章先删后插）
        await runPhase1(book);
      }
      // 注：「phase1 已完成但缺 embedding」不再单独 await runBackfill——该场景已被下方
      // settleIndexing 覆盖，且顺序更正确（注释先行，避免 backfill 抢在注释之前以裸文本
      // 嵌入，那会退回"每段算两遍"）。

      // phase1 完成的书后台收尾：上下文注释 → embedding 补齐 + 状态终态。
      // 不 await，不阻塞遍历；settleIndexing 自带同书重入防护，注释侧另有全局并发池
      // （ANNOTATE_CHAPTER_CONCURRENCY），多本书共享同一预算，不会叠加。
      const finalStatus = await getMmBookStatus(book.id);
      if (finalStatus?.phase1Done) {
        void settleIndexing(book.id);

        // BEV-380：存量回填——已建过索引、但从未跑过语言检测（老库/本特性上线前导入的书）
        // 补跑一次。language_backfilled 是持久标记，不受会话内 sweptBooks 去重影响，
        // 只补一次，不会话话都重算。
        if (!finalStatus.languageBackfilled) {
          void backfillBookLanguage(book.id);
        }
      }
    } catch (e) {
      console.warn(`[ensureBooksIndexed] Error processing ${book.id}:`, e);
    }
  }
}
