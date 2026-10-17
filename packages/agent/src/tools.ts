/**
 * tools.ts — 六件工具接到 Pi 上。
 *
 * 工具本身不改：说明、参数 schema 和 MCP / 评测台一字不差（@reading/core/tools），执行走同一个分发
 * （@reading/mcp/dispatch：读的 app 开着问 app、没开查库；写 wiki 的一律交给 app）。这里只多做一件事：
 * 从结果里认出「建了 / 改了 / 删了哪一页」，放进 details.pageChanges，界面据此在回复末尾出页面卡片。
 */

import { toolDefs, type McpToolDefOut } from '@reading/core/tools';
import type { DispatchPorts } from '@reading/mcp/dispatch';
import { execute } from '@reading/mcp/dispatch';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export type PageChangeAction = 'create' | 'edit' | 'delete';

export interface PageChange {
  action: PageChangeAction;
  /** wiki 根目录下的相对路径，界面用它打开页面 */
  path: string;
  title: string;
  /** 页面类型：总结 / 概念 / 实体 / 速递 / 主题 */
  kind?: string;
  /** 改了哪儿：界面打开页面后滚到这段文字并高亮（整页重写、改模块时没有） */
  anchor?: string;
}

export interface WenjiToolDetails {
  tool: string;
  /** 工具原始结果（结构化），给界面与评测用 */
  result: unknown;
  pageChanges: PageChange[];
}

/** 只读、可以和别的调用同时跑的工具；其余（写）一个一个来，同一页不会被两次调用同时改 */
const PARALLEL_TOOLS: readonly string[] = ['check_feeds', 'browse_topics', 'get_app_context'];

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 改动位置：取新写进去的那段文字开头一行，去掉 Markdown 记号，最多 80 字 */
export function anchorOf(args: Record<string, unknown>): string | undefined {
  if (args.rewrite === true || str(args.module)) return undefined;
  const text = str(args.new_text);
  const line = text
    .split('\n')
    .map(l => l.replace(/\s\^[\w-]+\s*$/, '').replace(/^[#>\-*+\d.\s]+/, '').replace(/[*_`[\]]/g, '').trim())
    .find(l => l.length > 0);
  return line ? line.slice(0, 80) : undefined;
}

/** 从一次工具调用的参数和结果里认出页面变化 */
export function pageChangesOf(tool: string, args: Record<string, unknown>, result: unknown): PageChange[] {
  const r = asRecord(result);
  if (tool === 'edit_page') {
    const path = str(r.path);
    if (!path) return [];
    // 写速递的结果只有日期，没有 action / page
    if (str(r.date) && !str(r.action)) {
      return [{ action: r.overwritten ? 'edit' : 'create', path, title: str(r.date), kind: str(args.kind) || '速递' }];
    }
    const action = str(r.action) as PageChangeAction;
    if (action !== 'create' && action !== 'edit' && action !== 'delete') return [];
    const change: PageChange = { action, path, title: str(r.page) || str(args.title) };
    const kind = str(r.kind);
    if (kind) change.kind = kind;
    if (action === 'edit') {
      const anchor = anchorOf(args);
      if (anchor) change.anchor = anchor;
    }
    return [change];
  }
  if (tool === 'manage_topics' && str(r.action) === 'create') {
    if (str(r.path)) return [{ action: 'create', path: str(r.path), title: str(r.topic), kind: '主题' }];
    const rows = Array.isArray(r.results) ? r.results : Array.isArray(r.rows) ? r.rows : [];
    return rows
      .map(asRecord)
      .filter(row => str(row.status) === 'created' && str(row.path))
      .map(row => ({ action: 'create' as const, path: str(row.path), title: str(row.topic), kind: '主题' }));
  }
  return [];
}

/**
 * 换掉一次调用的执行：返回 Promise 就用它的结果、不走分发；返回 undefined 照常执行。
 * 评测台用它拦写入（dry 模式）和把 get_app_context 固定成「app 没开」。
 */
export type ToolOverride = (tool: string, args: Record<string, unknown>) => Promise<unknown> | undefined;

export function toPiTool(def: McpToolDefOut, ports: DispatchPorts, override?: ToolOverride): ToolDefinition {
  return {
    name: def.name,
    label: def.name,
    description: def.description,
    parameters: Type.Unsafe<Record<string, unknown>>(def.inputSchema),
    executionMode: PARALLEL_TOOLS.includes(def.name) ? 'parallel' : 'sequential',
    async execute(_toolCallId, params) {
      const args = asRecord(params);
      let result: unknown;
      try {
        result = await (override?.(def.name, args) ?? execute(def.name, args, ports));
      } catch (e) {
        // 抛给 Pi，它以失败的工具结果回给模型；非 Error 的异常补成 Error，口径同 MCP
        throw e instanceof Error ? e : new Error(`调用失败：${String(e)}`);
      }
      const details: WenjiToolDetails = { tool: def.name, result, pageChanges: pageChangesOf(def.name, args, result) };
      return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }], details };
    },
  } as ToolDefinition;
}

export function createWenjiTools(lang: 'zh' | 'en', ports: DispatchPorts, override?: ToolOverride): ToolDefinition[] {
  return toolDefs(lang, { layout: 'mcp' }).map(def => toPiTool(def, ports, override));
}

export const WENJI_TOOL_NAMES: readonly string[] = toolDefs('zh', { layout: 'mcp' }).map(def => def.name);
