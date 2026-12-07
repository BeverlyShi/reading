/**
 * tools —— MCP 工具的唯一定义处：schema + 描述 + 纯函数实现，**不带 MCP/DSH 痕迹**。
 *
 * 桌面 app 的知识库服务（core/service/node/toolHandlers.ts）与无头 MCP（packages/mcp）各自只提供取数
 * 依赖（McpToolDeps）与几行胶水，工具语义只在这里写一遍。
 */
export * from './types.js';
export * from './toolImages.js';
export * from './lang.js';
export * from './defs.js';
export * from './args.js';
export * from './pending.js';
export * from './serviceRoute.js';
export { runMcpTool } from './run.js';
export * from './fuzzy.js';
export { pickNamed, firstSentence, localMinute, type CandidateFacts, type PickSpec } from './pickNamed.js';
export * from './format.js';
export * from './truncate.js';
export * from './plainText.js';
export * from './matchBooks.js';
export * from './indexState.js';
export { hitToSearchResult, type SearchHitLike, type McpSearchResultWithBook } from './hitToSearchResult.js';
export { browseLibrary } from './browseLibrary.js';
export { browseTopics, bookShortId, parseTerms, matchText, wikiBody, stripBlockIds } from './browseTopics.js';
export {
  checkFeeds, parsePeriod, feedItemShortId, feedCategories, UNCATEGORIZED, type PeriodRange, type FeedCategory,
} from './checkFeeds.js';
export { writeFeedDigest, checkDigestFile } from './writeFeedDigest.js';
export { checkWikiFile, wikiFileKind, type WikiFileCheck } from './fileCheck.js';
export {
  DIGEST_DIR, digestRel, isDigestDate, digestDateArg, localDate, parseDigestFile, serializeDigest,
  previousDigest, resolveDigestWindow, windowItems, loadDigestWindow, digestOutline, parentTopicsOf,
  DIGEST_WORDING, windowPeriod, windowIsEmpty, type DigestWindow, type DigestWording,
} from './digest.js';
export { checkDigest, feedRefsOf, type DigestCheckContext } from './digestRules.js';
export { manageFeeds, markFeedItems } from './manageFeeds.js';
export { manageTopics } from './manageTopics.js';
export { manageFiles } from './manageFiles.js';
export { transcribeMedia, bookByPath } from './transcribeMedia.js';
export {
  TRANSCRIPT_STATUS_LABEL, transcriptStatus, withTranscribeStates, transcriptPendingNote, formatClock,
  formatTranscriptLines, formatTranscript, transcriptDurationMs, transcriptSegmentsFromDb, bookRawTextFromDb,
  type TranscriptStatus,
} from './transcript.js';
export {
  editPage, checkPageMarkdown, isDigestKind, splitPage, wikiLinks, blockIdsOf, hasFrontmatterBlock, countOccurrences,
} from './editPage.js';
export {
  topicMap, describeRelation, hopsArg, RELATION_MAP_APP_REQUIRED, RELATION_MAP_APP_REQUIRED_TEXT,
} from './topicMap.js';
export {
  clipSelection, headlessAppContext, appContextPageKind, appContextBook, SELECTION_MAX, BOOK_KIND_LABEL, APP_NOT_RUNNING_NOTE,
  type AppContext, type AppContextView,
} from './appContext.js';
export {
  resolveEntry, normalizePath, INBOX_DIR, TOPIC_FILE, SOURCE_REF_TYPE, SOURCE_REF_FILE_SUFFIX,
  type EntryKind, type ResolvedEntry, type EntrySources,
} from './resolveEntry.js';
export { searchLibrary } from './searchLibrary.js';
export { readSourceContext } from './readSourceContext.js';
