/**
 * userContext.ts — 每轮发问前附一行「用户在哪」（内置助手没有 get_app_context，靠这一行知道现场）。
 *
 * 写明仅供参考，因为助手是全局的，用户问的不一定和当前页面有关。内容：在哪一屏；当前主题（文件夹路径、一句话简介）；
 * 页面 / 资料的标题和路径（助手直接 read）、资料的摘录页（高亮和笔记）路径；别的开着的标签；订阅文章标题和短 ID；速递日期；选中文字（2000 字以内原样放，
 * 再长存成工作区 tmp/ 下的临时文件，这行只给路径）；开着的应用和它的工具名（要先 tool_search 加载）。
 * app 没开、取不到、超时都不加，不拖慢发问。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AppContext } from '@reading/core/tools';
import type { DispatchPorts } from '@reading/mcp/dispatch';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

import type { Lang } from '../prompt.js';

export const USER_CONTEXT_TYPE = 'wenji_user_context';

/** 取现场最多等这么久 */
const FETCH_TIMEOUT_MS = 2000;
/** 选中文字这么多字以内原样放进位置行，再长存临时文件 */
export const SELECTION_INLINE_MAX = 2000;

export type UserContextSource = () => Promise<Partial<AppContext> | null>;

export interface FormatOptions {
  /** 选中文字太长时存成文件，返回绝对路径；没给就截到 SELECTION_INLINE_MAX 字 */
  saveSelection?: (text: string) => string | null;
}

const VIEW_LABEL: Record<Lang, Record<string, string>> = {
  zh: {
    home: '概览', topic: '主题页', materials: '资料', reader: '阅读器', feeds: '订阅', digest: '速递', feed_item: '订阅文章',
    feed_manager: '管理订阅', map: '地图', document: '文档', other: '其他页面',
  },
  en: {
    home: 'Overview', topic: 'Topic page', materials: 'Materials', reader: 'Reader', feeds: 'Feeds', digest: 'Briefing', feed_item: 'Feed article',
    feed_manager: 'Feed manager', map: 'Map', document: 'Document', other: 'another page',
  },
};

function selectionPart(raw: string, lang: Lang, opts: FormatOptions): string | null {
  const text = raw.trim();
  if (!text) return null;
  const en = lang === 'en';
  const chars = Array.from(text);
  if (chars.length <= SELECTION_INLINE_MAX) return en ? `selected: "${text}"` : `选中了：「${text}」`;
  const path = opts.saveSelection?.(text);
  if (path) {
    return en
      ? `selected a long passage (${chars.length} characters); the full text is in ${path}, read it with read`
      : `选中了一大段（${chars.length} 字），全文在 ${path}，用 read 读`;
  }
  const clipped = `${chars.slice(0, SELECTION_INLINE_MAX).join('')}…`;
  return en ? `selected: "${clipped}"` : `选中了：「${clipped}」`;
}

/** 位置行里最多列这么多个别的标签 */
export const OPEN_TABS_MAX = 6;

/** 开着的标签里除了眼前这一页 / 这本之外的（按标题去掉当前那个） */
function otherTabs(ctx: Partial<AppContext>): { title: string; kind: string }[] {
  const current = new Set([ctx.page?.title, ctx.book?.title].filter((t): t is string => !!t));
  return (ctx.open_tabs ?? []).filter(t => t.title && !current.has(t.title));
}

/** 现场 → 一行字；没有现场返回 null */
export function formatUserContext(ctx: Partial<AppContext> | null | undefined, lang: Lang, opts: FormatOptions = {}): string | null {
  if (!ctx || ctx.app_running === false) return null;
  const en = lang === 'en';
  const parts: string[] = [];
  // 订阅文章那一屏有标题时只说一次「订阅文章「…」」，不再先报一遍屏名
  if (ctx.view && !(ctx.view === 'feed_item' && ctx.feed_item)) parts.push(VIEW_LABEL[lang][ctx.view] ?? ctx.view);
  if (ctx.topic) {
    const extra = [
      ctx.topic_folder ? (en ? `folder ${ctx.topic_folder}/` : `文件夹 ${ctx.topic_folder}/`) : null,
      ctx.topic_intro ? (en ? `about: ${ctx.topic_intro}` : `简介：${ctx.topic_intro}`) : null,
    ].filter(Boolean);
    const tail = extra.length ? (en ? ` (${extra.join('; ')})` : `（${extra.join('；')}）`) : '';
    parts.push(en ? `Topic "${ctx.topic}"${tail}` : `主题「${ctx.topic}」${tail}`);
  }
  if (ctx.page) parts.push(en ? `page "${ctx.page.title}" (${ctx.page.kind}, ${ctx.page.path})` : `页面「${ctx.page.title}」（${ctx.page.kind}，${ctx.page.path}）`);
  if (ctx.book) {
    const where = ctx.book.path ?? (en ? `short ID ${ctx.book.short_id}` : `短 ID ${ctx.book.short_id}`);
    const notes = ctx.book.excerpts
      ? (en ? `; the user's highlights and notes are in ${ctx.book.excerpts}` : `；用户的高亮和笔记在 ${ctx.book.excerpts}`)
      : '';
    parts.push(en ? `reading "${ctx.book.title}" (${where}${notes})` : `在读《${ctx.book.title}》（${where}${notes}）`);
  }
  if (ctx.feed_item) {
    parts.push(en
      ? `feed article "${ctx.feed_item.title}" (short ID ${ctx.feed_item.short_id}, read it with check_feeds)`
      : `订阅文章「${ctx.feed_item.title}」（短 ID ${ctx.feed_item.short_id}，用 check_feeds 读）`);
  }
  const tabs = otherTabs(ctx);
  if (tabs.length > 0) {
    const shown = tabs.slice(0, OPEN_TABS_MAX).map(t => (en ? `"${t.title}"` : `「${t.title}」`)).join(en ? ', ' : '、');
    const more = tabs.length > OPEN_TABS_MAX ? (en ? ` and ${tabs.length - OPEN_TABS_MAX} more` : ` 等 ${tabs.length} 个`) : '';
    parts.push(en ? `other open tabs: ${shown}${more}` : `还开着标签 ${shown}${more}`);
  }
  if (ctx.digest) parts.push(en ? `briefing of ${ctx.digest}` : `${ctx.digest} 的速递`);
  const selection = ctx.selection ? selectionPart(ctx.selection, lang, opts) : null;
  if (selection) parts.push(selection);
  for (const app of ctx.apps ?? []) {
    const tools = app.tools.join(en ? ', ' : '、');
    parts.push(en
      ? `app "${app.name}" is open (${app.id}: ${app.summary}); its tools ${tools} need tool_search select:<names> before use`
      : `开着应用「${app.name}」（${app.id}：${app.summary}），工具 ${tools}，先用 tool_search select:<工具名> 加载再调`);
  }
  if (parts.length === 0) return null;
  return en
    ? `[Where the user is in the app right now, for reference only; their question may be unrelated] ${parts.join('; ')}`
    : `[用户此刻在 app 里的位置，仅供参考，用户问的不一定和它有关] ${parts.join('；')}`;
}

function stamp(now: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
}

/** 长选中文字存进 dir，按时间命名；写不进去返回 null（退回截断） */
export function selectionSaver(dir: string, now: () => Date = () => new Date()): (text: string) => string | null {
  return text => {
    try {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `selection-${stamp(now())}.txt`);
      writeFileSync(file, text, 'utf8');
      return file;
    } catch {
      return null;
    }
  };
}

/** 默认来源：app 开着就问 app 要现场（同 get_app_context，选中文字要全文），限时 */
export function appContextSource(ports: DispatchPorts): UserContextSource {
  return async () => {
    try {
      if (!(await ports.isAppRunning())) return null;
      const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), FETCH_TIMEOUT_MS).unref?.());
      // full：选中文字要全文（外部 Claude 的 get_app_context 不带，照旧截到 2000 字）
      const ctx = await Promise.race([ports.callApp('get_app_context', { full: true }), timeout]);
      return (ctx ?? null) as Partial<AppContext> | null;
    } catch {
      return null;
    }
  };
}

export function userContextExtension(source: UserContextSource, lang: Lang, opts: { tmpDir?: string } = {}): ExtensionFactory {
  const saveSelection = opts.tmpDir ? selectionSaver(opts.tmpDir) : undefined;
  return pi => {
    pi.on('before_agent_start', async () => {
      const line = formatUserContext(await source(), lang, { saveSelection });
      return line ? { message: { customType: USER_CONTEXT_TYPE, content: line, display: false } } : undefined;
    });
  };
}
