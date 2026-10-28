/**
 * 主题工作区「资料」标签的哨兵 rel：不是 wiki 页，标签里装的是本主题范围的资料表格（TopicMaterialsTable）。
 * 一个主题至多开一个——再从首页卡片点「查看全部」只换筛选、切过去。
 */

export const MATERIALS_TAB_REL = 'materials:';

export function isMaterialsTabRel(rel: string): boolean {
  return rel === MATERIALS_TAB_REL;
}
