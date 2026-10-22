/**
 * topicsDisplayPrefs — 主题首页的显示偏好：状态筛选（全部 / 研究中 / 待研究 / 阶段完成）与排序（最近编辑 / 名称）。
 * 2026-10-22 起首页只留文件夹布局、不再按状态分组（列表 / 看板 / 分组条退役），状态改成页头下一排筛选。
 *
 * 单机偏好，不分 wiki 根，落 localStorage `wenji.topicsDisplay`（口径同 topicPinsStore：读写全兜底，
 * 解析失败或字段不认识就退回默认值，丢了只是回到默认显示）。老版本存的 layout / group / collapsed 读到直接忽略。
 * 地图开关不在这里，进出地图不记。
 */
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';

export const TOPICS_DISPLAY_KEY = 'wenji.topicsDisplay';

export type TopicsFilter = 'all' | QuestionStatus;
export type TopicsSort = 'recent' | 'name';

export interface TopicsDisplayPrefs {
  filter: TopicsFilter;
  sort: TopicsSort;
}

// i18n-exception: 主题状态是落盘的 frontmatter 值，这里只做偏好的键
const FILTERS: readonly TopicsFilter[] = ['all', '未解答', '部分回答', '已回答'];
const SORTS: readonly TopicsSort[] = ['recent', 'name'];

/** 默认：全部、最近编辑在前 */
export function defaultTopicsDisplay(): TopicsDisplayPrefs {
  return { filter: 'all', sort: 'recent' };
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
    return {
      filter: pick(record.filter, FILTERS, fallback.filter),
      sort: pick(record.sort, SORTS, fallback.sort),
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
