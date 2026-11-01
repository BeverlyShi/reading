/**
 * apps.ts — 内置应用（便签等）给助手用的那一套：应用的工具、find_app / open_app、在场才放行、删除先问用户。
 *
 * 规矩（与用户定下的，照做）：
 *  1. 应用的工具是真工具、带完整参数，但注册成 deferred（不声明给模型）。会话中途只加工具、不减工具，也不改系统提示词。
 *  2. 应用「在场」= 当前页面里放着它，或右侧面板开着它（是不是当前标签都算）。
 *  3. 每轮发问前（before_agent_start）问 app 哪些应用在场，把它们的工具加进声明，模型不用搜就能用。
 *  4. find_app 按关键词找应用（汉字切两字词，见 core 的 searchAppCatalog），找到就把整个应用的工具加进来；
 *     open_app 确定是哪个时直接打开，不在场先问用户（确认条：允许 / 本次对话都允许（只记这个应用）/ 拒绝）。
 *  5. 应用的工具只在应用在场时执行：调用前现取一次在场情况，不在场拦下，让模型先 open_app。
 *  6. 会删 / 覆盖数据的工具（destructiveHint）执行前问用户，「本次对话都允许」按工具记。
 *
 * 只在有人能回答确认的对话里挂（后台任务、评测不注册应用的任何工具）。
 */

import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import {
  APP_CATALOG, appCatalogEntry, appToolInputSchema, appToolSpec, searchAppCatalog,
  type AppCatalogEntry, type AppToolSpec,
} from '@reading/core/apps/catalog';
import type { DispatchPorts } from '@reading/mcp/dispatch';
import { Type } from 'typebox';

import type { Lang } from '../prompt.js';

export const FIND_APP_TOOL = 'find_app';
export const OPEN_APP_TOOL = 'open_app';
/** 一开始就声明给模型的两件 */
export const APP_DIRECT_TOOLS: readonly string[] = [FIND_APP_TOOL, OPEN_APP_TOOL];
/** 各应用的工具（注册成 deferred，在场或找到时才声明） */
export const APP_TOOL_NAMES: readonly string[] = APP_CATALOG.flatMap(app => app.tools.map(tool => tool.name));
/**
 * 给 Pi 工具白名单的写法：按应用前缀写成通配（notes_*）。Pi 的 tools 选项既是白名单又是初始声明的名单，
 * 写确切的名字会让 deferred 工具一开局就声明出去；通配只放行注册、不点名声明。
 */
export const APP_TOOL_PATTERNS: readonly string[] = APP_CATALOG.map(app => `${app.id}_*`);

/** 取在场情况最多等这么久（同 userContext） */
const SCENE_TIMEOUT_MS = 2000;

/** 确认条的回答：允许、拒绝、本次对话都允许；null = 没回答（停止、关掉） */
export type AppConfirmAnswer = boolean | 'session' | null;

export interface AppsExtensionOptions {
  ports: Pick<DispatchPorts, 'callApp' | 'isAppRunning'>;
  lang: Lang;
  /** 在确认条上问用户一句话；没给 = 一律不允许 */
  confirm?: (text: string, signal?: AbortSignal) => Promise<AppConfirmAnswer>;
}

export interface AppScene {
  currentPage: string | null;
  page: string[];
  dock: string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** 问 app 哪些应用在场；app 没开、出错、超时返回 null */
export async function fetchAppScene(ports: AppsExtensionOptions['ports']): Promise<AppScene | null> {
  try {
    if (!(await ports.isAppRunning())) return null;
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), SCENE_TIMEOUT_MS).unref?.());
    const raw = await Promise.race([ports.callApp('app_scene', {}), timeout]);
    if (!raw || typeof raw !== 'object') return null;
    const scene = raw as Record<string, unknown>;
    return {
      currentPage: typeof scene.currentPage === 'string' ? scene.currentPage : null,
      page: strings(scene.page),
      dock: strings(scene.dock),
    };
  } catch {
    return null;
  }
}

export function inScene(scene: AppScene | null, appId: string): boolean {
  return !!scene && (scene.page.includes(appId) || scene.dock.includes(appId));
}

function toolNamesOf(app: AppCatalogEntry): string[] {
  return app.tools.map(tool => tool.name);
}

/** 把这些工具加进声明：只加不减 */
function activate(pi: ExtensionAPI, names: readonly string[]): void {
  const active = pi.getActiveTools();
  const missing = names.filter(name => !active.includes(name));
  if (missing.length) pi.setActiveTools([...active, ...missing]);
}

function text(value: unknown, details?: unknown) {
  return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }], details };
}

/** 应用工具的说明：参数例子也写进说明里（自定义系统提示词时 Pi 不拼 promptGuidelines） */
function toolDescription(tool: AppToolSpec, lang: Lang): string {
  const lines = tool.guidelines?.[lang] ?? [];
  return lines.length ? `${tool.description[lang]}\n${lines.map(line => `- ${line}`).join('\n')}` : tool.description[lang];
}

/** id 或中英名字（不分大小写）→ 应用 */
function resolveApp(raw: string): AppCatalogEntry | undefined {
  const key = raw.trim().toLowerCase();
  return appCatalogEntry(key) ?? APP_CATALOG.find(app => app.name.zh === raw.trim() || app.name.en.toLowerCase() === key);
}

function catalogLine(lang: Lang): string {
  return APP_CATALOG.map(app => `${app.id}（${app.name[lang]}）`).join(lang === 'en' ? ', ' : '、');
}

const T = {
  zh: {
    notRunning: 'app 没开，用不了应用。请让用户打开深读后再试。',
    notInScene: (name: string) => `${name}不在场：先用 open_app 打开`,
    denied: (name: string) => `用户没有允许这次${name}操作。不要换个写法再试，在回复里说明你想做什么。`,
    confirmOpen: (name: string) => `助手要在右侧打开「${name}」`,
    declinedOpen: (name: string) => `用户拒绝打开「${name}」。不要再试，按用户的意思继续。`,
    opened: (name: string, tools: string[]) => `已在右侧打开「${name}」，现在可以用：${tools.join('、')}。`,
    already: (name: string, tools: string[]) => `「${name}」已经在场，工具可以直接用：${tools.join('、')}。`,
    unknownApp: (raw: string, list: string) => `没有应用「${raw}」。内置应用：${list}。`,
    found: (tools: string[]) => `这些工具已加载，下一步就能调用：${tools.join('、')}。应用要在场（当前页面里放着、或右侧面板开着，看 in_scene）才能用；不在场先 open_app 打开。`,
    none: (list: string) => `没找到合适的应用。内置应用：${list}。`,
    findDesc: '按关键词找内置应用（名字、用途都能搜，中英文都行），最多回 5 个，并把找到的应用的工具加载进来。不确定该用哪个应用时用；确定是哪个就直接 open_app。',
    queryDesc: '关键词，比如「记一下」「便签」',
    openDesc: '在右侧面板打开一个内置应用，让它在场，它的工具就能用了。应用不在场时会先问用户；已经在场就什么都不做。',
    appDesc: '应用 id（见系统提示词「应用」一节），比如 notes',
  },
  en: {
    notRunning: 'The app is not open, so apps can\'t be used. Ask the user to open ReadingWiki and try again.',
    notInScene: (name: string) => `${name} is not in scene: open it with open_app first`,
    denied: (name: string) => `The user didn't allow this ${name} action. Don't retry it another way; explain in your reply what you wanted to do.`,
    confirmOpen: (name: string) => `The assistant wants to open "${name}" in the side panel`,
    declinedOpen: (name: string) => `The user declined to open "${name}". Don't try again; continue as the user wishes.`,
    opened: (name: string, tools: string[]) => `Opened "${name}" in the side panel. You can now use: ${tools.join(', ')}.`,
    already: (name: string, tools: string[]) => `"${name}" is already in scene; its tools are ready: ${tools.join(', ')}.`,
    unknownApp: (raw: string, list: string) => `There is no app "${raw}". Built-in apps: ${list}.`,
    found: (tools: string[]) => `These tools are loaded and can be called next: ${tools.join(', ')}. An app must be in scene (on the current page or open in the side panel; see in_scene) to be used; if it isn't, open it with open_app first.`,
    none: (list: string) => `No matching app. Built-in apps: ${list}.`,
    findDesc: 'Search the built-in apps by keyword (name or purpose, Chinese or English). Returns up to 5 apps and loads their tools. Use it when you\'re not sure which app fits; if you know which one, call open_app directly.',
    queryDesc: 'Keywords, e.g. "note this", "notes"',
    openDesc: 'Open a built-in app in the side panel so it is in scene and its tools work. Asks the user first if the app is not in scene; does nothing if it already is.',
    appDesc: 'App id (see the "Apps" section of the system prompt), e.g. notes',
  },
};

export function appsExtension(opts: AppsExtensionOptions): ExtensionFactory {
  const { ports, lang } = opts;
  const t = T[lang];
  /** 「本次对话都允许」：打开过的应用、执行过的会删数据的工具 */
  const approvedOpen = new Set<string>();
  const approvedTools = new Set<string>();

  const ask = async (sentence: string, signal?: AbortSignal): Promise<AppConfirmAnswer> =>
    opts.confirm ? await opts.confirm(sentence, signal) : false;

  return pi => {
    for (const app of APP_CATALOG) {
      for (const tool of app.tools) {
        pi.registerTool({
          name: tool.name,
          label: tool.name,
          description: toolDescription(tool, lang),
          promptGuidelines: tool.guidelines?.[lang],
          parameters: Type.Unsafe<Record<string, unknown>>(appToolInputSchema(tool, lang)),
          exposure: 'deferred',
          namespace: { name: app.id, description: app.description[lang] },
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
          executionMode: 'sequential',
          async execute(_toolCallId, params) {
            const result = await ports.callApp('app_tool', { app: app.id, tool: tool.name, args: params ?? {} });
            if (result && typeof result === 'object' && typeof (result as { error?: unknown }).error === 'string') {
              throw new Error((result as { error: string }).error);
            }
            return text(result, { app: app.id, tool: tool.name, result });
          },
        });
      }
    }

    pi.registerTool({
      name: FIND_APP_TOOL,
      label: FIND_APP_TOOL,
      description: t.findDesc,
      parameters: Type.Object({ query: Type.String({ description: t.queryDesc }) }),
      annotations: { readOnlyHint: true },
      executionMode: 'sequential',
      async execute(_toolCallId, params) {
        const hits = searchAppCatalog(String((params as { query?: unknown }).query ?? ''));
        if (hits.length === 0) return text(t.none(catalogLine(lang)), { apps: [] });
        const scene = await fetchAppScene(ports);
        const tools = hits.flatMap(toolNamesOf);
        activate(pi, tools);
        const apps = hits.map(app => ({
          id: app.id, name: app.name[lang], description: app.description[lang], in_scene: inScene(scene, app.id),
        }));
        return text({ apps, note: t.found(tools) }, { apps, tools });
      },
    });

    pi.registerTool({
      name: OPEN_APP_TOOL,
      label: OPEN_APP_TOOL,
      description: t.openDesc,
      parameters: Type.Object({ app: Type.String({ description: t.appDesc }) }),
      executionMode: 'sequential',
      async execute(_toolCallId, params, signal) {
        const raw = String((params as { app?: unknown }).app ?? '');
        const app = resolveApp(raw);
        if (!app) throw new Error(t.unknownApp(raw, catalogLine(lang)));
        const name = app.name[lang];
        const tools = toolNamesOf(app);
        const scene = await fetchAppScene(ports);
        if (!scene) throw new Error(t.notRunning);
        if (inScene(scene, app.id)) {
          activate(pi, tools);
          return text(t.already(name, tools), { app: app.id, opened: false });
        }
        if (!approvedOpen.has(app.id)) {
          const answer = await ask(t.confirmOpen(name), signal);
          if (answer === 'session') approvedOpen.add(app.id);
          if (answer !== true && answer !== 'session') return text(t.declinedOpen(name), { app: app.id, declined: true });
        }
        await ports.callApp('open_app', { app: app.id });
        activate(pi, tools);
        return text(t.opened(name, tools), { app: app.id, opened: true });
      },
    });

    // 每轮发问前：在场应用的工具加进声明（只加不减）
    pi.on('before_agent_start', async () => {
      const scene = await fetchAppScene(ports);
      if (!scene) return undefined;
      activate(pi, APP_CATALOG.filter(app => inScene(scene, app.id)).flatMap(toolNamesOf));
      return undefined;
    });

    // 应用的工具：不在场拦下；会删数据的先问用户
    pi.on('tool_call', async (event, ctx) => {
      const spec = appToolSpec(event.toolName);
      if (!spec) return undefined;
      const name = spec.app.name[lang];
      const scene = await fetchAppScene(ports);
      if (!scene) return { block: true, reason: t.notRunning };
      if (!inScene(scene, spec.app.id)) return { block: true, reason: t.notInScene(name) };
      if (spec.tool.annotations?.destructiveHint && !approvedTools.has(spec.tool.name)) {
        const input = (event.input ?? {}) as Record<string, unknown>;
        const label = await fetchLabel(ports, spec.app.id, spec.tool.name, input);
        const sentence = (spec.tool.confirm?.[lang] ?? `${name}: ${spec.tool.name} {label}`).replace('{label}', label);
        const answer = await ask(sentence, ctx.signal);
        if (answer === 'session') approvedTools.add(spec.tool.name);
        if (answer !== true && answer !== 'session') return { block: true, reason: t.denied(name) };
      }
      return undefined;
    });
  };
}

/** 问用户前给这次调用一个短名字（删哪条便签）；取不到就用 id */
async function fetchLabel(
  ports: AppsExtensionOptions['ports'],
  app: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<string> {
  const fallback = typeof args.id === 'string' ? args.id : '';
  try {
    const res = await ports.callApp('app_tool_label', { app, tool, args });
    const label = res && typeof res === 'object' ? (res as { label?: unknown }).label : null;
    return typeof label === 'string' && label ? label : fallback;
  } catch {
    return fallback;
  }
}
