import type { PresentationInspection } from '../presentation/index.js';
import { asString } from './args.js';
import { requireTopicName } from './readOutline.js';
import { McpToolError, type McpToolDeps } from './types.js';

/** 无大纲时多带两个顶层字段，其余与 PresentationInspection 完全一致。 */
export interface CanvasPresentationInspectionResult extends PresentationInspection {
  outline_missing?: true;
  note?: string;
}

const OUTLINE_MISSING_NOTE = '该主题尚无语义大纲。画布上的现有内容（如有）均为用户自由内容；'
  + '要往画布铺大纲，需先用 revise_outline 创建大纲。';

/** 读取最新画布状态与动态 Catalog；读呈现层不被语义层挡路，无大纲只加标记不报错。 */
export async function inspectCanvasPresentation(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<CanvasPresentationInspectionResult> {
  const topicId = asString(args.topic_id ?? args.topicId).trim();
  if (!topicId) {
    throw new McpToolError('缺少 topic_id 参数：原样抄自 browse_library 或 read_outline，不能传 book_id。');
  }
  await requireTopicName(deps, topicId);
  const outline = await deps.readOutline(topicId);
  const outlineMissing = !outline.latestVersion || outline.snapshot.nodes.length === 0;
  let inspection;
  try {
    inspection = await deps.inspectCanvasPresentation(topicId);
  } catch (error) {
    throw new McpToolError(
      `读取画布呈现状态失败，不能把它猜成空画布：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return outlineMissing
    ? { ...inspection, outline_missing: true as const, note: OUTLINE_MISSING_NOTE }
    : inspection;
}
