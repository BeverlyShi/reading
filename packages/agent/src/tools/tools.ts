/**
 * tools.ts — 六件工具接到 Pi 上。
 *
 * 工具本身不改：说明、参数 schema 和 MCP / 评测台一字不差（@reading/core/tools），执行走同一个分发
 * （@reading/mcp/dispatch：读的 app 开着问 app、没开查库；写 wiki 的一律交给 app）。这里只多做一件事：
 * 从结果里认出「建了 / 改了 / 删了哪一页」，放进 details.pageChanges，界面据此在回复末尾出页面卡片。
 */

import { splitToolImages, toolDefs, toolResultText, type McpToolDefOut } from '@reading/core/tools';
import type { DispatchPorts } from '@reading/mcp/dispatch';
import { execute } from '@reading/mcp/dispatch';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import type { PageChange, PageChangeAction } from '@reading/core/agent';

export type { PageChange, PageChangeAction };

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
  // manage_files 删掉的页面也出卡片（同改版前 edit_page 的 delete）；替身、资料、文件夹不算页面
  if (tool === 'manage_files' && str(r.action) === 'delete') {
    const rows = Array.isArray(r.results) ? r.results.map(asRecord) : [];
    return rows
      .filter(row => ['已删除', 'deleted'].includes(str(row.status)) && ['页面', 'Page'].includes(str(row.type)) && str(row.path))
      .map(row => ({ action: 'delete' as const, path: str(row.path), title: str(row.path).split('/').pop()!.replace(/\.md$/i, '') }));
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

/** 当前模型看不了图时，丢掉图片后补的那句（只有 V4.1 Flash 收图片） */
export function imagesDroppedNote(lang: 'zh' | 'en'): string {
  return lang === 'en'
    ? 'The current model cannot view images, so the image was left out. Switch to V4.1 Flash to see it.'
    : '当前模型看不了图片，这张图没有给出。换成 V4.1 Flash 才能看。';
}

/**
 * 工具结果 → Pi 的内容块：先一段文字（去掉 images 的结果），再每张图一个 ImageContent。
 * 当前模型不收图片（模型目录里 input 不含 'image'，如 V4 Pro）就丢掉图片、在文字后补一句换模型；
 * 不知道当前模型时照常带图。
 */
export function toPiContent(
  result: unknown,
  modelInput: readonly string[] | undefined,
  lang: 'zh' | 'en',
): { content: Array<TextContent | ImageContent>; result: unknown } {
  const split = splitToolImages(result);
  const text: TextContent = { type: 'text', text: toolResultText(split.result) };
  if (split.images.length === 0) return { content: [text], result: split.result };
  if (modelInput && !modelInput.includes('image')) {
    return { content: [text, { type: 'text', text: imagesDroppedNote(lang) }], result: split.result };
  }
  const images: ImageContent[] = split.images.map(image => ({ type: 'image', data: image.data, mimeType: image.mime }));
  return { content: [text, ...images], result: split.result };
}

export function toPiTool(def: McpToolDefOut, ports: DispatchPorts, override?: ToolOverride, lang: 'zh' | 'en' = 'zh'): ToolDefinition {
  return {
    name: def.name,
    label: def.name,
    description: def.description,
    parameters: Type.Unsafe<Record<string, unknown>>(def.inputSchema),
    executionMode: PARALLEL_TOOLS.includes(def.name) ? 'parallel' : 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      // 内置助手写的速递记成 builtin（MCP 那边的默认是定时任务）
      const args = def.name === 'edit_page' ? { ...asRecord(params), generator: 'builtin' } : asRecord(params);
      let result: unknown;
      try {
        result = await (override?.(def.name, args) ?? execute(def.name, args, ports));
      } catch (e) {
        // 抛给 Pi，它以失败的工具结果回给模型；非 Error 的异常补成 Error，口径同 MCP
        throw e instanceof Error ? e : new Error(`调用失败：${String(e)}`);
      }
      // 图片只进内容块给模型看，details 里的结果去掉 base64（界面与评测用不上，也别撑大会话文件）
      const out = toPiContent(result, ctx?.model?.input, lang);
      const details: WenjiToolDetails = { tool: def.name, result: out.result, pageChanges: pageChangesOf(def.name, args, out.result) };
      return { content: out.content, details };
    },
  } as ToolDefinition;
}

export function createWenjiTools(lang: 'zh' | 'en', ports: DispatchPorts, override?: ToolOverride): ToolDefinition[] {
  return toolDefs(lang, { layout: 'mcp' }).map(def => toPiTool(def, ports, override, lang));
}

export const WENJI_TOOL_NAMES: readonly string[] = toolDefs('zh', { layout: 'mcp' }).map(def => def.name);
