/**
 * wikiAppFence.ts — 页面里嵌的内置应用视窗（appModule）在 Markdown 里的写法，app 与 MCP 工具共用。
 *
 * ```reading-app {"version":1,"app":"notes","project":null,"layout":"block","width":100}
 * ```
 *
 * - 应用的数据存在库里（app_records / app_projects，见迁移 v109），块里只记「看哪个应用、哪个项目、怎么排」，
 *   所以块体为空；把块从页面删掉，数据不丢。
 * - 信息串 = 单行 JSON，五个键都写、顺序固定（version / app / project / layout / width）。读的时候
 *   project / layout / width 缺省按 null / 居中 / 整宽补。
 * - app 是应用标识（[a-z0-9-]，1–40 个字符）；project 是项目 id 或 null（= 不分项目）；
 *   layout / width 同自定义模块（width 为 25–100 的整数）。
 * - 结构、类型不对、多出未知键或块体里有字，都算坏块（返回 null），由调用方原样保管，不悄悄丢信息。
 */

import { MODULE_LAYOUTS, MODULE_WIDTH_MAX, MODULE_WIDTH_MIN } from './wikiModuleSpec.js';

export const APP_FENCE_LANG = 'reading-app';

export type AppModuleLayout = 'block' | 'left' | 'right';

export interface AppModuleAttrs {
  version: 1;
  /** 应用标识，如 'notes' */
  app: string;
  /** 应用里的项目 id；null = 不分项目 */
  project: string | null;
  /** 排版：居中整块 / 靠左 / 靠右（文字绕排），同自定义模块 */
  layout: AppModuleLayout;
  /** 占正文宽的百分比（25–100 的整数） */
  width: number;
}

export const APP_LAYOUT_DEFAULT: AppModuleLayout = 'block';
export const APP_WIDTH_DEFAULT = 100;
const META_KEYS = new Set(['version', 'app', 'project', 'layout', 'width']);
const APP_ID_RE = /^[a-z0-9-]{1,40}$/;

/** 开围栏行：≥3 个反引号紧跟 `reading-app`，之后是空白 + 信息（可空）；信息串里不许有反引号 */
const OPEN_RE = new RegExp(String.raw`^(\`{3,})${APP_FENCE_LANG}(?:[ \t]+([^\`\n]*))?$`);
/** 带缩进的开围栏行：列表项里的块整段带着列表缩进 */
const INDENTED_OPEN_RE = new RegExp(String.raw`^( *)(\`{3,})${APP_FENCE_LANG}(?:[ \t]+[^\`\n]*)?$`);
/** 普通围栏代码块的开围栏（同 wikiModuleFence：反引号围栏的信息串里不许有反引号） */
const CODE_OPEN_RE = /^ *(`{3,}(?=[^`]*$)|~{3,})/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 闭围栏：一行只有 ≥ fenceLength 个反引号，允许行尾空白 */
function isCloseFence(line: string, fenceLength: number): boolean {
  const m = /^(`+)[ \t]*$/.exec(line);
  return !!m && m[1].length >= fenceLength;
}

/** 应用标识是否合法（[a-z0-9-]，1–40 个字符） */
export function isAppId(value: unknown): value is string {
  return typeof value === 'string' && APP_ID_RE.test(value);
}

/** 属性 → 整段围栏块（不含末尾换行） */
export function serializeAppFence(attrs: AppModuleAttrs): string {
  const meta = {
    version: 1,
    app: attrs.app,
    project: attrs.project,
    layout: attrs.layout,
    width: attrs.width,
  };
  return `\`\`\`${APP_FENCE_LANG} ${JSON.stringify(meta)}\n\`\`\``;
}

/** 信息串 JSON → 属性；类型不对、多出未知键返回 null */
function appAttrsFromJson(meta: unknown): AppModuleAttrs | null {
  if (!isPlainObject(meta) || meta.version !== 1 || Object.keys(meta).some(key => !META_KEYS.has(key))) return null;
  const { app } = meta;
  const project = meta.project ?? null;
  const layout = meta.layout ?? APP_LAYOUT_DEFAULT;
  const width = meta.width ?? APP_WIDTH_DEFAULT;
  if (!isAppId(app)) return null;
  if (project !== null && (typeof project !== 'string' || !project)) return null;
  if (typeof layout !== 'string' || !MODULE_LAYOUTS.includes(layout)) return null;
  if (typeof width !== 'number' || !Number.isInteger(width) || width < MODULE_WIDTH_MIN || width > MODULE_WIDTH_MAX) return null;
  return { version: 1, app, project, layout: layout as AppModuleLayout, width };
}

/**
 * 整段围栏块（开围栏到闭围栏，可带列表缩进）→ 属性。结构不对、JSON 坏了、类型不对、有未知键或块体里有字都返回 null。
 */
export function parseAppFence(block: string): AppModuleAttrs | null {
  const indent = /^ */.exec(block)![0].length;
  const lines = block.replace(/\n$/, '').split('\n')
    .map(line => (indent ? line.slice(Math.min(indent, /^ */.exec(line)![0].length)) : line));
  if (lines.length < 2) return null;
  const open = OPEN_RE.exec(lines[0]);
  if (!open || !isCloseFence(lines[lines.length - 1], open[1].length)) return null;
  if (lines.slice(1, -1).some(line => line.trim())) return null;
  try {
    return appAttrsFromJson(JSON.parse(open[2] ?? ''));
  } catch {
    return null;
  }
}

/**
 * src 以应用块开围栏行开头时，返回到匹配闭围栏为止的整段原文（不含闭围栏后的换行）；
 * 不是应用块围栏或没闭合返回 null。marked tokenizer 用。
 */
export function matchAppFence(src: string): string | null {
  const firstEnd = src.indexOf('\n');
  if (firstEnd === -1) return null;
  const open = OPEN_RE.exec(src.slice(0, firstEnd));
  if (!open) return null;
  return matchClose(src, firstEnd, 0, open[1].length);
}

/** 从开围栏行之后找闭围栏（缩进不超过开围栏、反引号不短于开围栏），返回到闭围栏行末的整段 */
function matchClose(src: string, firstEnd: number, indent: number, fenceLength: number): string | null {
  let lineStart = firstEnd + 1;
  while (lineStart <= src.length) {
    const nl = src.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? src.length : nl;
    const line = src.slice(lineStart, lineEnd);
    const lead = /^ */.exec(line)![0].length;
    if (lead <= indent && isCloseFence(line.slice(lead), fenceLength)) return src.slice(0, lineEnd);
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return null;
}

/**
 * 整篇 Markdown 里所有应用块的位置（start 是开围栏行首、含缩进；end 是闭围栏行末，不含换行）。
 * 与 findPhotoFences 同一套口径：认行首与列表项里带缩进的，不认引用块里的，跳过普通代码块内部。
 */
export function findAppFences(markdown: string): Array<{ start: number; end: number; raw: string }> {
  const out: Array<{ start: number; end: number; raw: string }> = [];
  let code: { char: string; length: number } | null = null;
  let lineStart = 0;
  while (lineStart < markdown.length) {
    const nl = markdown.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? markdown.length : nl;
    const line = markdown.slice(lineStart, lineEnd);
    let next = nl === -1 ? markdown.length : nl + 1;
    if (code) {
      const close = /^ *(`+|~+)[ \t]*$/.exec(line);
      if (close && close[1][0] === code.char && close[1].length >= code.length) code = null;
    } else {
      const open = INDENTED_OPEN_RE.exec(line);
      const raw = open && nl !== -1
        ? matchClose(markdown.slice(lineStart), nl - lineStart, open[1].length, open[2].length)
        : null;
      if (raw) {
        out.push({ start: lineStart, end: lineStart + raw.length, raw });
        next = lineStart + raw.length + 1;
      } else {
        const fence = CODE_OPEN_RE.exec(line);
        if (fence) code = { char: fence[1][0], length: fence[1].length };
      }
    }
    lineStart = next;
  }
  return out;
}
