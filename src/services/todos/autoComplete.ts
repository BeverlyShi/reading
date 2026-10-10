/**
 * autoComplete — 待办随主题自动完成的跳变判定（工作台首页 · 批 2）。
 *
 * 只看「跳变」：上一轮索引里某主题不是「已回答」（界面叫阶段完成），这一轮是了，才算一次。
 * 所以手动取消勾选不会被再勾回去（主题状态没再跳）、主题改回别的状态也不撤销（只认往「已回答」跳）。
 *
 * 基线 = 上一轮每个主题的状态，按根记。第一次见到某个根的索引只记基线不动作（app 关着时外部改的不补）；
 * 换根重来。上一轮没有的 rel 不算跳变——主题改名在索引里是「旧 rel 消失、新 rel 出现」，新 rel 没有上一轮，
 * 不会被误判；某页这一轮读失败暂时缺席、下一轮回来，同理只当新页记基线。
 */

import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

// i18n-exception: 主题状态是落盘的 frontmatter 值
export const STAGE_DONE_STATUS: QuestionStatus = '已回答';

export interface StatusBaseline {
  root: string;
  /** 主题 rel → 上一轮的状态 */
  statuses: Map<string, QuestionStatus>;
}

/** 拿这一轮的索引比上一轮的基线：返回新基线与刚跳到「已回答」的主题 */
export function detectStageDone(
  prev: StatusBaseline | null,
  root: string,
  index: WikiIndex,
): { baseline: StatusBaseline; jumped: WikiPage[] } {
  const statuses = new Map(index.byType.question.map(page => [page.rel, page.status] as const));
  const baseline = { root, statuses };
  if (!prev || prev.root !== root) return { baseline, jumped: [] };
  const jumped = index.byType.question.filter(page => {
    const before = prev.statuses.get(page.rel);
    return before !== undefined && before !== STAGE_DONE_STATUS && page.status === STAGE_DONE_STATUS;
  });
  return { baseline, jumped };
}
