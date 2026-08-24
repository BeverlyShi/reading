/**
 * outline/projectionHook.ts — 大纲改动后的画布投影钩子。
 *
 * 大纲是唯一事实，画布只是它的投影：一级议题 → 分区（canvas_regions），二级观点 → 卡片
 * （canvas_cards + slots_json）。写大纲的地方（目前只有 revise_outline）写完调这里一次，
 * 由它对账式地把画布补齐并让画布 store 当帧重渲。
 *
 * 这一层只剩「谁来调」这一件事，对账本体在 projector.ts；投影器动态 import——它牵着画布的
 * 两个 store 与模板引擎，MCP 那条链路不该在加载阶段就把它们一起拖起来（同 mcpBridgeService
 * 生产依赖的口径）。
 */

/** 把某个主题的大纲投影到画布。抛错由调用方翻成「内容已保存、画布没跟上」的提示。 */
export async function projectOutline(topicId: string): Promise<void> {
  await (await import('./projector')).projectOutline(topicId);
}
