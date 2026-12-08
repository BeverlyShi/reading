/**
 * tools/appContext.ts — get_app_context 的返回结构与两侧共用的小件（工具面 V3 批 2c）。
 *
 * 这件工具回答「用户此刻在 app 里看着什么」：哪一屏、哪个主题、哪篇资料 / 哪一页、选中了什么文字。
 * 现场只有 app 侧知道（读的是 React 界面状态），组装函数在 app 的 src/services/appContextService.ts；
 * core 只放两边都要的东西：返回结构的类型、选中文字的截断、页面类型的对外说法，以及无头侧
 * （app 没开）那份「没有现场」的答案。
 *
 * 字段拿不准就省略，不乱填：模型拿到一个错的 book 会去读错的资料，比没有更糟。
 * captured_at 必带——用户在手机 / 网页上聊时，app 里的现场可能是几小时前留下的。
 */

import { PAGE_TYPE_LABEL, bookShortId } from './browseTopics.js';
import { pick, type Bilingual } from './lang.js';
import type { McpUiLanguage, McpWikiPageType } from './types.js';

/** 用户当前停在哪一屏（app 侧按导航状态映射，映射不出来的落 'other'） */
export type AppContextView =
  | 'home'
  | 'topic'
  | 'materials'
  | 'reader'
  | 'feeds'
  | 'digest'
  | 'feed_item'
  | 'feed_manager'
  | 'map'
  | 'document'
  | 'other';

/** 开着的一个应用：内置助手的位置行据此提示「先 tool_search 加载这些工具」 */
export interface AppContextApp {
  id: string;
  name: string;
  /** 一句话介绍 */
  summary: string;
  /** 这个应用的工具名 */
  tools: string[];
}

/** get_app_context 的返回：app 侧与无头侧同一个形状，无头侧只有前两项与 note */
export interface AppContext {
  app_running: boolean;
  /** 采集时间（ISO） */
  captured_at: string;
  ui_language?: McpUiLanguage;
  view?: AppContextView;
  /** 当前主题名 */
  topic?: string;
  /** 当前主题的文件夹（wiki 里的相对路径）；老布局没有主题文件夹时省略 */
  topic_folder?: string;
  /** 当前主题的一句话简介（主题介绍.md 里这个主题那一行的第一句）；没写简介就省略 */
  topic_intro?: string;
  /** 当前页面（wiki 页 / 文档）：kind 用 browse_topics 的那套类型说法，path 可原样填回 browse_topics 的 read（path） */
  page?: { title: string; kind: string; path: string };
  /** 当前资料：path 可原样填回 browse_topics 的 read（path），short_id 填回 title；没落盘的资料没有 path */
  /** excerpts：这份原文的摘录页（用户的高亮和笔记）在 wiki 里的路径，有这一页才带 */
  book?: { title: string; short_id: string; path?: string; excerpts?: string };
  /** 当前订阅条目：short_id 可原样填回 check_feeds 的 read */
  feed_item?: { title: string; short_id: string };
  /** 正在看的速递是哪一天（YYYY-MM-DD）：可原样填回 check_feeds read 的 digest */
  digest?: string;
  /** 选中文字，≤ SELECTION_MAX 字，超出截断并在末尾加「…」；调用时带 `{ full: true }`（内置助手）给全文 */
  selection?: string;
  open_tabs?: { title: string; kind: string }[];
  /** 开着的应用（应用系统还没做，现在不给） */
  apps?: AppContextApp[];
  /** 给模型的一句提示 */
  note?: string;
}

/** 选中文字的上限：再长就是整篇了，整篇该用 browse_topics 的 read 去读 */
export const SELECTION_MAX = 2000;

/**
 * 选中文字截断：首尾空白去掉，空的返回 undefined（字段省略）；超过上限截到 SELECTION_MAX 字并补「…」。
 * 按码点截，不把一个表情 / 生僻字劈成半个。
 */
export function clipSelection(text: string | null | undefined): string | undefined {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return undefined;
  const chars = Array.from(trimmed);
  if (chars.length <= SELECTION_MAX) return trimmed;
  return `${chars.slice(0, SELECTION_MAX).join('')}…`;
}

/** 资料在 open_tabs 里的类型说法（与 browse_topics 的 kind 枚举同一个词） */
export const BOOK_KIND_LABEL = '资料';

/** wiki 页面类型 → 对外说法（同 browse_topics 的术语表）；表外的类型返回 undefined，由调用方省略 */
export function appContextPageKind(type: string): string | undefined {
  return (PAGE_TYPE_LABEL as Record<string, string>)[type as McpWikiPageType];
}

export const APP_NOT_RUNNING_NOTE: Bilingual = {
  zh: 'app 没开，没有现场；用户说的「这个」「当前」要问清楚',
  en: 'The app is not open, so there is no current context; if the user says "this" or "the current one", ask what they mean',
};

/** 当前资料那一项：有落盘位置就带上 path */
export function appContextBook(id: string, book: { title: string; relPath?: string | null }): NonNullable<AppContext['book']> {
  return { title: book.title, short_id: bookShortId(id), ...(book.relPath ? { path: book.relPath } : {}) };
}

/** 无头侧（app 没开）的答案：只有 app_running: false、采集时间与一句提示 */
export function headlessAppContext(lang: McpUiLanguage, now: Date = new Date()): AppContext {
  return {
    app_running: false,
    captured_at: now.toISOString(),
    note: pick(lang, APP_NOT_RUNNING_NOTE),
  };
}
