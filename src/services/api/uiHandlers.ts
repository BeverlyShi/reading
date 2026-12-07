/**
 * 服务反向问界面的事（packages/core/src/api/ops/ui.ts）。工具一律在知识库服务里执行（任务 14b 起主题四件，
 * 架构 v2 任务 B5 起全部），只有界面做得了的几步由服务回头问这里：
 * - 现场（get_app_context）：界面状态，appContextService 现取；
 * - 看图、画 PDF 无字页：图片交主进程转 JPEG，PDF 页用 pdf.js 画（服务进程没有 canvas）；
 * - 导入（manage_files import）：导入弹窗那条管线（抓取、解析、去重、收录订阅条目）；
 * - 开转写与转写准备状态：YouTube 取字幕、没下载的播客解析直链在界面 / 主进程备好，再交给服务转写（bookStore.runTranscription）；
 * - 订阅内置目录（跟界面语言）与现抓全文（正文解析要 DOM）。
 */
import type { McpImportSource, McpStartTranscriptionResult } from '@reading/core/tools';
import { McpToolError } from '@reading/core/tools';
import type { ServiceBridge } from '@reading/core/service';
import { invoke } from '@/platform';
import { createUiFeedHandlers } from './feedHandlers';

type UiHandler = (args: unknown) => Promise<unknown>;

/** 一份资料的文件在盘上的绝对路径（同阅读器的取法）；书不在了返回 null */
async function bookFilePath(bookId: string): Promise<string | null> {
  const book = (await (await import('../bookService')).getAllBooks()).find(item => item.id === bookId);
  if (!book) return null;
  const root = (await import('../../stores/wikiStore')).useWikiStore.getState().root;
  return (await import('../sources/bookFolders')).resolveBookPath(book, root) || null;
}

/** 结构性改动（导入落了新文件）之后刷一遍文件树与全库索引 */
async function refreshWiki(): Promise<void> {
  await (await import('../../stores/wikiStore')).useWikiStore.getState().refreshTree();
  await (await import('../../stores/wikiIndexStore')).useWikiIndexStore.getState().refresh();
}

async function importInto(sources: McpImportSource[], destDir: string) {
  const root = (await import('../../stores/wikiStore')).useWikiStore.getState().root;
  // i18n-exception: 返回给 Claude 的 MCP 结果
  if (!root) throw new McpToolError('还没有设置知识库目录，请用户先在 app 里选一个 wiki 根目录。');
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
}

/** 开一次转写：后台跑、立即返回（同阅读页「提取文字」那条链路，进度与失败照样落在卡片上） */
async function startTranscription(bookId: string, opts: { cleanup?: boolean; force?: boolean }): Promise<McpStartTranscriptionResult> {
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
}

/** 界面这边的转写准备状态（取字幕、解析直链）；服务在跑的那一段由服务自己的 transcribe.state 答 */
async function transcribeState(bookId: string) {
  const { useBookStore } = await import('../../stores/bookStore');
  const ui = useBookStore.getState();
  const state = ui.transcribingIds.has(bookId) ? 'transcribing' : ui.transcribeErrors[bookId] ? 'failed' : 'idle';
  return { state, label: ui.transcribeProgress[bookId]?.label ?? null };
}

export function serveUiHandlers(bridge: ServiceBridge): void {
  const serve = (bridge as ServiceBridge & { serveUi?: (handlers: Record<string, UiHandler>) => void }).serveUi;
  if (!serve) return;
  const feeds = createUiFeedHandlers() as Record<string, (args: unknown, ctx: never) => Promise<unknown>>;
  const noCtx = undefined as never;
  serve({
    'ui.appContext': async args => {
      const { full } = (args ?? {}) as { full?: boolean };
      return (await import('../appContextService')).captureAppContext(new Date(), { fullSelection: full === true });
    },
    'ui.imagePreview': async args => {
      const { bookId, maxEdge } = args as { bookId: string; maxEdge: number };
      const path = await bookFilePath(bookId);
      return path ? ((await (await import('../sources/fileAccess')).imageForModel(path, maxEdge)) ?? null) : null;
    },
    'ui.renderPdfPage': async args => {
      const { bookId, page, maxEdge } = args as { bookId: string; page: number; maxEdge: number };
      const path = await bookFilePath(bookId);
      return path ? ((await (await import('../pdfPageImage')).renderPdfPageImage(path, page, maxEdge)) ?? null) : null;
    },
    'ui.importInto': async args => {
      const { sources, destDir } = args as { sources: McpImportSource[]; destDir: string };
      return importInto(sources, destDir);
    },
    'ui.startTranscription': async args => {
      const { bookId, cleanup, force } = args as { bookId: string; cleanup?: boolean; force?: boolean };
      return startTranscription(bookId, {
        ...(cleanup !== undefined ? { cleanup } : {}),
        ...(force !== undefined ? { force } : {}),
      });
    },
    'ui.transcribeState': async args => transcribeState((args as { bookId: string }).bookId),
    'ui.feedDirectory': async () => feeds['feeds.directory']({}, noCtx),
    'ui.fetchFullContent': async args => feeds['feeds.fetchFullContent']({ url: (args as { url: string }).url }, noCtx),
  });
}
