/**
 * outline/projectionHook.ts — 大纲改动后的画布投影钩子。
 *
 * 大纲是唯一事实，画布只是它的投影：一级议题 → 分区（canvas_regions），二级观点 → 卡片
 * （canvas_cards + slots_json）。写大纲的地方（目前只有 revise_outline）写完调这里一次，
 * 由它对账式地把画布补齐并让画布 store 当帧重渲。
 *
 * 批 2 只立这个桩：接口先定下来，写路径就不必等投影器齐活；投影器本体是批 3 的活。
 */

/** 把某个主题的大纲投影到画布。批 3 前是 no-op——大纲写入本身已经生效，只是画布还没跟上。 */
export async function projectOutline(topicId: string): Promise<void> {
  // TODO(批 3)：接 outline/projector.ts —— issue↔region 对账（按 attrs.template 选模板、
  // 新分区放最右、已有分区位置不动）、claim↔card 生成 doc_json 与归槽，写完通知画布 store。
  void topicId;
}
