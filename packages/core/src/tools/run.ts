/**
 * 按工具名分发到工具语义层（知识库服务的 tools.call 用它；测试也直接调它，桩掉依赖）。
 * get_app_context 不走依赖：现场是界面状态，由调用方给（服务反问界面，没开就回「app 没开」）。
 */
import { browseTopics } from './browseTopics.js';
import { checkFeeds } from './checkFeeds.js';
import { MCP_TOOLS } from './defs.js';
import { editPage } from './editPage.js';
import { manageFeeds } from './manageFeeds.js';
import { manageFiles } from './manageFiles.js';
import { manageTopics } from './manageTopics.js';
import { transcribeMedia } from './transcribeMedia.js';
import { McpToolError, type McpToolDeps } from './types.js';

export function runMcpTool(
  name: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  appContext: (args: Record<string, unknown>) => Promise<unknown> = async () => {
    throw new McpToolError('现场要 app 在跑。');
  },
): Promise<unknown> {
  switch (name) {
    case 'check_feeds': return checkFeeds(args, deps);
    case 'manage_feeds': return manageFeeds(args, deps);
    case 'browse_topics': return browseTopics(args, deps);
    case 'manage_topics': return manageTopics(args, deps);
    case 'manage_files': return manageFiles(args, deps);
    case 'edit_page': return editPage(args, deps);
    case 'transcribe_media': return transcribeMedia(args, deps);
    case 'get_app_context': return appContext(args);
    default:
      // i18n-exception: 返回给 Claude 的 MCP 结果
      return Promise.reject(new McpToolError(`未知工具「${name}」，可用工具：${MCP_TOOLS.join(' / ')}。`));
  }
}
