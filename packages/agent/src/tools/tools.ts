/**
 * tools.ts — 内置助手的深读工具接到 Pi 上（Agent 系统重构第 1 批：check_feeds、manage_feeds、transcribe_media、
 * import_file、check_maps；fetch_url 在 fetchUrl.ts）。
 *
 * 工具本身不改：说明、参数 schema 取 core 的 agentToolDefs（订阅两件和转写与 MCP 一字不差），执行走同一个分发
 * （@reading/mcp/dispatch：读的 app 开着问 app、没开查库；写的交给 app；import_file / check_maps 换成
 * manage_files import / browse_topics map）。
 * 页面卡片：write / edit 写 wiki 里的页面时由 codeTools.ts 调 pageChangesOf 认出「建了 / 改了哪一页」，放进
 * details.pageChanges，界面据此在回复末尾出页面卡片。bash 删改的不出卡片。
 */

import { agentToolDefs, splitToolImages, toolResultText, wikiFileKind, type McpToolDefOut } from '@reading/core/tools';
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

/**
 * 只读、可以和别的调用同时跑的工具；其余（写）一个一个来，同一页不会被两次调用同时改。
 * check_feeds 有了 mark 之后整件按顺序跑（Pi 只能按工具、不能按调用定并行）
 */
const PARALLEL_TOOLS: readonly string[] = ['check_maps'];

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

/**
 * 从一次 write / edit 调用认出页面变化：result 是 codeTools 给的 { path: wiki 相对路径, created: 写之前文件不在 }。
 * 只认 wiki 里的页面和速递（隐藏目录 .reading/ 等不算页面）；write 新文件 = create、已有 = edit，
 * edit 的定位取新写进去那段的第一行（同 anchorOf）。其余工具不出卡片。
 */
export function pageChangesOf(tool: string, args: Record<string, unknown>, result: unknown): PageChange[] {
  if (tool === 'import_file') return importPageChanges(result);
  if (tool !== 'write' && tool !== 'edit') return [];
  const r = asRecord(result);
  const path = str(r.path);
  const kind = path ? wikiFileKind(path) : null;
  if (kind !== 'page' && kind !== 'digest') return [];
  const title = path.split('/').pop()!.replace(/\.md$/i, '');
  const change: PageChange = { action: tool === 'write' && r.created === true ? 'create' : 'edit', path, title };
  if (kind === 'digest') change.kind = '速递';
  if (tool === 'edit') {
    const edits = Array.isArray(args.edits) ? args.edits.map(asRecord) : [args];
    const anchor = anchorOf({ new_text: str(edits[0]?.newText) });
    if (anchor) change.anchor = anchor;
  }
  return [change];
}

/** 新建了主题时的卡片：点开是主题页（索引里主题页的路径是「文件夹/主题.md」） */
export function topicChange(dir: string): PageChange {
  return { action: 'create', path: `${dir}/主题.md`, title: dir.split('/').pop() ?? dir, kind: '主题' };
}

/** import_file：新建的主题、存成页面的速递出卡片；导入的资料不出（资料在主题里看） */
function importPageChanges(result: unknown): PageChange[] {
  const r = asRecord(result);
  const changes: PageChange[] = [];
  if (r.created_topic === true && str(r.to)) changes.push(topicChange(str(r.to).split('/')[0]));
  const rows = Array.isArray(r.results) ? r.results.map(asRecord) : [];
  for (const row of rows) {
    const path = str(row.path);
    if (row.created_page !== true || !path) continue;
    changes.push({ action: 'create', path, title: str(row.title) || path.split('/').pop()!.replace(/\.md$/i, ''), kind: '速递' });
  }
  return changes;
}

/**
 * 换掉一次调用的执行：返回 Promise 就用它的结果、不走分发；返回 undefined 照常执行。
 * 评测台用它拦写入（dry 模式，含 write / edit 写 wiki）。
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
      const args = asRecord(params);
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
  return agentToolDefs(lang).map(def => toPiTool(def, ports, override, lang));
}

export const WENJI_TOOL_NAMES: readonly string[] = agentToolDefs('zh').map(def => def.name);
