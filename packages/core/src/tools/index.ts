/**
 * tools —— MCP 工具的唯一定义处：schema + 描述 + 纯函数实现，**不带 MCP/DSH 痕迹**。
 *
 * 桌面 app（src/services/mcpBridgeService.ts）与无头 MCP（packages/mcp）各自只提供取数
 * 依赖（McpToolDeps）与几行胶水，工具语义只在这里写一遍。
 */
export * from './types.js';
export * from './defs.js';
export * from './args.js';
export * from './matchBooks.js';
export * from './indexState.js';
export { hitToSearchResult, type SearchHitLike, type McpSearchResultWithBook } from './hitToSearchResult.js';
export { browseLibrary } from './browseLibrary.js';
export { searchLibrary } from './searchLibrary.js';
export { readSourceContext } from './readSourceContext.js';
export { readExcerpts, resolveBookProject, docPlainText } from './readExcerpts.js';
export { readOutline, countOutline } from './readOutline.js';
export { reviseOutline } from './reviseOutline.js';
export { inspectCanvasPresentation } from './inspectCanvasPresentation.js';
export { presentOutline } from './presentOutline.js';
