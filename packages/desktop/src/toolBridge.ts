/**
 * toolBridge.ts — 把一次 MCP 工具调用交给界面执行、等回执（原 src-tauri/src/mcp_endpoint.rs 的核心）。
 *
 * 本地端口 /mcp/call、云端中转、助手子进程的写入都走这一套：登记 id → 推 mcp-tool-call 事件给
 * 界面 → 等界面调 mcp_tool_result 回执。超时两档：manage_topics（接了导入，要抓取解析）225 秒，
 * 其余 120 秒；超时只是这一次不等了，界面那边照样把活干完。
 */

import { BrowserWindow } from 'electron';
import { isUiEn } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { emit } from './ipc';

export interface ToolReply {
  ok: boolean;
  result?: unknown;
  error?: string | null;
}

const CALL_TIMEOUT_MS = 120_000;
const IMPORT_TIMEOUT_MS = 225_000;

let nextId = 1;
const pending = new Map<number, (reply: ToolReply) => void>();

export function callTimeoutMs(tool: string): number {
  return tool === 'manage_topics' ? IMPORT_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

export function timeoutMessage(tool: string, timeoutMs: number, en = isUiEn()): string {
  const secs = Math.round(timeoutMs / 1000);
  if (tool === 'manage_topics') {
    return en
      ? 'Import is still running in the background; check the topic page later.'
      : '导入仍在后台进行，稍后在主题页查看结果。'; // i18n-exception: 返回给 MCP 客户端的结果
  }
  return en
    ? `Tool "${tool}" timed out waiting for Reading to reply (over ${secs} seconds).`
    : `工具「${tool}」等待深读应答超时（超过 ${secs} 秒）。`; // i18n-exception: 返回给 MCP 客户端的结果
}

export class DispatchError extends Error {
  constructor(public kind: 'emit' | 'timeout', message: string) {
    super(message);
  }
}

/** 推给界面执行，等回执。method：本地端口只有 tools/call，云端中转还会带 tools/list */
export function dispatchToFrontend(method: string, tool: string, args: unknown, timeoutMs: number): Promise<ToolReply> {
  if (BrowserWindow.getAllWindows().length === 0) {
    return Promise.reject(new DispatchError('emit', 'no window'));
  }
  const id = nextId++;
  return new Promise<ToolReply>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new DispatchError('timeout', 'timeout'));
    }, timeoutMs);
    pending.set(id, reply => {
      clearTimeout(timer);
      resolve(reply);
    });
    emit('mcp-tool-call', { id, method, tool, args });
  });
}

/** 界面执行完一件工具后的回执；找不到 id（多半已超时）只打日志 */
registerCommand('mcp_tool_result', a => {
  const resolve = pending.get(Number(a.id));
  if (!resolve) {
    console.warn(`[mcp] reply has no receiver (request timed out or already answered): id=${a.id}`);
    return;
  }
  pending.delete(Number(a.id));
  resolve({ ok: !!a.ok, result: a.result ?? null, error: a.error ?? null });
});
