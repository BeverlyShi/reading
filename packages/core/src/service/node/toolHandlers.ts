/**
 * tools.call：对外的全部工具在服务里执行（任务 14b 起主题与页面四件，架构 v2 任务 B5 起订阅、速递、转写、现场也进来，
 * 工具不再回界面执行）。
 *
 * 工具语义仍是 core/tools 那一份，这里只给它们接服务里的依赖：
 * - 读：书库、订阅、原文从库里取（无头侧那套 createNodeToolDeps）；页面索引、关系地图取服务里的索引。
 * - 写：一律调服务自己的写入命令（pages.write / pages.create / topics.* / files.*），带着这次调用的发起方
 *   （agent / mcp / relay）——wiki_page_state 记成 AI 改的、变更批次标着是谁写的。
 * - 撞写防护：写回时带 baseHash 交给 pages.write，盘上已经不是那一版就拒绝，让模型重读再改。base 取哪一次读：
 *   · 整页重写、改模块（rewrite / module / 老的 replace）：新内容是模型照它**之前读到的那一版**写的，base = 模型上次经
 *     browse_topics 读到（或上次自己写成）的指纹——用户在那之后改过就拒绝，免得拿旧稿盖掉用户刚写的。
 *   · 定点替换、追加：改动落在当前内容上，base = 这次调用里工具自己刚读的那一版（防的是读写之间被人插了一笔）。
 *   都没读过（建页之后接着写）不拦。模型看过的指纹按发起方分开记。
 * - 订阅与速递：调服务自己的 feeds.* / digests.* 命令（变更批次照常发，订阅页跟着刷新）。
 * - 看图、画 PDF 无字页、导入（importInto）、转写的准备步骤、现场（get_app_context）、订阅内置目录与现抓全文服务做不了
 *   （没有 canvas / DOM、导入管线与播放器在界面），反向调用界面（ui.*）；界面没开时看图 / 画页 / 目录 / 现抓全文降级，
 *   现场回「app 没开」，导入与开转写如实报错。
 *
 * 工具层面的失败（McpToolError）回 precondition_failed + details.reason='tool'，调用方经 callServiceTool 还原。
 */
import type { HandlerContext, PartialHandlers } from '../../api/client.js';
import { ApiError } from '../../api/protocol.js';
import type { SqlExecutor } from '../../db/types.js';
import { createNodeToolDeps } from '../../node/deps.js';
import { headlessAppContext } from '../../tools/appContext.js';
import { isDigestDate } from '../../tools/digest.js';
import { runMcpTool } from '../../tools/run.js';
import { runsInService, TOOL_ERROR_REASON } from '../../tools/serviceRoute.js';
import {
  McpToolError,
  type McpDirectoryFeed,
  type McpImagePreview,
  type McpPlacedImport,
  type McpStartTranscriptionResult,
  type McpToolDeps,
  type McpTranscribeState,
  type McpWikiPage,
} from '../../tools/types.js';
import { wikiReadFile } from '../../wiki/index.js';
import { buildNameIndex, resolveName } from '../../wikiIndex/names.js';
import { hashText } from '../../wikiWrite/index.js';
import type { WikiIndexService } from './wikiIndex.js';

/** 导入要抓取、解析，界面那边最长等这么久（同主进程给 manage_files 的 225 秒，留出余量） */
const IMPORT_TIMEOUT_MS = 220_000;
/** 看图、画一页 PDF */
const RENDER_TIMEOUT_MS = 30_000;
/** 现抓一篇全文 */
const FETCH_TIMEOUT_MS = 30_000;

export interface ToolHandlerDeps {
  db: SqlExecutor;
  wiki: WikiIndexService;
  /** 服务的 handler 表（写入命令从这里调，带着这次工具调用的 ctx） */
  handlers: PartialHandlers;
  /** 反向调用界面（ServiceServer.callUi） */
  callUi: (op: string, args: unknown, timeoutMs?: number) => Promise<unknown>;
}

type Handler = (args: unknown, ctx: HandlerContext) => Promise<unknown>;

const isTrue = (v: unknown) => v === true || String(v).trim().toLowerCase() === 'true';
const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim() !== '';

export function createToolHandlers(deps: ToolHandlerDeps): PartialHandlers {
  const { db, wiki, handlers, callUi } = deps;
  const base = createNodeToolDeps(db);
  /** 模型看过的版本：发起方 + 根 + rel → hash（browse_topics 读到的、自己写成的） */
  const seenHashes = new Map<string, string>();

  const requireRoot = async (): Promise<string> => {
    await wiki.ready;
    const root = wiki.currentRoot;
    // 同无头侧的口径：工具自己会把这句给模型
    if (!root) throw new McpToolError((await base.uiLanguage()) === 'en' ? 'No wiki folder is set yet.' : '还没有设置知识库目录。');
    return root;
  };

  /** 依赖：每次工具调用按它的 ctx 拼一份（写入命令要知道发起方） */
  function toolDeps(ctx: HandlerContext, tool: string, args: Record<string, unknown>): McpToolDeps {
    /** 这次调用里工具自己读到的版本：rel → hash */
    const callReads = new Map<string, string>();
    const wholePage = tool === 'edit_page' && (isTrue(args.rewrite) || nonEmpty(args.module) || String(args.action ?? '').trim().toLowerCase() === 'replace');
    /** 调服务自己的命令；命令的规则失败（撞名、找不到、撞写）给模型看文字 */
    const call = async <T>(op: string, args: unknown): Promise<T> => {
      const handler = (handlers as Record<string, Handler | undefined>)[op];
      if (!handler) throw new Error(`${op} 还没有实现`);
      try {
        return (await handler(args, ctx)) as T;
      } catch (e) {
        if (e instanceof ApiError && e.code !== 'internal' && e.code !== 'unavailable') throw new McpToolError(e.message);
        throw e;
      }
    };
    const hashKey = (root: string, rel: string) => `${ctx.origin}\u0000${root}\u0000${rel}`;
    const render = async (op: 'ui.imagePreview' | 'ui.renderPdfPage', args: Record<string, unknown>): Promise<McpImagePreview | null> => {
      try {
        return (await callUi(op, args, RENDER_TIMEOUT_MS)) as McpImagePreview | null;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'unavailable') return null;
        throw e;
      }
    };

    /** 问界面；界面没开（unavailable）回 null，由各依赖自己降级 */
    const askUi = async <T>(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<T | null> => {
      try {
        return (await callUi(op, args, timeoutMs)) as T;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'unavailable') return null;
        throw e;
      }
    };

    return {
      ...base,

      // ── 读：服务里的索引 ──
      listWikiPages: async () => {
        await requireRoot();
        const index = await wiki.currentIndex();
        const books = new Set((await base.listBooks()).map(book => book.id));
        const names = buildNameIndex(index);
        return [...index.byRel.values()].map((page): McpWikiPage => {
          // 归属口径同界面 topicStats：主题的资料 = 页头 book_ids 里还在库里的；总结的主题 = 页头 topic 解析到的主题
          const topicRel = page.type === 'output' && page.topic
            ? resolveName(names, page.topic, page.type, page.rel)?.rel
            : undefined;
          const topicPage = topicRel ? index.byRel.get(topicRel) : undefined;
          return {
            rel: page.rel,
            type: page.type as McpWikiPage['type'],
            title: page.title,
            status: page.status,
            bookId: page.bookId,
            ...(page.bookIds ? { bookIds: page.bookIds } : {}),
            ...(page.type === 'question' ? { materialBookIds: [...new Set(page.bookIds ?? [])].filter(id => books.has(id)) } : {}),
            ...(page.type === 'output' ? { topicNames: topicPage?.type === 'question' ? [topicPage.title] : [] } : {}),
            updatedAt: page.mtimeMs,
          };
        });
      },
      readWikiPage: async rel => {
        const root = await requireRoot();
        const text = await wikiReadFile(root, rel);
        const hash = await hashText(text);
        callReads.set(rel, hash);
        if (tool === 'browse_topics') seenHashes.set(hashKey(root, rel), hash);
        return text;
      },
      getRelationMap: () => call('pages.relationMap', {}),

      // ── 写：服务的写入命令 ──
      createTopic: (name, status, intro) => call('topics.create', { name, status, intro }),
      renameTopic: (topic, newName) => call('topics.rename', { topic, newName }),
      setTopicStatus: async (rel, status) => {
        await call('topics.setStatus', { rel, status });
      },
      deleteTopic: topic => call('topics.delete', { topic }),
      makeWikiFolder: async (dir, name) => (await call<{ rel: string }>('files.mkdir', { dir, name })).rel,
      moveWikiEntries: (entries, targetDir) => call('files.move', { entries, targetDir }),
      renameWikiEntry: (entry, newName) => call('files.rename', { entry, newName }),
      deleteWikiEntries: (entries, { withContents }) => call('files.delete', { entries, withContents }),
      addAliases: (bookIds, destDir) => call('files.addAliases', { bookIds, destDir }),
      removeAliases: rels => call('files.removeAliases', { rels }),
      createWikiPage: async input => {
        const { rel, title } = await call<{ rel: string; title: string }>('pages.create', input);
        return { rel, title };
      },
      writeWikiPage: async (rel, content) => {
        const root = await requireRoot();
        const key = hashKey(root, rel);
        const baseHash = (wholePage
          ? seenHashes.get(key) ?? callReads.get(rel)
          : callReads.get(rel) ?? seenHashes.get(key)) ?? null;
        try {
          const { hash } = await call<{ hash: string }>('pages.write', { rel, content, baseHash });
          seenHashes.set(key, hash);
          callReads.set(rel, hash);
        } catch (e) {
          // 撞写：这一页记的版本作废，模型重读之后再写
          seenHashes.delete(key);
          throw e;
        }
      },

      // ── 订阅与速递：服务自己的命令（同界面 feedDeps 那一份口径，变更批次照常发） ──
      listFeeds: () => call('feeds.list', {}),
      listFeedItems: query => call('feeds.items', query),
      countFeedUpdates: (todayStart, todayEnd) => call('feeds.counts', { todayStart, todayEnd }),
      findFeedItemsByIdPrefix: prefix => call('feeds.itemsByIdPrefix', { prefix }),
      countFeedItems: feedId => call('feeds.countItems', { feedId }),
      setFeedItemStatus: async (itemId, status) => {
        await call('feeds.setItemsStatus', { itemIds: [itemId], status });
      },
      updateFeedItemContent: async (itemId, contentHtml) => {
        await call('feeds.setItemContent', { itemId, contentHtml });
      },
      listFeedFolders: () => call('feeds.folders', {}),
      listFeedItemsFetchedBetween: (start, end) => call('feeds.items', { since: start, until: end, byFetchedAt: true }),
      latestFeedItemFetchedAt: () => call('feeds.latestFetchedAt', {}),
      listDigests: () => call('digests.list', {}),
      readDigest: date => call('digests.read', { date }),
      writeDigest: async (date, text) => {
        if (!isDigestDate(date)) throw new McpToolError(`速递日期「${date}」不是 YYYY-MM-DD。`);
        await call('digests.write', { date, text });
      },
      readTopicIntro: () => call('topics.intro', {}),
      listResearchTopics: async () => (await call<Array<{ name: string }>>('topics.list', {})).map(topic => topic.name),
      listTopicSummaries: () => call('topics.summaries', {}),
      // 限时拉新：拉不完就按库里现有的答
      refreshDueFeeds: async timeoutMs => {
        await call('feeds.refreshDue', { timeoutMs });
      },
      discoverFeed: target => call('feeds.discover', { target }),
      followFeed: (url, folderId) => call('feeds.follow', { url, ...(folderId !== undefined ? { folderId } : {}) }),
      unfollowFeed: async feedId => {
        await call('feeds.unfollow', { feedId });
      },
      updateFeeds: async (feedIds, patch) => {
        await call('feeds.update', { feedIds, patch });
      },
      createFeedFolder: name => call('feeds.createFolder', { name }),
      renameFeedFolder: async (folderId, name) => {
        await call('feeds.renameFolder', { folderId, name });
      },
      deleteFeedFolder: async folderId => {
        await call('feeds.deleteFolder', { folderId });
      },
      setFeedItemsStatus: async (itemIds, status) => {
        if (!itemIds.length) return;
        await call('feeds.setItemsStatus', { itemIds, status });
      },
      // 内置目录与现抓全文在界面（目录跟界面语言、正文解析要 DOM）；界面没开时目录为空、全文抓不动
      listFeedDirectory: async () => (await askUi<McpDirectoryFeed[]>('ui.feedDirectory', {}, RENDER_TIMEOUT_MS)) ?? [],
      fetchFullContent: async url => (await askUi<string | null>('ui.fetchFullContent', { url }, FETCH_TIMEOUT_MS)) ?? null,

      // ── 转写：状态以服务在跑的任务为准；取字幕、解析直链这些准备步骤还在界面，界面的状态也算 ──
      getTranscribeState: async bookId => {
        const ui = await askUi<{ state: McpTranscribeState; label: string | null }>('ui.transcribeState', { bookId }, RENDER_TIMEOUT_MS);
        if (ui?.state === 'transcribing') return 'transcribing';
        const { state } = await call<{ state: McpTranscribeState }>('transcribe.state', { bookId });
        if (state !== 'idle') return state;
        return ui?.state ?? 'idle';
      },
      getTranscribeProgress: async bookId => {
        const { label } = await call<{ label: string | null }>('transcribe.state', { bookId });
        if (label) return label;
        return (await askUi<{ label: string | null }>('ui.transcribeState', { bookId }, RENDER_TIMEOUT_MS))?.label ?? null;
      },
      startTranscription: async (bookId, opts) => {
        try {
          return (await callUi('ui.startTranscription', { bookId, ...opts }, RENDER_TIMEOUT_MS)) as McpStartTranscriptionResult;
        } catch (e) {
          if (e instanceof ApiError && e.code === 'unavailable') {
            throw new McpToolError((await base.uiLanguage()) === 'en'
              ? 'Transcribing needs the Reading window open. Ask the user to open the app and try again.'
              : '开转写要 Reading 的窗口开着。请用户打开 app 后再试。');
          }
          throw e;
        }
      },

      // ── 界面才做得了的 ──
      readImagePreview: (bookId, maxEdge) => render('ui.imagePreview', { bookId, maxEdge }),
      renderPdfPage: (bookId, page, maxEdge) => render('ui.renderPdfPage', { bookId, page, maxEdge }),
      importInto: async (sources, destDir) => {
        try {
          return (await callUi('ui.importInto', { sources, destDir }, IMPORT_TIMEOUT_MS)) as McpPlacedImport[];
        } catch (e) {
          if (e instanceof ApiError && e.code === 'unavailable') {
            throw new McpToolError((await base.uiLanguage()) === 'en'
              ? 'Importing needs the Reading window open. Ask the user to open the app and try again.'
              : '导入要 Reading 的窗口开着。请用户打开 app 后再试。');
          }
          if (e instanceof ApiError && e.code === 'timeout') {
            throw new McpToolError((await base.uiLanguage()) === 'en'
              ? 'Import is still running in the background; check the topic page later.'
              : '导入仍在后台进行，稍后在主题页查看结果。');
          }
          throw e;
        }
      },
    };
  }

  /** 现场：界面状态，问界面；界面没开回「app 没开、没有现场」（同无头侧） */
  const appContext = async (args: Record<string, unknown>): Promise<unknown> => {
    try {
      return await callUi('ui.appContext', args.full === true ? { full: true } : {}, RENDER_TIMEOUT_MS);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'unavailable') return headlessAppContext(await base.uiLanguage());
      throw e;
    }
  };

  return {
    'tools.call': async ({ name, args }, ctx) => {
      if (!runsInService(name, args)) throw new ApiError('unknown_op', `工具「${name}」不在服务里执行`);
      try {
        return await runMcpTool(name, args, toolDeps(ctx, name, args), appContext);
      } catch (e) {
        if (e instanceof McpToolError) throw new ApiError('precondition_failed', e.message, { reason: TOOL_ERROR_REASON });
        throw e;
      }
    },
  };
}
