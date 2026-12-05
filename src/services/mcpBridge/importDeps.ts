/**
 * mcpBridge/importDeps.ts — 资料库读取与导入那几件依赖：书与原文、转写、章节与段落、检索、
 * 看图与 PDF 按页读，以及 manage_files 的导入进文件夹（importInto）。
 * 从 mcpBridgeService.ts 原样搬出（2026-12 拆分，行为不变）；分发与回执仍在 mcpBridgeService.ts。
 * 取数模块一律动态 import：bookService 挂着 pdfjs、searchBooks 挂着向量检索与精排。
 */

import { currentUiLanguage } from '@/i18n';
import { invoke } from '@/platform';
import type { McpToolDeps } from '@reading/core/tools';
import { isTauri } from '../env';
import { bookFilePath, refreshWiki, wikiRoot } from './shared';

/** 资料库读取与导入那几件依赖（拼进 productionMcpToolDeps） */
export const importMcpToolDeps = {
  listBooks: async () => (await import('../bookService')).getAllBooks(),
  listTopics: async () => (await import('../bookService')).getAllTopics(),
  listIndexStatus: async () => (await import('../bookAnalysisService')).listBookIndexStatus(),
  // 读原文：文章 / PDF 落在 content_raw；音视频从逐句转写组文字稿（带时间与说话人，简介在前），拼法与无头侧同一份
  getBookRawText: async (bookId, lang) => {
    if (!isTauri()) return '';
    const [{ getDb }, { bookRawTextFromDb }] = await Promise.all([import('../db'), import('@reading/core/tools/transcript')]);
    return bookRawTextFromDb(await getDb(), bookId, lang ?? currentUiLanguage());
  },
  listTranscriptSegments: async bookId => {
    if (!isTauri()) return [];
    const [{ getDb }, { transcriptSegmentsFromDb }] = await Promise.all([import('../db'), import('@reading/core/tools/transcript')]);
    return transcriptSegmentsFromDb(await getDb(), bookId);
  },
  // 转写任务状态在 bookStore：正在跑 / 上次失败；都不是按 idle
  getTranscribeState: async bookId => {
    const { useBookStore } = await import('../../stores/bookStore');
    const state = useBookStore.getState();
    if (state.transcribingIds.has(bookId)) return 'transcribing';
    return state.transcribeErrors[bookId] ? 'failed' : 'idle';
  },
  getTranscribeProgress: async bookId => {
    const { useBookStore } = await import('../../stores/bookStore');
    return useBookStore.getState().transcribeProgress[bookId]?.label ?? null;
  },
  // 开一次转写：后台跑、立即返回（同阅读页「提取文字」那条链路，进度与失败照样落在卡片上）
  startTranscription: async (bookId, opts) => {
    const { useBookStore } = await import('../../stores/bookStore');
    const store = useBookStore.getState();
    const book = store.books.find(item => item.id === bookId)
      ?? (await (await import('../bookService')).getAllBooks()).find(item => item.id === bookId);
    if (!book) return { started: false, reason: 'not_found' };
    if (book.format !== 'transcript') return { started: false, reason: 'not_media' };
    const key = await (await import('../transcriptionService')).getDashscopeKey().catch(() => '');
    if (!key) return { started: false, reason: 'missing_key' };
    if (store.transcribingIds.has(bookId)) return { started: false, reason: 'already_running' };
    // 半截文件照转，但要让助手知道、转告用户
    const info = book.mediaPath
      ? await Promise.resolve(invoke<{ truncation?: { declaredMs: number; actualMs: number } | null } | undefined>('allow_media_file', { path: book.mediaPath })).catch(() => undefined)
      : undefined;
    void store.runTranscription(book, opts);
    return info?.truncation
      ? { started: true, durationMs: info.truncation.actualMs, truncation: info.truncation }
      : { started: true };
  },
  // EPUB 没有纯文本：读原文、在原文里搜回落到建索引时切好的章节
  listBookChapters: async bookId => {
    const [{ getDb }, { bookChaptersFromDb }] = await Promise.all([import('../db'), import('@reading/core/tools/bookChapters')]);
    return bookChaptersFromDb(await getDb(), bookId);
  },
  findChunk: async chunkId => (await import('../readSectionService')).findParagraphChunk(chunkId),
  listChapterChunks: async chapterChunkId =>
    (await import('../readSectionService')).listChapterParagraphChunks(chapterChunkId),
  searchBooks: async input =>
    (await import('../search/searchBooks')).searchBooks(input),
  findBookBySourceUrl: async url => (await import('../bookService')).findBookBySourceUrl(url),
  // 看图与 PDF 按页读：图片交主进程转 JPEG（HEIC 也能转），PDF 的无字页在渲染进程用 pdf.js 画；
  // 文件位置同阅读器（resolveBookPath：落了盘的读 wiki 里那份）
  readImagePreview: async (bookId, maxEdge) => {
    const path = await bookFilePath(bookId);
    return path ? (await import('../sources/fileAccess')).imageForModel(path, maxEdge) : null;
  },
  listBookPages: async bookId => (await import('../contentRawService')).getBookPages(bookId),
  renderPdfPage: async (bookId, page, maxEdge) => {
    const path = await bookFilePath(bookId);
    return path ? (await import('../pdfPageImage')).renderPdfPageImage(path, page, maxEdge) : null;
  },
  // 导入进目标文件夹：网址、本机文件 / 文件夹走导入弹窗那条管线（直接落在 destDir），订阅条目先收录；去重同界面
  importInto: async (sources, destDir) => {
    await wikiRoot();
    const { importIntoFolder } = await import('../chatImportService');
    const outcomes = await importIntoFolder(sources, destDir, {
      saveFeedItem: async itemId => {
        const { useInboxStore } = await import('../../stores/inboxStore');
        // 用户这次开机还没进过订阅页时内存里是空的，收录要拿到条目与它的源
        if (!useInboxStore.getState().items.some(item => item.id === itemId)) {
          await useInboxStore.getState().loadFeeds();
          await useInboxStore.getState().loadItems();
        }
        const { bookId, created } = await useInboxStore.getState().saveWithOrigin(itemId);
        return { bookId, created };
      },
    });
    await refreshWiki();
    return outcomes;
  },
} satisfies Partial<McpToolDeps>;
