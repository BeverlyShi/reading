/**
 * toolDispatch.ts — 本地端口（/mcp/call）与云端中转的工具调用交给知识库服务执行。
 *
 * 架构 v2 任务 B5 起工具一律在服务里跑（tools.call，连接按调用方分 mcp / relay，写入记成 AI 改的），不再推给界面执行、
 * 等界面回执；看图、导入、现场这些界面才做得了的步骤由服务自己反向问界面。tools/list 在这里按界面语言直接给。
 * 内置助手经自己的服务端口，不走这里。超时两档：manage_files（import 要抓取解析）225 秒，其余 120 秒。
 */

import { ApiError } from '@reading/core/api';
import { callServiceTool, McpToolError, runsInService, toolDefs } from '@reading/core/tools';
import { isUiEn } from '@reading/core/uiLang';
import { toolClient } from './serviceHost';

export interface ToolReply {
  ok: boolean;
  result?: unknown;
  error?: string | null;
}

const CALL_TIMEOUT_MS = 120_000;
const IMPORT_TIMEOUT_MS = 225_000;

export function callTimeoutMs(tool: string): number {
  return tool === 'manage_files' ? IMPORT_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

export function timeoutMessage(tool: string, timeoutMs: number, en = isUiEn()): string {
  const secs = Math.round(timeoutMs / 1000);
  if (tool === 'manage_files') {
    return en
      ? 'Import is still running in the background; check the topic page later.'
      : '导入仍在后台进行，稍后在主题页查看结果。'; // i18n-exception: 返回给 MCP 客户端的结果
  }
  return en
    ? `Tool "${tool}" timed out waiting for Reading to reply (over ${secs} seconds).`
    : `工具「${tool}」等待深读应答超时（超过 ${secs} 秒）。`; // i18n-exception: 返回给 MCP 客户端的结果
}

export class DispatchError extends Error {
  constructor(public kind: 'unavailable' | 'timeout', message: string) {
    super(message);
  }
}

/**
 * 一次工具调用（或列一次工具）。结局形状：工具层面的失败是 ok=false + 给模型看的文字；超时抛 DispatchError('timeout')，
 * 服务连不上抛 DispatchError('unavailable')。
 */
export async function dispatchTool(
  origin: 'mcp' | 'relay',
  method: string,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<ToolReply> {
  if (method === 'tools/list') return { ok: true, result: { tools: toolDefs(isUiEn() ? 'en' : 'zh') } };
  if (!runsInService(tool, args)) {
    // i18n-exception: 返回给 MCP 客户端的结果
    return { ok: false, error: isUiEn() ? `Unknown tool "${tool}".` : `未知工具「${tool}」。` };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return { ok: true, result: (await callServiceTool(toolClient(origin), tool, args, { signal })) ?? null };
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'timeout' || e.code === 'cancelled')) throw new DispatchError('timeout', 'timeout');
    if (signal.aborted) throw new DispatchError('timeout', 'timeout');
    if (e instanceof ApiError && e.code === 'unavailable') throw new DispatchError('unavailable', e.message);
    // 工具层面的失败、规则失败、服务内部错误：文字交给模型
    return { ok: false, error: e instanceof McpToolError || e instanceof Error ? e.message : String(e) };
  }
}
