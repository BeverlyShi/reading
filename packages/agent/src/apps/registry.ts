/**
 * apps/registry.ts — 应用注册表：应用的工具不一开始给助手，助手用 tool_search 按需加载（见 tools/toolSearch.ts）。
 *
 * 每个应用：id（tool_search 的 `app:<id>` 用它）、名字、一句话介绍（进系统提示词的应用清单），以及它的工具。
 * 每件工具一句话简介（`app:<id>` 列目录时给）+ 完整的 Pi 工具定义（说明、参数，加载后才给模型）。
 *
 * 应用系统还没做（第二部分），生产环境注册表是空的；环境变量 WENJI_FAKE_APP=1 时注册一个演示应用（demoApp.ts），
 * 测通加载流程、跑两种接法的实测用。
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

import type { Lang } from '../prompt.js';
import { demoApp } from './demoApp.js';

export interface WenjiAppTool {
  /** 一句话简介：`app:<id>` 列目录时给 */
  summary: string;
  /** 完整定义：名字全局唯一（用应用 id 做前缀），exposure 由 agent.ts 统一设成 deferred */
  definition: ToolDefinition;
}

export interface WenjiApp {
  id: string;
  name: string;
  /** 一句话介绍：系统提示词的应用清单里一个应用一句 */
  summary: string;
  tools: WenjiAppTool[];
}

/** 生产环境的应用：第二部分应用系统做好后在这里注册 */
function productionApps(_lang: Lang): WenjiApp[] {
  return [];
}

/** 默认注册表：生产应用 + WENJI_FAKE_APP=1 时的演示应用 */
export function defaultApps(lang: Lang, env: NodeJS.ProcessEnv = process.env): WenjiApp[] {
  return [...productionApps(lang), ...(env.WENJI_FAKE_APP === '1' ? [demoApp(lang)] : [])];
}

/** 全部应用工具的名字 */
export function appToolNames(apps: readonly WenjiApp[]): string[] {
  return apps.flatMap(app => app.tools.map(tool => tool.definition.name));
}
