/**
 * userContext.ts — 每轮发问前附一行「用户在哪」。
 *
 * 大多数「这段什么意思」靠这一行就够了，省一次工具调用；写明仅供参考，因为助手是全局的，用户问的
 * 不一定和当前页面有关。要细节（选中的全文、开着的标签）时模型自己调 get_app_context。
 * app 没开、取不到、超时都不加，不拖慢发问。
 */

import { APP_CATALOG } from '@reading/core/apps/catalog';
import type { AppContext } from '@reading/core/tools';
import type { DispatchPorts } from '@reading/mcp/dispatch';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

import type { Lang } from '../prompt.js';

export const USER_CONTEXT_TYPE = 'wenji_user_context';

/** 取现场最多等这么久 */
const FETCH_TIMEOUT_MS = 2000;
/** 选中文字最多带这么多字 */
const SELECTION_MAX = 200;

export type UserContextSource = () => Promise<Partial<AppContext> | null>;

const VIEW_LABEL: Record<Lang, Record<string, string>> = {
  zh: {
    topic: '主题页', materials: '资料', reader: '阅读器', feeds: '订阅', digest: '速递', feed_item: '订阅文章',
    feed_manager: '管理订阅', map: '地图', document: '文档', other: '其他页面',
  },
  en: {
    topic: 'Topic page', materials: 'Materials', reader: 'Reader', feeds: 'Feeds', digest: 'Briefing', feed_item: 'Feed article',
    feed_manager: 'Feed manager', map: 'Map', document: 'Document', other: 'another page',
  },
};

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 在场应用 → 「在场应用：便签（本页、右侧）」；按应用目录的顺序，目录外的 id 原样报 */
function formatApps(apps: AppContext['apps'], lang: Lang): string | null {
  if (!apps) return null;
  const en = lang === 'en';
  const page = apps.page ?? [];
  const dock = apps.dock ?? [];
  const ids = [...new Set([...page, ...dock])];
  if (ids.length === 0) return null;
  const order = (id: string) => {
    const i = APP_CATALOG.findIndex(app => app.id === id);
    return i < 0 ? APP_CATALOG.length : i;
  };
  const items = ids.sort((a, b) => order(a) - order(b)).map(id => {
    const name = APP_CATALOG.find(app => app.id === id)?.name[lang] ?? id;
    const where = [
      ...(page.includes(id) ? [en ? 'this page' : '本页'] : []),
      ...(dock.includes(id) ? [en ? 'side panel' : '右侧'] : []),
    ];
    return en ? `${name} (${where.join(', ')})` : `${name}（${where.join('、')}）`;
  });
  return en ? `apps in scene: ${items.join(', ')}` : `在场应用：${items.join('、')}`;
}

/** 现场 → 一行字；没有现场返回 null */
export function formatUserContext(ctx: Partial<AppContext> | null | undefined, lang: Lang): string | null {
  if (!ctx || ctx.app_running === false) return null;
  const en = lang === 'en';
  const parts: string[] = [];
  // 订阅文章那一屏有标题时只说一次「订阅文章「…」」，不再先报一遍屏名
  if (ctx.view && !(ctx.view === 'feed_item' && ctx.feed_item)) parts.push(VIEW_LABEL[lang][ctx.view] ?? ctx.view);
  if (ctx.topic) parts.push(en ? `Topic "${ctx.topic}"` : `主题「${ctx.topic}」`);
  if (ctx.page) parts.push(en ? `page "${ctx.page.title}" (${ctx.page.kind})` : `页面「${ctx.page.title}」（${ctx.page.kind}）`);
  if (ctx.book) parts.push(en ? `reading "${ctx.book.title}"` : `在读《${ctx.book.title}》`);
  if (ctx.feed_item) parts.push(en ? `feed article "${ctx.feed_item.title}"` : `订阅文章「${ctx.feed_item.title}」`);
  if (ctx.digest) parts.push(en ? `briefing of ${ctx.digest}` : `${ctx.digest} 的速递`);
  if (ctx.selection?.trim()) parts.push(en ? `selected: "${clip(ctx.selection, SELECTION_MAX)}"` : `选中了：「${clip(ctx.selection, SELECTION_MAX)}」`);
  const apps = formatApps(ctx.apps, lang);
  if (apps) parts.push(apps);
  if (parts.length === 0) return null;
  return en
    ? `[Where the user is in the app right now, for reference only; their question may be unrelated] ${parts.join(', ')}`
    : `[用户此刻在 app 里的位置，仅供参考，用户问的不一定和它有关] ${parts.join('，')}`;
}

/** 默认来源：app 开着就问 app 要现场（同 get_app_context），限时 */
export function appContextSource(ports: DispatchPorts): UserContextSource {
  return async () => {
    try {
      if (!(await ports.isAppRunning())) return null;
      const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), FETCH_TIMEOUT_MS).unref?.());
      const ctx = await Promise.race([ports.callApp('get_app_context', {}), timeout]);
      return (ctx ?? null) as Partial<AppContext> | null;
    } catch {
      return null;
    }
  };
}

export function userContextExtension(source: UserContextSource, lang: Lang): ExtensionFactory {
  return pi => {
    pi.on('before_agent_start', async () => {
      const line = formatUserContext(await source(), lang);
      return line ? { message: { customType: USER_CONTEXT_TYPE, content: line, display: false } } : undefined;
    });
  };
}
