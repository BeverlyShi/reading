import { asString } from './args.js';
import { requireTopicName } from './readOutline.js';
import { McpToolError, type McpToolDeps } from './types.js';

/** 读取最新画布状态与动态 Catalog；主题和大纲前提在工具边界统一校验。 */
export async function inspectCanvasPresentation(
  args: Record<string, unknown>,
  deps: McpToolDeps,
) {
  const topicId = asString(args.topic_id ?? args.topicId).trim();
  if (!topicId) {
    throw new McpToolError('缺少 topic_id 参数：原样抄自 browse_library 或 read_outline，不能传 book_id。');
  }
  await requireTopicName(deps, topicId);
  const outline = await deps.readOutline(topicId);
  if (!outline.latestVersion || outline.snapshot.nodes.length === 0) {
    throw new McpToolError('这个主题还没有大纲。请先用 revise_outline 创建大纲，再检查画布呈现。');
  }
  try {
    return await deps.inspectCanvasPresentation(topicId);
  } catch (error) {
    throw new McpToolError(
      `读取画布呈现状态失败，不能把它猜成空画布：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
