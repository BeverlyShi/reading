/**
 * mcpBridgeService.ts — MCP 工具调用的前端执行端（MCP 接入批次 1）
 *
 * Rust 侧 mcp_endpoint 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，
 * 工具真正的执行落在这里：按工具名分发 → 复用 agent 那几件工具的取数链路 → 把结果
 * invoke 回 Rust（`mcp_tool_result`），由 Rust 写回 HTTP 应答。
 *
 * 工具的**语义层已迁到 `@reading/core/tools`**（无头 MCP 与 app 共用同一份实现，
 * 见 packages/mcp）；本文件只剩三件事：生产取数依赖（Tauri 链路）、写工具的实现、
 * 以及回执回传给 Rust。
 *
 * 知识库改造 · 批0b：大纲与画布呈现整体退役，read_outline / revise_outline /
 * present_outline / inspect_canvas_presentation 与四件画布资产工具整条线已删（含 core
 * 那份工具定义与无头侧的接线）。
 *
 * 工具面 V2（2026-09-21）：对外六件，按 app 的 tab 切——check_feeds / manage_feeds（订阅）、
 * browse_topics / manage_topics / edit_page（主题）、get_relation_map（地图）。批 1 接上了订阅
 * 两件、批 2 接上了 browse_topics、批 3 接上了 manage_topics、批 4 接上了 edit_page（语义层都在
 * core，本文件只补取数与写入依赖：订阅那几件、wiki 页面索引与单页读取、主题的新建 / 改名 /
 * 改状态 / 删除 / 归属、页面的建 / 写 / 改页头 / 删）、批 5 接上了 get_relation_map（建图的引擎
 * 是 app 内那份 relationMap.ts，core 只拿一张窄图算概览与邻域）。
 * 工具面 V3 批 4（2026-10-17）：get_relation_map 并进 browse_topics 的 map，七件收成六件；
 * write_feed_digest 并进 edit_page（kind=速递），manage_feeds 补齐 list / update / mark。
 * 页面写盘之后除了刷单页索引，还要 noteExternalWrite 通知正开着这一页的编辑器（撞写防护，
 * 见 useWikiDocument）：没有未保存改动就自动重载，有就出提示条让用户选一边。
 * browse_library 已从清单下架（由 browse_topics 取代），实现留着给后面批次复用；import_article
 * 整件退役，它的导入链路由 manage_topics(move) 在 core 里接手；search_library /
 * read_source_context 同样只下架不删，等 RAG 恢复。
 *
 * 信息速递（2026-10-10）：写速递（工具面 V3 起是 edit_page 的 create、kind=速递，原先单独一件工具）
 * 与 check_feeds 的分类 / 速递素材档接上了分类、按到达时间取条目与速递文件那几件依赖。速递是 wiki 根下不进索引的 digests/YYYY-MM-DD.md，
 * 经 wikiService 落盘后广播 `reading:digest-written`（detail.date），订阅页据此重读。
 *
 * 云端中转（2026-10-14）：Rust 的 relay_client 把中转转来的 tools/list、tools/call 也 emit 成同一个
 * `mcp-tool-call` 事件（多带 method 字段），tools/list 在这里按界面语言从 core 的 toolDefs 产出。
 *
 * 现场（工具面 V3 批 2c，2026-10-15）：第七件 get_app_context 回答「用户此刻在 app 里看着什么」，
 * 读的是界面状态而不是数据，组装在 appContextService（App / usePageTabs 把导航与标签发布过去）。
 *
 * 两条纪律不变：
 *  1. **取数一律复用既有链路**（find_books 的 matchBooks、search_book 的 searchBooks），
 *     不为 MCP 另写一套查询——两套查询迟早漂移；
 *  2. **出参是给 Claude 看的纯数据**：字段名语义化、单条正文截断、条数有上限，
 *     不返回 app 内部对象（NormalizedSearchResult 那些字段它读不懂也用不上）。
 *
 * 只读工具不改书库；写工具复用 app 内既有的链路，本文件只做分发与依赖接线。
 */

import { currentUiLanguage } from '@/i18n';
import { DIGEST_WRITTEN_EVENT } from './digest/digestFile';
import { captureAppContext } from './appContextService';
import { invoke, listen } from '@/platform';
import {
  MCP_TOOLS as CORE_MCP_TOOLS,
  McpToolError,
  asString,
  browseTopics,
  checkFeeds,
  editPage,
  manageFeeds,
  manageTopics,
  manageFiles,
  transcribeMedia,
  DIGEST_DIR,
  digestRel,
  isDigestDate,
  parseDigestFile,
  toolDefs,
  type McpDigestEntry,
  type McpToolDefOut,
  type McpToolDeps as CoreMcpToolDeps,
  type McpToolReply,
} from '@reading/core/tools';
import { isTauri } from './env';
import type { QuestionStatus } from './wiki/frontmatter';
import { pageTitleOfRel } from './wiki/wikiLayout';

export { McpToolError };
export type { McpToolReply } from '@reading/core/tools';

/** 本批次对外暴露的工具名（薄桥的工具清单照它写） */
export const MCP_TOOLS = CORE_MCP_TOOLS;

/**
 * 一次工具调用的执行依赖：core 那份取数与写入依赖 + 回执。
 * 生产接线见 productionMcpToolDeps，单测一律自己传桩。
 */
export interface McpToolDeps extends CoreMcpToolDeps {
  /** 把结局回传给 Rust，由它写回 HTTP 应答 */
  reportResult: (reply: McpToolReply) => Promise<void>;
}

/** wiki 根：主题与页面都落在它下面，没设根就写不了（也读不了） */
async function wikiRoot(): Promise<string> {
  const root = (await import('../stores/wikiStore')).useWikiStore.getState().root;
  // i18n-exception: 返回给 Claude 的 MCP 结果
  if (!root) throw new McpToolError('还没有设置知识库目录，请用户先在 app 里选一个 wiki 根目录。');
  return root;
}

/** 结构性改动（新建 / 改名 / 删除主题与页面）之后刷一遍文件树与全库索引，同 app 内那几个入口 */
async function refreshWiki(): Promise<void> {
  await (await import('../stores/wikiStore')).useWikiStore.getState().refreshTree();
  await (await import('../stores/wikiIndexStore')).useWikiIndexStore.getState().refresh();
}

/**
 * 改完一页：索引立刻跟上（回执就是拿它答话的），再告诉正开着这一页的编辑器磁盘变了。
 * 后者是撞写防护的触发点——用户手上没有未保存的改动就自动重载，有就出提示让他选一边。
 */
async function noteWikiWrite(root: string, rel: string): Promise<void> {
  await (await import('../stores/wikiIndexStore')).refreshWikiPageNow(root, rel);
  (await import('../stores/wikiStore')).useWikiStore.getState().noteExternalWrite(rel);
}

// ── 信息速递 ───────────────────────────────────────────────────────────────

/** 一天的速递全文；文件不在返回 null（读失败但文件在树上的照常抛，同 topicIntro.readTopicIntro） */
async function readDigestText(root: string, date: string): Promise<string | null> {
  const wiki = await import('./wiki/wikiService');
  const rel = digestRel(date);
  try {
    return await wiki.readFile(root, rel);
  } catch (e) {
    const tree = await wiki.listTree(root).catch(() => null);
    if (!tree || tree.some(entry => entry.relPath === rel)) throw e;
    return null;
  }
}

/** 全部速递的日期与页头：列树挑出 digests/YYYY-MM-DD.md，逐份读页头 */
async function listDigestEntries(root: string): Promise<McpDigestEntry[]> {
  const wiki = await import('./wiki/wikiService');
  const dates = (await wiki.listTree(root))
    .map(entry => new RegExp(`^${DIGEST_DIR}/(\\d{4}-\\d{2}-\\d{2})\\.md$`).exec(entry.relPath)?.[1])
    .filter((date): date is string => !!date && isDigestDate(date))
    .sort();
  const entries: McpDigestEntry[] = [];
  for (const date of dates) {
    entries.push({ date, meta: parseDigestFile(await wiki.readFile(root, digestRel(date)), date).meta });
  }
  return entries;
}

/** 速递落盘：目录不在先建（不在骨架里），写完告诉正开着它的编辑器与订阅页 */
export async function writeDigestFile(root: string, date: string, text: string): Promise<void> {
  // i18n-exception: 返回给 Claude 的 MCP 结果
  if (!isDigestDate(date)) throw new McpToolError(`速递日期「${date}」不是 YYYY-MM-DD。`);
  const wiki = await import('./wiki/wikiService');
  await wiki.ensureDir(root, DIGEST_DIR);
  await wiki.writeFile(root, digestRel(date), text);
  (await import('../stores/wikiStore')).useWikiStore.getState().noteExternalWrite(digestRel(date));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DIGEST_WRITTEN_EVENT, { detail: { date } }));
  }
}

/** 页头 relations.parent 的一项 → 主题名（去 [[ ]] 与别名） */
const parentName = (raw: string) => raw.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim();

/** wiki 索引（空着先重建一次，同 listWikiPages 的理由） */
async function wikiIndexNow() {
  const { useWikiIndexStore } = await import('../stores/wikiIndexStore');
  if (useWikiIndexStore.getState().index.byRel.size === 0) {
    await useWikiIndexStore.getState().refresh();
  }
  return useWikiIndexStore.getState().index;
}

/** 页面 rel → 标题（文件名去扩展名；新布局的主题页是文件夹名） */
const pageTitleOf = pageTitleOfRel;

/** 一份资料的文件在盘上的绝对路径（同阅读器的取法）；书不在了返回 null */
async function bookFilePath(bookId: string): Promise<string | null> {
  const book = (await (await import('./bookService')).getAllBooks()).find(item => item.id === bookId);
  if (!book) return null;
  const root = (await import('../stores/wikiStore')).useWikiStore.getState().root;
  return (await import('./sources/bookFolders')).resolveBookPath(book, root) || null;
}

/** 建页要避开的名字：索引里的页面 + 文件树上的文件（外部刚建、还没进索引的那些） */
async function takenPageNames(): Promise<{ titles: string[]; rels: string[] }> {
  const index = (await import('../stores/wikiIndexStore')).useWikiIndexStore.getState().index;
  const tree = (await import('../stores/wikiStore')).useWikiStore.getState().tree ?? [];
  const { treeFileTitles } = await import('./topics/createKnowledge');
  return {
    titles: [...[...index.byRel.values()].map(page => page.title), ...treeFileTitles(tree)],
    rels: [...index.byRel.keys(), ...tree.map(entry => entry.relPath)],
  };
}

/**
 * 建页之后把正文写进去：app 内的几个建页函数只落页头（空正文），
 * 概念 / 实体页挂多份原文也在这一次写完，免得为 MCP 另起一套落盘。
 */
async function fillNewPage(root: string, rel: string, body: string, bookIds?: string[]): Promise<void> {
  const wiki = await import('./wiki/wikiService');
  const text = await wiki.readFile(root, rel);
  const head = bookIds && bookIds.length > 1
    ? (await import('./wiki/frontmatter')).setQuestionBookIds(text, bookIds)
    : text;
  if (!body.trim() && head === text) return;
  await wiki.writeFile(root, rel, `${head.replace(/\s*$/, '\n')}${body.trim() ? `\n${body.trim()}\n` : '\n'}`);
}

/**
 * 生产依赖。取数模块一律动态 import：bookService 挂着 pdfjs、searchBooks 挂着向量检索与精排，
 * 静态引进来会让本模块（以及 App 启动时的监听注册）在加载阶段就把那两条重链拖起来。
 */
export const productionMcpToolDeps: McpToolDeps = {
  uiLanguage: async () => currentUiLanguage(),
  listBooks: async () => (await import('./bookService')).getAllBooks(),
  listTopics: async () => (await import('./bookService')).getAllTopics(),
  listIndexStatus: async () => (await import('./bookAnalysisService')).listBookIndexStatus(),
  // 读原文：文章 / PDF 落在 content_raw；音视频从逐句转写组文字稿（带时间与说话人，简介在前），拼法与无头侧同一份
  getBookRawText: async (bookId, lang) => {
    if (!isTauri()) return '';
    const [{ getDb }, { bookRawTextFromDb }] = await Promise.all([import('./db'), import('@reading/core/tools/transcript')]);
    return bookRawTextFromDb(await getDb(), bookId, lang ?? currentUiLanguage());
  },
  listTranscriptSegments: async bookId => {
    if (!isTauri()) return [];
    const [{ getDb }, { transcriptSegmentsFromDb }] = await Promise.all([import('./db'), import('@reading/core/tools/transcript')]);
    return transcriptSegmentsFromDb(await getDb(), bookId);
  },
  // 转写任务状态在 bookStore：正在跑 / 上次失败；都不是按 idle
  getTranscribeState: async bookId => {
    const { useBookStore } = await import('../stores/bookStore');
    const state = useBookStore.getState();
    if (state.transcribingIds.has(bookId)) return 'transcribing';
    return state.transcribeErrors[bookId] ? 'failed' : 'idle';
  },
  getTranscribeProgress: async bookId => {
    const { useBookStore } = await import('../stores/bookStore');
    return useBookStore.getState().transcribeProgress[bookId]?.label ?? null;
  },
  // 开一次转写：后台跑、立即返回（同阅读页「提取文字」那条链路，进度与失败照样落在卡片上）
  startTranscription: async (bookId, opts) => {
    const { useBookStore } = await import('../stores/bookStore');
    const store = useBookStore.getState();
    const book = store.books.find(item => item.id === bookId)
      ?? (await (await import('./bookService')).getAllBooks()).find(item => item.id === bookId);
    if (!book) return { started: false, reason: 'not_found' };
    if (book.format !== 'transcript') return { started: false, reason: 'not_media' };
    const key = await (await import('./transcriptionService')).getDashscopeKey().catch(() => '');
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
    const [{ getDb }, { bookChaptersFromDb }] = await Promise.all([import('./db'), import('@reading/core/tools/bookChapters')]);
    return bookChaptersFromDb(await getDb(), bookId);
  },
  findChunk: async chunkId => (await import('./readSectionService')).findParagraphChunk(chunkId),
  listChapterChunks: async chapterChunkId =>
    (await import('./readSectionService')).listChapterParagraphChunks(chapterChunkId),
  searchBooks: async input =>
    (await import('./search/searchBooks')).searchBooks(input),
  findBookBySourceUrl: async url => (await import('./bookService')).findBookBySourceUrl(url),

  // 订阅：取数走 feedRepo，会改动 UI 能看见的东西的那几件走 inboxStore（否则 app 里的
  // 列表与蓝点还停在改之前的样子，用户看到的和 Claude 说的对不上）
  listFeeds: async () => (await import('./feed/feedRepo')).listFeeds(),
  listFeedItems: async query => (await import('./feed/feedRepo')).searchItems(query),
  countFeedUpdates: async (todayStart, todayEnd) =>
    (await import('./feed/feedRepo')).countUpdatesByFeed(todayStart, todayEnd),
  findFeedItemsByIdPrefix: async prefix =>
    (await import('./feed/feedRepo')).findItemsByIdPrefix(prefix),
  countFeedItems: async feedId => (await import('./feed/feedRepo')).countItemsByFeed(feedId),
  setFeedItemStatus: async (itemId, status) => {
    await (await import('./feed/feedRepo')).setItemStatus(itemId, status);
    const { useInboxStore } = await import('../stores/inboxStore');
    await useInboxStore.getState().loadItems();
    await useInboxStore.getState().refreshUnseenToday();
  },
  updateFeedItemContent: async (itemId, contentHtml) =>
    (await import('./feed/feedRepo')).updateItemContent(itemId, contentHtml),
  listFeedFolders: async () => (await (await import('./feed/feedRepo')).listFolders())
    .map(folder => ({ id: folder.id, name: folder.name, position: folder.sortOrder })),
  listFeedItemsFetchedBetween: async (start, end) =>
    (await import('./feed/feedRepo')).listItemsFetchedBetween(start, end),
  latestFeedItemFetchedAt: async () => (await import('./feed/feedRepo')).latestFetchedAt(),

  // 信息速递：速递与主题介绍是 wiki 根下不进索引的普通文件，读写走 wikiService；
  // 研究主题与主题总结取自 wiki 索引（主题 = question 页，主题总结 = output 页）
  listDigests: async () => listDigestEntries(await wikiRoot()),
  readDigest: async date => readDigestText(await wikiRoot(), date),
  writeDigest: async (date, text) => writeDigestFile(await wikiRoot(), date, text),
  readTopicIntro: async () => (await import('./topics/topicIntro')).readTopicIntro(await wikiRoot()),
  listResearchTopics: async () => (await wikiIndexNow()).byType.question.map(page => page.title),
  listTopicSummaries: async () => (await wikiIndexNow()).byType.output.map(page => ({
    title: page.title,
    topics: page.topic ? [parentName(page.topic)].filter(Boolean) : [],
  })),
  // 限时拉新：拉不完就按库里现有的答，别把模型晾在那里等一个慢源
  refreshDueFeeds: async timeoutMs => {
    const { useInboxStore } = await import('../stores/inboxStore');
    await Promise.race([
      useInboxStore.getState().refreshNow(),
      new Promise<void>(resolve => { setTimeout(resolve, timeoutMs); }),
    ]);
  },
  fetchFullContent: async url => (await import('./feed/fetchFullContent')).fetchFullContent(url),
  discoverFeed: async target => (await import('./feed/discoverFeed')).discoverFeed(target),
  followFeed: async (feedUrl, folderId) => {
    const { useInboxStore } = await import('../stores/inboxStore');
    const feed = await useInboxStore.getState().addFeed(feedUrl, folderId ?? null);
    const { total } = await (await import('./feed/feedRepo')).countItemsByFeed(feed.id);
    return { feedId: feed.id, title: feed.title, siteUrl: feed.siteUrl, itemCount: total };
  },
  // 删源连带删条目、已收录的资料不动；走立即删除的 deleteFeed（app 内取消订阅走带撤销窗口的 unsubscribeFeeds）
  unfollowFeed: async feedId => {
    const { useInboxStore } = await import('../stores/inboxStore');
    await useInboxStore.getState().deleteFeed(feedId);
  },
  // 改设置、分类、条目状态：一律走 inboxStore（同 app 里的那几个按钮），侧栏、列表与蓝点跟着变
  updateFeeds: async (feedIds, patch) => {
    const { useInboxStore } = await import('../stores/inboxStore');
    const store = useInboxStore.getState();
    if (patch.paused !== undefined) await store.setFeedsEnabled(feedIds, !patch.paused);
    if (patch.folderId !== undefined) await store.setFeedsFolder(feedIds, patch.folderId);
    const fields = {
      ...(patch.intervalMin !== undefined ? { intervalMin: patch.intervalMin } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
    };
    if (Object.keys(fields).length) for (const feedId of feedIds) await store.updateFeed(feedId, fields);
  },
  createFeedFolder: async name => {
    const { useInboxStore } = await import('../stores/inboxStore');
    const folder = await useInboxStore.getState().createFolder(name);
    return { id: folder.id, name: folder.name, position: folder.sortOrder };
  },
  renameFeedFolder: async (folderId, name) => {
    const { useInboxStore } = await import('../stores/inboxStore');
    await useInboxStore.getState().renameFolder(folderId, name);
  },
  deleteFeedFolder: async folderId => {
    const { useInboxStore } = await import('../stores/inboxStore');
    await useInboxStore.getState().deleteFolder(folderId);
  },
  setFeedItemsStatus: async (itemIds, status) => {
    const { useInboxStore } = await import('../stores/inboxStore');
    await useInboxStore.getState().setItemsStatus(itemIds, status);
    await useInboxStore.getState().refreshUnseenToday();
  },
  listFeedDirectory: async () => {
    const { loadFeedDirectory } = await import('./feed/directory');
    return loadFeedDirectory().categories.flatMap(category =>
      category.feeds.map(feed => ({
        category: category.title,
        title: feed.title,
        url: feed.url,
        desc: feed.desc,
      })));
  },

  // wiki：页面索引已经在内存里（窗口获焦时全量重建），工具只取它的子集；
  // 索引还空着（app 刚起来、还没建过）就先触发一次重建，别让模型拿到一个「知识库是空的」。
  // 主题的资料归属与主题总结的归属是单一归属的派生数（topicStats 那套口径，只看页头，与侧栏、
  // 资料列表同一份），在这里算好再交出去，core 不必自己再解析一遍。
  listWikiPages: async () => {
    const { useWikiIndexStore } = await import('../stores/wikiIndexStore');
    if (useWikiIndexStore.getState().index.byRel.size === 0) {
      await useWikiIndexStore.getState().refresh();
    }
    const index = useWikiIndexStore.getState().index;
    const books = await (await import('./bookService')).getAllBooks();
    const { pageTopicRels, topicMaterialBookIds } = await import('./topics/topicStats');
    const { referencedBookIds } = await import('./wiki/bookReference');
    return [...index.byRel.values()].map(page => {
      // 概念 / 实体属于主题（页头 parent），页头 book_ids 已退役：交出去的书是正文里引用到的那几本
      const knowledge = page.type === 'concept' || page.type === 'entity';
      return {
        rel: page.rel,
        type: page.type,
        title: page.title,
        status: page.status,
        bookId: page.bookId,
        bookIds: knowledge ? referencedBookIds(page.linkNames) : page.bookIds,
        ...(page.type === 'question' ? { materialBookIds: topicMaterialBookIds(page, books) } : {}),
        ...(page.type === 'output' || knowledge
          ? {
            topicNames: pageTopicRels(page, index)
              .map(rel => index.byRel.get(rel)?.title)
              .filter((title): title is string => !!title),
          }
          : {}),
        updatedAt: page.mtimeMs,
      };
    });
  },
  readWikiPage: async rel => (await import('./wiki/wikiService')).readFile(await wikiRoot(), rel),
  // 按路径列文件夹（不只 .md，带大小与修改时间）与替身（索引里的 sourceRefs）：browse_topics 按路径找文件用
  listWikiEntries: async (dirRel, recursive) =>
    (await import('./wiki/wikiService')).listDir(await wikiRoot(), dirRel, recursive),
  listAliases: async () =>
    [...((await wikiIndexNow()).sourceRefs ?? [])].map(([rel, bookId]) => ({ rel, bookId })),
  // 看图与 PDF 按页读：图片交主进程转 JPEG（HEIC 也能转），PDF 的无字页在渲染进程用 pdf.js 画；
  // 文件位置同阅读器（resolveBookPath：落了盘的读 wiki 里那份）
  readImagePreview: async (bookId, maxEdge) => {
    const path = await bookFilePath(bookId);
    return path ? (await import('./sources/fileAccess')).imageForModel(path, maxEdge) : null;
  },
  listBookPages: async bookId => (await import('./contentRawService')).getBookPages(bookId),
  renderPdfPage: async (bookId, page, maxEdge) => {
    const path = await bookFilePath(bookId);
    return path ? (await import('./pdfPageImage')).renderPdfPageImage(path, page, maxEdge) : null;
  },

  // 关系地图：建图的引擎是 app 内那份 relationMap.ts（与地图界面同一份），core 只拿结果算
  // 概览与邻域。索引空着先重建一次，同 listWikiPages 的理由——别让模型拿到一张空图。
  getRelationMap: async () => {
    const { useWikiIndexStore } = await import('../stores/wikiIndexStore');
    if (useWikiIndexStore.getState().index.byRel.size === 0) {
      await useWikiIndexStore.getState().refresh();
    }
    const books = await (await import('./bookService')).getAllBooks();
    const { buildRelationMap } = await import('./wiki/relationMap');
    const graph = buildRelationMap(useWikiIndexStore.getState().index, books);
    return {
      // 节点里的 page / summary / 被引用次数是界面画图用的，工具用不上，不往外带
      nodes: graph.nodes.map(node => ({
        id: node.id,
        type: node.type,
        title: node.title,
        ...(node.bookId ? { bookId: node.bookId } : {}),
        available: node.available,
      })),
      edges: graph.edges.map(edge => ({
        source: edge.source,
        target: edge.target,
        relations: edge.relations,
      })),
    };
  },

  // 主题写入：一律复用 app 内「新建 / 改名 / 改状态 / 删除 / 放进主题」的那几条既有链路，
  // 不为 MCP 另写一套落盘。**绝不调 markUserEdit**（AI 写的靠 reconcile 对账认），
  // 定点改一行的那两件写完直接刷单页索引，不进自动保存那条防抖窗口。
  createTopic: async (name, status, intro) => {
    const root = await wikiRoot();
    const books = await import('./bookService');
    const rel = await (await import('./topics/createTopic'))
      .createTopicFile(root, name, status as QuestionStatus, [], { intro });
    // 表那一侧只为 books.topic_id 的归属服务：已经有同名行就复用，没有才登记一行
    const existing = (await books.getAllTopics()).find(topic => topic.name === name);
    const row = existing ?? await books.createTopic(name).catch(() => null);
    await refreshWiki();
    return { topicId: row?.id ?? null, rel };
  },
  renameTopic: async (topic, newName) => {
    const root = await wikiRoot();
    const { useWikiIndexStore } = await import('../stores/wikiIndexStore');
    const index = useWikiIndexStore.getState().index;
    // 级联改的就是这些反链页，renameTopic 只回新 rel，数目在动手前数
    const backlinks = (index.backlinks.get(topic.rel) ?? []).filter(rel => rel !== topic.rel).length;
    const rel = await (await import('./topics/renameTopic')).renameTopic(root, index, topic.rel, newName);
    if (topic.topicId) {
      await (await import('./bookService')).renameTopic(topic.topicId, newName).catch(() => {
        /* 旧分组表改不动不影响主题本身（身份在文件上） */
      });
    }
    // 固定列表等按 rel 记的状态由 renameTopic 收尾时统一改键（relocate.rekeyRelState）
    await refreshWiki();
    return { rel, backlinks };
  },
  setTopicStatus: async (rel, status) => {
    const root = await wikiRoot();
    const wiki = await import('./wiki/wikiService');
    const { setQuestionStatus } = await import('./wiki/frontmatter');
    const text = await wiki.readFile(root, rel);
    await wiki.writeFile(root, rel, setQuestionStatus(text, status as QuestionStatus));
    // 「主题介绍.md」那一行的状态跟着改
    const { syncTopicIntroStatuses } = await import('./topics/topicIntro');
    const { pageTitleOfRel } = await import('./wiki/wikiLayout');
    await syncTopicIntroStatuses(root, [{ title: pageTitleOfRel(rel), status: status as QuestionStatus }])
      .catch(e => console.warn('[mcpBridge] failed to sync topic intro status, skipped:', rel, e));
    await noteWikiWrite(root, rel);
  },
  deleteTopic: async topic => {
    const root = await wikiRoot();
    const { useWikiIndexStore } = await import('../stores/wikiIndexStore');
    const index = useWikiIndexStore.getState().index;
    const { isFolderTopicRel } = await import('./wiki/wikiLayout');
    // 影响面在动手前数：新布局删整个文件夹（里面的页面全删），存放在里面的资料有别的主题替身的交出去，其余回待整理
    let removedPages: number;
    let booksToInbox = 0;
    let booksHandedOver = 0;
    if (isFolderTopicRel(topic.rel)) {
      const dir = topic.rel.split('/')[0];
      removedPages = [...index.byRel.values()]
        .filter(page => page.rel !== topic.rel && page.rel.startsWith(`${dir}/`) && page.type !== 'question' && page.type !== 'excerpt')
        .length;
      const { refsOfBook } = await import('./sources/bookRefs');
      for (const [bookId, rel] of index.bookLocations ?? []) {
        if (!rel.startsWith(`${dir}/`)) continue;
        if (refsOfBook(index, bookId).some(ref => ref.split('/')[0] !== dir)) booksHandedOver += 1;
        else booksToInbox += 1;
      }
    } else {
      removedPages = (await import('./topics/topicStats')).exclusiveTopicOutputs(index, topic.rel).length;
      const page = index.byRel.get(topic.rel);
      const books = await (await import('./bookService')).getAllBooks();
      booksToInbox = page ? (await import('./topics/topicStats')).exclusiveTopicBookIds(page, index, books).length : 0;
    }
    await (await import('./topics/deleteTopic')).deleteTopicFiles(root, index, topic.rel);
    // 表那一侧走 Rust 的单事务命令：删行 + 里面的资料回未归类（资料本体不动）
    if (topic.topicId) await (await import('./bookService')).deleteTopic(topic.topicId);
    (await import('../stores/topicPinsStore')).useTopicPinsStore.getState().removeRel(root, topic.rel);
    await refreshWiki();
    return { removedPages, booksToInbox, booksHandedOver };
  },

  // 文件写入（manage_files）：一律走 topicFileOps（左栏同一份规则），书库从库里现取，写完刷新文件树与索引
  makeWikiFolder: async (dirRel, name) => {
    const root = await wikiRoot();
    const ops = await import('./topics/topicFileOps');
    const rel = await ops.makeFolder(root, dirRel, name, { exact: true }, { books: await (await import('./bookService')).getAllBooks() });
    await refreshWiki();
    return rel;
  },
  moveWikiEntries: async (entries, targetDir) => {
    const root = await wikiRoot();
    const ops = await import('./topics/topicFileOps');
    const { results } = await ops.moveEntries(root, await wikiIndexNow(), entries, targetDir, { books: await (await import('./bookService')).getAllBooks() });
    await refreshWiki();
    return results;
  },
  renameWikiEntry: async (entry, newName) => {
    const root = await wikiRoot();
    const ops = await import('./topics/topicFileOps');
    const { useWikiStore } = await import('../stores/wikiStore');
    const result = await ops.renameEntry(root, await wikiIndexNow(), entry, newName, {
      // 正开着这一页的编辑器先知道盘上要变了（撞写防护），同 app 内改名
      beforeWrite: async rel => { useWikiStore.getState().noteExternalWrite(rel); },
    }, { books: await (await import('./bookService')).getAllBooks() });
    await refreshWiki();
    return result;
  },
  deleteWikiEntries: async (entries, { withContents }) => {
    const root = await wikiRoot();
    const ops = await import('./topics/topicFileOps');
    // 资料没有别的主题在用就真删（deleteUnusedBooks 默认）：用户点名删的，工具不再弹确认
    const results = await ops.deleteEntries(root, await wikiIndexNow(), entries, { withContents }, { books: await (await import('./bookService')).getAllBooks() });
    await refreshWiki();
    return results.map(({ content: _content, ...rest }) => rest);
  },
  addAliases: async (bookIds, destDir) => {
    const root = await wikiRoot();
    const ops = await import('./topics/topicFileOps');
    const books = await (await import('./bookService')).getAllBooks();
    const out: Array<{ target: string; status: 'created' | 'exists' | 'failed'; rel?: string; reason?: string }> = [];
    for (const bookId of bookIds) {
      try {
        const book = books.find(item => item.id === bookId);
        // i18n-exception: 返回给 Claude 的 MCP 结果
        if (!book) throw new Error(`书库里没有这份资料（${bookId}）`);
        const { rel, created } = await ops.addAlias(root, book, destDir, await wikiIndexNow());
        out.push({ target: bookId, status: created ? 'created' : 'exists', rel });
        if (created) await refreshWiki();
      } catch (e) {
        out.push({ target: bookId, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  },
  removeAliases: async rels => {
    const root = await wikiRoot();
    const ops = await import('./topics/topicFileOps');
    const out: Array<{ target: string; status: 'removed' | 'failed'; reason?: string }> = [];
    for (const rel of rels) {
      try {
        await ops.removeAlias(root, rel);
        out.push({ target: rel, status: 'removed' });
      } catch (e) {
        out.push({ target: rel, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
      }
    }
    await refreshWiki();
    return out;
  },
  // 导入进目标文件夹：网址、本机文件 / 文件夹走导入弹窗那条管线（直接落在 destDir），订阅条目先收录；去重同界面
  importInto: async (sources, destDir) => {
    await wikiRoot();
    const { importIntoFolder } = await import('./chatImportService');
    const outcomes = await importIntoFolder(sources, destDir, {
      saveFeedItem: async itemId => {
        const { useInboxStore } = await import('../stores/inboxStore');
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

  // 页面写入：建页复用 app 内的既有链路（主题里的页面；遗留的内容总结落 sources/ 等迁移转走），正文与页头
  // 由 wikiService.writeFile 落盘（默认 git 提交）。**绝不调 markUserEdit**——建页函数那一步
  // 由 attribution: 'none' 跳过，AI 写的靠 reconcile 对账认。写完刷单页索引并通知编辑器。
  createWikiPage: async ({ kind, title, topic, dir, bookId, body }) => {
    const root = await wikiRoot();
    const taken = await takenPageNames();
    const knowledge = await import('./topics/createKnowledge');
    let rel: string;
    if (kind === 'output') {
      rel = await (await import('./topics/createOutput'))
        .createTopicOutput(root, topic ?? '', taken.rels, { name: title, attribution: 'none', ...(dir ? { dirRel: dir } : {}) });
    } else if (kind === 'source' && (await import('./wiki/wikiLayoutFlag')).isWikiLayoutV2(root)) {
      // 新布局没有 sources/（也不再有迁去 输出/ 的那一步）：直接落成这本书所在主题里的一篇总结，开头一行书引用
      const index = await wikiIndexNow();
      const topicRel = (await import('./wiki/topicBookIndex')).buildBookTopicIndex(index).get(bookId ?? '')?.[0];
      const book = (await (await import('./bookService')).getAllBooks()).find(item => item.id === bookId);
      const { bookCitationRaw } = await import('./wiki/bookReference');
      rel = await (await import('./topics/createOutput')).createTopicOutput(
        root, (topicRel ? index.byRel.get(topicRel)?.title : '') ?? '', taken.rels,
        { name: (await import('./sources/sourceFiles')).safeFileName(title || book?.title || ''), body: bookId ? `${bookCitationRaw(bookId)}\n` : '', attribution: 'none' },
      );
    } else {
      const book = (await (await import('./bookService')).getAllBooks()).find(item => item.id === bookId);
      rel = await knowledge.createLegacySourcePage(root, {
        bookId: bookId ?? '',
        bookTitle: book?.title ?? knowledge.untitledBookPageName(),
        takenTitles: taken.titles,
        attribution: 'none',
      });
    }
    await fillNewPage(root, rel, body);
    // 新文件进不了单页增量（索引里还没有它），走一次全量重建，同 app 内新建页面那几个入口
    await refreshWiki();
    return { rel, title: pageTitleOf(rel) };
  },
  writeWikiPage: async (rel, content) => {
    const root = await wikiRoot();
    await (await import('./wiki/wikiService')).writeFile(root, rel, content);
    await noteWikiWrite(root, rel);
  },
  reportResult: async reply => {
    await invoke('mcp_tool_result', {
      id: reply.id,
      ok: reply.ok,
      result: reply.result ?? null,
      error: reply.error ?? null,
    });
  },
};

// ── 分发与回传 ─────────────────────────────────────────────────────────────

export async function executeMcpTool(
  tool: string,
  args: Record<string, unknown>,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<unknown> {
  // 对外七件（批 5 起全部接上真实现）；写速递是 edit_page 的 create、kind=速递，同一份 deps 交给 core。
  // get_app_context 不走 deps：现场是界面状态，由 appContextService 现取（工具面 V3 批 2c）
  switch (tool) {
    case 'check_feeds': return checkFeeds(args, deps);
    case 'manage_feeds': return manageFeeds(args, deps);
    case 'browse_topics': return browseTopics(args, deps);
    case 'manage_topics': return manageTopics(args, deps);
    case 'manage_files': return manageFiles(args, deps);
    case 'edit_page': return editPage(args, deps);
    case 'transcribe_media': return transcribeMedia(args, deps);
    // full: true 只有内置助手的位置行带（要选中文字全文）；外部 Claude 不传，照旧截到 2000 字
    case 'get_app_context': return captureAppContext(new Date(), { fullSelection: args.full === true });
    default:
      // i18n-exception: 返回给 Claude 的 MCP 结果
      throw new McpToolError(`未知工具「${tool}」，可用工具：${MCP_TOOLS.join(' / ')}。`);
  }
}

/**
 * tools/list 的应答：按当前界面语言给中文或英文版工具说明。与 packages/mcp 的 listTools 同一口径
 * （都取 core 的 toolDefs），云端中转列工具时走这里。
 */
export async function listMcpTools(
  deps: Pick<McpToolDeps, 'uiLanguage'> = productionMcpToolDeps,
): Promise<{ tools: McpToolDefOut[] }> {
  return { tools: toolDefs(await deps.uiLanguage()) };
}

interface McpToolCall {
  id: number;
  /** MCP 方法：本地端口只发 tools/call；云端中转还会发 tools/list（不带 tool） */
  method: 'tools/call' | 'tools/list';
  tool: string;
  args: Record<string, unknown>;
}

/** 事件 payload 形状校验：id 必须有；tools/call 还必须有 tool，args 不是对象按空对象处理 */
function normalizeCall(raw: unknown): McpToolCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;
  const id = typeof payload.id === 'number' ? payload.id : Number.NaN;
  if (!Number.isFinite(id)) return null;
  if (payload.method === 'tools/list') return { id, method: 'tools/list', tool: '', args: {} };
  const tool = asString(payload.tool).trim();
  if (!tool) return null;
  const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
    ? payload.args as Record<string, unknown>
    : {};
  return { id, method: 'tools/call', tool, args };
}

/**
 * 执行一次工具调用（或列一次工具）并把结局回传 Rust。任何异常都翻成 ok:false 的回执——
 * 不回执那一侧只能干等到超时，用户看到的是「Claude 卡住了」。
 * 本地端口（.mcpb 薄桥）与云端中转来的调用走同一条路，Rust 那边各自把回执包成自己的应答。
 */
export async function handleMcpToolCall(
  raw: unknown,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<void> {
  const call = normalizeCall(raw);
  if (!call) {
    console.warn('[mcp] Invalid call payload (missing id or tool); ignored:', raw);
    return;
  }
  let reply: McpToolReply;
  try {
    const result = call.method === 'tools/list'
      ? await listMcpTools(deps)
      : await executeMcpTool(call.tool, call.args, deps);
    reply = { id: call.id, ok: true, result };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn(`[mcp] ${call.method === 'tools/list' ? 'tools/list' : `Tool "${call.tool}"`} failed:`, e);
    reply = { id: call.id, ok: false, error: message };
  }
  try {
    await deps.reportResult(reply);
  } catch (e) {
    console.error('[mcp] Failed to send reply:', e);
  }
}

// 模块级防重：App 挂载/热更新可能多跑一次 init，监听只该注册一次
let listenerStarted = false;

/** 注册 MCP 工具调用监听（App 启动处调一次） */
export function initMcpBridgeListener(): void {
  if (listenerStarted || !isTauri()) return;
  listenerStarted = true;
  void listen<unknown>('mcp-tool-call', event => {
    void handleMcpToolCall(event.payload);
  }).catch(err => {
    listenerStarted = false;
    console.warn('[mcp] Failed to register listener:', err);
  });
}
