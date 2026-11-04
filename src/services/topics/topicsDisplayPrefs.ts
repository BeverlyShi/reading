/**
 * topicsDisplayPrefs — 主题首页的显示偏好：状态筛选（可多选，空 = 全部）与排序（最近编辑 / 名称）。
 * 2026-10-22 起首页只留文件夹布局、不再按状态分组（列表 / 看板 / 分组条退役）；
 * 2026-11-04 起状态筛选从页头下一排分段切换收进工具行的「状态」下拉，可多选，存 `statuses`。
 *
 * 单机偏好，不分 wiki 根，落 localStorage `wenji.topicsDisplay`（口径同 topicPinsStore：读写全兜底，
 * 解析失败或字段不认识就退回默认值，丢了只是回到默认显示）。老版本存的 layout / group / collapsed 读到直接忽略；
 * 老版本单选的 `filter`（'all' 或某个状态）读到时换成 `statuses`。
 * 地图开关不在这里，进出地图不记。
 */
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';

export const TOPICS_DISPLAY_KEY = 'wenji.topicsDisplay';

export type TopicsSort = 'recent' | 'name';

export interface TopicsDisplayPrefs {
  /** 只看这些状态；空 = 全部（三个全勾也收成空） */
  statuses: QuestionStatus[];
  sort: TopicsSort;
}

// i18n-exception: 主题状态是落盘的 frontmatter 值，这里只做偏好的键
const STATUSES: readonly QuestionStatus[] = ['部分回答', '未解答', '已回答'];
const SORTS: readonly TopicsSort[] = ['recent', 'name'];

/** 默认：全部、最近编辑在前 */
export function defaultTopicsDisplay(): TopicsDisplayPrefs {
  return { statuses: [], sort: 'recent' };
}

/** 规整状态筛选：去掉不认识的、去重、按固定顺序排；全选等于不筛，收成空 */
export function normalizeStatuses(value: readonly unknown[]): QuestionStatus[] {
  const picked = STATUSES.filter(status => value.includes(status));
  return picked.length === STATUSES.length ? [] : picked;
}

/** 主题是否落在当前状态筛选里（缺省状态按待研究算） */
export function matchesStatuses(statuses: readonly QuestionStatus[], status: QuestionStatus | undefined): boolean {
  // i18n-exception: 缺省状态是落盘的 frontmatter 值
  return statuses.length === 0 || statuses.includes(status ?? '未解答');
}

function readStatuses(record: Record<string, unknown>): QuestionStatus[] {
  if (Array.isArray(record.statuses)) return normalizeStatuses(record.statuses);
  // 老版本单选
  return typeof record.filter === 'string' ? normalizeStatuses([record.filter]) : [];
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
      statuses: readStatuses(record),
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
