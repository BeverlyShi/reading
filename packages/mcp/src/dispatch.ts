/**
 * dispatch.ts — reading-mcp 的工具分发：哪件本地执行、哪件转发给 app。
 *
 * 从 server.ts 拆出来只为能单测（server.ts 一加载就开库、连 stdio）：app 在不在、怎么转发、
 * 本地依赖都由调用方注入，这里只管选路。
 *
 * 选路两条：
 *  1. LOCAL_MCP_TOOLS（读两件与 get_app_context）与 edit_page 的速递 create（kind=速递）**先试 app**：开着就转发过去
 *     （那侧能拉新、能现抓全文、写完速递订阅页立刻刷新），没开才在本进程里执行；
 *  2. 其余写工具（manage_feeds / manage_topics / manage_files / edit_page 的其余调用）一律转发，app 没开由 callApp 说清楚。
 *
 * 内置助手独有的 import_file / check_maps 先按 baseToolCall 换成 manage_files import / browse_topics map 再选路，
 * 和外部 Claude 走同一份实现（app 侧也只认原来那几件）。
 */

import {
  LOCAL_MCP_TOOLS,
  MCP_TOOLS,
  asString,
  baseToolCall,
  browseTopics,
  checkFeeds,
  editPage,
  headlessAppContext,
  isDigestKind,
  pendingToolError,
  type McpToolDeps,
} from '@reading/core/tools';

import { AppBridgeError, appNotRunning } from './appBridge.js';

export interface DispatchPorts {
  /** 本进程的取数依赖（直开用户的 SQLite 与 wiki 目录） */
  deps: McpToolDeps;
  isAppRunning: () => Promise<boolean>;
  callApp: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
}

/**
 * app 没开时在本进程里执行。browse_topics 的 map 例外：页面之间的关系只存在 wiki 索引里，
 * 本地这一侧读不到（依赖里没有 getRelationMap），topicMap 自己会如实让用户去开 app。
 *
 * 读工具的本地档是**降级版**：依赖里没有 app 独有的那几件能力（拉新、现抓全文、读 wiki 页面），
 * 工具自己会在返回里注明。edit_page 的速递 create 本地档不降级：速递是 wiki 根下的普通文件，直接写；
 * edit_page 别的调用走到这里说明 app 没开，照转发那条路的口径说「app 没开」。
 */
export async function runLocally(
  tool: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  switch (tool) {
    case 'check_feeds': return checkFeeds(args, deps);
    case 'browse_topics': return browseTopics(args, deps);
    case 'edit_page':
      if (isDigestCreate(tool, args)) return editPage(args, deps);
      throw new AppBridgeError(appNotRunning('edit_page'));
    // 现场只在 app 里：没开就如实回「没有现场」，让模型去问用户
    case 'get_app_context': return headlessAppContext(await deps.uiLanguage());
    // 可本地执行的清单里新添的工具还没写本地这一档时会落到这里，照旧说一句人话
    default: throw pendingToolError(tool);
  }
}

/** edit_page 写速递（action=create、kind=速递）：和读两件同一条路，app 没开也能在本进程写 */
function isDigestCreate(tool: string, args: Record<string, unknown>): boolean {
  return tool === 'edit_page' && asString(args.action).trim().toLowerCase() === 'create' && isDigestKind(args.kind);
}

export async function execute(
  toolName: string,
  rawArgs: Record<string, unknown>,
  ports: DispatchPorts,
): Promise<unknown> {
  const { tool, args } = baseToolCall(toolName, rawArgs);
  if ((LOCAL_MCP_TOOLS as readonly string[]).includes(tool) || isDigestCreate(tool, args)) {
    // app 开着就交给它：同一份工具实现，但那侧的依赖带着拉新与抓全文，写完速递界面也能立刻刷新
    if (await ports.isAppRunning()) return ports.callApp(tool, args);
    return runLocally(tool, args, ports.deps);
  }
  // 其余写工具：转发给在跑的 app，没开就如实说（见 appBridge.ts）
  if (MCP_TOOLS.includes(tool)) return ports.callApp(tool, args);
  throw new Error(`未知工具「${tool}」，可用工具：${MCP_TOOLS.join(' / ')}。`);
}
