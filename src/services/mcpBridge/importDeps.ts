/**
 * mcpBridge/importDeps.ts — 资料库读取与导入那几件依赖：书与原文、转写、章节与段落、检索、
 * 看图与 PDF 按页读，以及 manage_files 的导入进文件夹（importInto）。
 *
 * 任务 15 起原文、逐句转写、章节、逐页文字、索引进度、段落块、检索、转写状态都在知识库服务进程里执行
 * （getApi() 的 books.rawText / transcript / chapters / pages / indexStatus、chunks.*、search.library、transcribe.*），
 * 这里只是转一道：服务回的 precondition_failed + reason=tool 还原成 McpToolError（给模型看的话原样带回）。
 * 还在界面的：listBooks / listTopics / findBookBySourceUrl（书库读写归任务 16b）、看图与 PDF 无字页画图
 * （图片交主进程转 JPEG，PDF 页在界面用 pdf.js 画——服务进程没有 canvas）、开转写（YouTube 与没下载的播客要先在
 * 界面 / 主进程备好音频，见 bookStore.runTranscription）、importInto 的导入管线本身（解析、分块在界面；
 * 撞重复时挪原文、放替身已改经服务的 files.move / files.addAliases）。
 */

import { ApiError, type ArgsOf, type ResultOf, type ServiceOpName, type ServiceOps } from '@reading/core/api';
import type { McpToolDeps } from '@reading/core/tools';
import { McpToolError } from '@reading/core/tools';
import { invoke } from '@/platform';
import { getApi } from '../api';
import { isDesktop } from '../env';
import { bookFilePath, refreshWiki, wikiRoot } from './shared';

/** 调服务；工具层面的失败（没配 Key、语义检索没跑成）还原成 McpToolError */
async function svc<K extends ServiceOpName>(op: K, args: ArgsOf<ServiceOps, K>): Promise<ResultOf<ServiceOps, K>> {
  try {
    return await getApi().call(op, args);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'precondition_failed' && e.details?.reason === 'tool') throw new McpToolError(e.message);
    throw e;
  }
}

/** 资料库读取与导入那几件依赖（拼进 productionMcpToolDeps） */
export const importMcpToolDeps = {
  listBooks: async () => (await import('../bookService')).getAllBooks(),
  listTopics: async () => (await import('../bookService')).getAllTopics(),
  listIndexStatus: () => svc('books.indexStatus', {}),
  // 读原文：文章 / PDF 落在 content_raw；音视频从逐句转写组文字稿（带时间与说话人，简介在前），拼法与无头侧同一份
  getBookRawText: async (bookId, lang) => (isDesktop() ? svc('books.rawText', { id: bookId, ...(lang ? { lang } : {}) }) : ''),
  listTranscriptSegments: async bookId => (isDesktop() ? svc('books.transcript', { id: bookId }) : []),
  // 转写状态：服务在跑的任务优先；YouTube 取字幕、播客解析这些准备步骤还在界面，界面的状态也算
  getTranscribeState: async bookId => {
    const { useBookStore } = await import('../../stores/bookStore');
    const ui = useBookStore.getState();
    if (ui.transcribingIds.has(bookId)) return 'transcribing';
    const { state } = await svc('transcribe.state', { bookId });
    if (state !== 'idle') return state;
    return ui.transcribeErrors[bookId] ? 'failed' : 'idle';
  },
  getTranscribeProgress: async bookId => {
    const { label } = await svc('transcribe.state', { bookId });
    if (label) return label;
    const { useBookStore } = await import('../../stores/bookStore');
    return useBookStore.getState().transcribeProgress[bookId]?.label ?? null;
  },
  // 开一次转写：后台跑、立即返回（同阅读页「提取文字」那条链路，进度与失败照样落在卡片上）。
  // 经 bookStore：YouTube 先取字幕、没下载的播客先解析直链，之后交给服务转写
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
  listBookChapters: bookId => svc('books.chapters', { id: bookId }),
  findChunk: chunkId => svc('chunks.get', { id: chunkId }),
  listChapterChunks: chapterChunkId => svc('chunks.ofChapter', { chapterChunkId }),
  // 检索在服务的库上跑（向量 + 全文检索 + 精排），与无头侧同一条召回链；就绪与否工具层已筛过
  searchBooks: input =>
    svc('search.library', { query: input.action.query, bookIds: input.searchableBookIds, limit: 200 }),
  findBookBySourceUrl: async url => (await import('../bookService')).findBookBySourceUrl(url),
  // 看图与 PDF 按页读：图片交主进程转 JPEG（HEIC 也能转），PDF 的无字页在渲染进程用 pdf.js 画；
  // 文件位置同阅读器（resolveBookPath：落了盘的读 wiki 里那份）
  readImagePreview: async (bookId, maxEdge) => {
    const path = await bookFilePath(bookId);
    return path ? (await import('../sources/fileAccess')).imageForModel(path, maxEdge) : null;
  },
  listBookPages: bookId => svc('books.pages', { id: bookId }),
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
