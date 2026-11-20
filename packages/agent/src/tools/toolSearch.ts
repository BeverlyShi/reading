/**
 * toolSearch.ts — tool_search：按需加载应用的工具（替换 Pi 自带的那件：它按英文分词排序，不认中文）。
 *
 * 只有两种用法，不做关键词搜索：
 *  - `app:<id>`        列这个应用的工具目录（名字 + 一句话）
 *  - `select:名1,名2`  按名字加载；有不认识的名字整次报错、一件都不加载，并列出可用的应用 id
 *
 * 加载后的工具在这段对话里一直可用（开新对话自然清空）。加载过哪些记在结果的 details.loaded 里，
 * 会话从磁盘重新打开时 agent.ts 照着它恢复（loadedFromBranch）。
 *
 * 中途加载的两种接法（ToolLoadMode），底层都是把工具设成 active（Pi 只执行 active 的工具：不在里面的调用
 * 直接回「Tool X not found」，deferred 也一样）：
 *  - activate：加进模型的工具清单。Pi 每次请求模型前都按 active 集合补一条工具变更，所以同一轮里下一次请求就能用。
 *  - inline：工具清单不变——tool_search 的 prepareLoadout 把应用工具列进 hiddenDeclarations，请求里不声明它们，
 *    但仍可执行；完整定义（名字、说明、参数 JSON Schema）作为本次结果文本返回，模型照着按名字调。
 */

import type { AgentSession, SessionEntry, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import { appToolNames, type WenjiApp } from '../apps/registry.js';
import type { Lang } from '../prompt.js';

export const TOOL_SEARCH_TOOL = 'tool_search';

export type ToolLoadMode = 'activate' | 'inline';
export const TOOL_LOAD_MODES: readonly ToolLoadMode[] = ['activate', 'inline'];

/** 选项没给时看环境变量 WENJI_TOOL_LOAD_MODE，再默认 activate */
export function toolLoadModeFrom(value: string | undefined): ToolLoadMode {
  const v = value?.trim().toLowerCase();
  return v === 'inline' ? 'inline' : 'activate';
}

export interface ToolSearchDetails {
  /** select 这次加载的工具名（app: 列目录时没有） */
  loaded?: string[];
}

const DESCRIPTION: Record<Lang, string> = {
  zh: '加载应用的工具。应用的工具一开始不给，要先加载：query 填 `app:<应用 id>` 看这个应用有哪些工具，填 `select:工具名1,工具名2` 按名字加载，加载后这段对话里一直能用。',
  en: 'Load the tools of an app. App tools are not available until loaded: set query to `app:<app id>` to list an app\'s tools, or `select:tool1,tool2` to load them by name; loaded tools stay available for the rest of the conversation.',
};

const QUERY: Record<Lang, string> = {
  zh: '`app:<应用 id>` 或 `select:工具名1,工具名2`',
  en: '`app:<app id>` or `select:tool1,tool2`',
};

function availableApps(apps: readonly WenjiApp[], lang: Lang): string {
  if (apps.length === 0) return lang === 'en' ? 'There are no apps right now.' : '现在没有应用。';
  const ids = apps.map(app => app.id).join(lang === 'en' ? ', ' : '、');
  return lang === 'en' ? `Available app ids: ${ids}.` : `可用的应用 id：${ids}。`;
}

/** 加载后给模型的完整定义（inline 接法的结果正文） */
function fullDefinition(def: ToolDefinition): string {
  return JSON.stringify({ name: def.name, description: def.description, parameters: def.parameters }, null, 2);
}

export interface ToolSearchOptions {
  apps: readonly WenjiApp[];
  lang: Lang;
  mode: ToolLoadMode;
  /** 把这些工具设成 active（agent.ts 在会话建好后接上） */
  load: (names: string[]) => void;
}

export function toolSearchTool(opts: ToolSearchOptions): ToolDefinition {
  const { apps, lang, mode } = opts;
  const en = lang === 'en';
  const byName = new Map(apps.flatMap(app => app.tools.map(tool => [tool.definition.name, { app, tool }] as const)));
  const hidden = appToolNames(apps);
  return {
    name: TOOL_SEARCH_TOOL,
    label: TOOL_SEARCH_TOOL,
    description: DESCRIPTION[lang],
    parameters: Type.Object({ query: Type.String({ description: QUERY[lang] }) }),
    executionMode: 'sequential',
    // inline：应用工具 active（能执行）但不进请求的工具清单
    prepareLoadout: mode === 'inline' ? () => ({ hiddenDeclarations: hidden }) : undefined,
    async execute(_toolCallId, params) {
      const query = String((params as { query?: unknown }).query ?? '').trim();
      const colon = query.indexOf(':');
      const kind = colon > 0 ? query.slice(0, colon).trim().toLowerCase() : '';
      const rest = colon > 0 ? query.slice(colon + 1).trim() : '';

      if (kind === 'app') {
        const app = apps.find(a => a.id === rest);
        if (!app) {
          throw new Error(en ? `No app "${rest}". ${availableApps(apps, lang)}` : `没有应用「${rest}」。${availableApps(apps, lang)}`);
        }
        const lines = app.tools.map(tool => `- ${tool.definition.name}: ${tool.summary}`);
        const hint = en
          ? `Load with select:${app.tools.map(t => t.definition.name).join(',')} before calling.`
          : `调用前先用 select:${app.tools.map(t => t.definition.name).join(',')} 加载。`;
        const text = `${app.name} (${app.id})\n${lines.join('\n')}\n${hint}`;
        return { content: [{ type: 'text', text }], details: {} satisfies ToolSearchDetails };
      }

      if (kind === 'select') {
        const names = [...new Set(rest.split(/[,，\s]+/).map(n => n.trim()).filter(Boolean))];
        if (names.length === 0) throw new Error(en ? 'select: needs at least one tool name.' : 'select: 后面要写工具名。');
        const unknown = names.filter(n => !byName.has(n));
        if (unknown.length > 0) {
          const list = unknown.join(en ? ', ' : '、');
          throw new Error(en
            ? `Unknown tool: ${list}. Nothing was loaded. ${availableApps(apps, lang)} Use app:<id> to see an app's tools.`
            : `不认识的工具：${list}，这次一件都没加载。${availableApps(apps, lang)}用 app:<id> 看应用有哪些工具。`);
        }
        opts.load(names);
        const details: ToolSearchDetails = { loaded: names };
        if (mode === 'inline') {
          const head = en
            ? 'Loaded. Call these tools by name with arguments matching their parameters:'
            : '已加载。按下面的定义直接按名字调用，参数照 parameters 填：';
          const defs = names.map(n => fullDefinition(byName.get(n)!.tool.definition));
          return { content: [{ type: 'text', text: `${head}\n\n${defs.join('\n\n')}` }], details };
        }
        const text = en
          ? `Loaded: ${names.join(', ')}. They are now in your tool list; call them directly.`
          : `已加载：${names.join('、')}。它们已在你的工具清单里，直接调用。`;
        return { content: [{ type: 'text', text }], details };
      }

      throw new Error(en
        ? `query must be app:<app id> or select:tool1,tool2. ${availableApps(apps, lang)}`
        : `query 只能是 app:<应用 id> 或 select:工具名1,工具名2。${availableApps(apps, lang)}`);
    },
  } as ToolDefinition;
}

/** 从会话记录里推出加载过的工具：这条分支上每次成功的 tool_search 结果里的 details.loaded */
export function loadedFromBranch(entries: readonly SessionEntry[]): string[] {
  const out = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    const msg = entry.message as { role?: string; toolName?: string; isError?: boolean; details?: unknown };
    if (msg.role !== 'toolResult' || msg.toolName !== TOOL_SEARCH_TOOL || msg.isError) continue;
    const loaded = (msg.details as ToolSearchDetails | undefined)?.loaded;
    if (Array.isArray(loaded)) for (const name of loaded) if (typeof name === 'string') out.add(name);
  }
  return [...out];
}

/** 把工具加进 active 集合（保留原来的） */
export function activateTools(session: AgentSession, names: readonly string[]): void {
  const active = session.getActiveToolNames();
  const next = [...new Set([...active, ...names])];
  if (next.length !== active.length) session.setActiveToolsByName(next);
}
