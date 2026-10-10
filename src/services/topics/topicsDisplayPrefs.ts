/**
 * topicsDisplayPrefs — 主题首页「显示」面板的偏好：布局（文件夹 / 列表 / 看板）、分组（按状态 / 不分组）、
 * 排序（最近编辑 / 名称）、各状态组的收起。看板固定按状态分列，不看分组偏好，排序决定列内顺序。
 *
 * 单机偏好，不分 wiki 根，落 localStorage `wenji.topicsDisplay`（口径同 topicPinsStore：读写全兜底，
 * 解析失败或字段不认识就退回默认值，丢了只是回到默认显示）。地图开关不在这里，进出地图不记。
 * 收起状态各布局共用：文件夹里收起的组，切到列表也是收起的，在看板里是收起的竖条。
 */
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';

export const TOPICS_DISPLAY_KEY = 'wenji.topicsDisplay';

export type TopicsLayout = 'folder' | 'list' | 'board';
export type TopicsGroup = 'status' | 'none';
export type TopicsSort = 'recent' | 'name';

export interface TopicsDisplayPrefs {
  layout: TopicsLayout;
  group: TopicsGroup;
  sort: TopicsSort;
  collapsed: Partial<Record<QuestionStatus, boolean>>;
}

const LAYOUTS: readonly TopicsLayout[] = ['folder', 'list', 'board'];
const GROUPS: readonly TopicsGroup[] = ['status', 'none'];
const SORTS: readonly TopicsSort[] = ['recent', 'name'];
// i18n-exception: 主题状态是落盘的 frontmatter 值，这里只做偏好的键
const STATUSES: readonly QuestionStatus[] = ['未解答', '部分回答', '已回答'];

/** 默认：文件夹、按状态分组、最近编辑在前、阶段完成收起 */
export function defaultTopicsDisplay(): TopicsDisplayPrefs {
  // i18n-exception: 状态值做键
  return { layout: 'folder', group: 'status', sort: 'recent', collapsed: { 已回答: true } };
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function readTopicsDisplay(): TopicsDisplayPrefs {
  const fallback = defaultTopicsDisplay();
  try {
    const raw = localStorage.getItem(TOPICS_DISPLAY_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const record = parsed as Record<string, unknown>;
    let collapsed = fallback.collapsed;
    if (record.collapsed && typeof record.collapsed === 'object' && !Array.isArray(record.collapsed)) {
      collapsed = {};
      for (const [status, folded] of Object.entries(record.collapsed)) {
        if (STATUSES.includes(status as QuestionStatus) && typeof folded === 'boolean') collapsed[status as QuestionStatus] = folded;
      }
    }
    return {
      layout: pick(record.layout, LAYOUTS, fallback.layout),
      group: pick(record.group, GROUPS, fallback.group),
      sort: pick(record.sort, SORTS, fallback.sort),
      collapsed,
    };
  } catch {
    return fallback;
  }
}

export function writeTopicsDisplay(prefs: TopicsDisplayPrefs) {
  try {
    localStorage.setItem(TOPICS_DISPLAY_KEY, JSON.stringify(prefs));
  } catch {
    // 写不进去（隐私模式、配额满）就只记这一程
  }
}

/** 主题排序：最近编辑 = mtimeMs 倒序（取不到时间的垫底）；名称 = 中文排序规则 */
export function compareTopics(sort: TopicsSort): (a: WikiPage, b: WikiPage) => number {
  return sort === 'name'
    ? (a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN')
    : (a, b) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity);
}
