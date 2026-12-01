/**
 * wikiModuleFence.ts — 自定义模块（interactiveModule）在 Markdown 里的无损写法，app 与 MCP 工具共用。
 *
 * ```reading-module {"version":1,"title":"时间线","format":"react","layout":"left","width":60,"component":{"id":"timeline","version":2},"state":{…}}
 * export function Pattern() { … }
 * ```
 *
 * - 信息串 = 围栏 + `reading-module` + 一个空格 + 单行 JSON；JSON 放除当前源码外的全部属性，键顺序固定。
 *   JSON 里的反引号一律写成 ```：CommonMark 的反引号围栏信息串里不许出现反引号。
 * - 块体 = 当前格式的源码原样（react 取 code，html 取 html），不转义。另一份源码（切过格式留下的）进 JSON。
 * - 围栏长度 = max(3, 源码里最长连续反引号 + 1)，源码里任何一行都不可能被当成闭围栏。
 *
 * - id（模块编号）与 permissions（权限声明）可选，空值不落盘；permissions 里认不得的权限名读写时都丢掉。
 *
 * 这里只管结构与 JSON：属性合不合法（大小上限、取值范围）由 app 侧 validateModuleAttrs 判。
 */

import { MODULE_ID_RE, normalizeModulePermissions } from './wikiModuleSpec.js';

export const MODULE_FENCE_LANG = 'reading-module';

/** 模块属性：形状与编辑器节点 attrs 一致，这里不做取值校验 */
export interface ModuleFenceAttrs {
  version?: unknown;
  title?: unknown;
  format?: unknown;
  layout?: unknown;
  width?: unknown;
  component?: unknown;
  html?: unknown;
  code?: unknown;
  state?: unknown;
  texts?: unknown;
  id?: unknown;
  permissions?: unknown;
  [key: string]: unknown;
}

/** 开围栏行：≥3 个反引号紧跟 `reading-module`，之后是空白 + 信息（可空）；信息串里不许有反引号 */
const OPEN_RE = new RegExp(String.raw`^(\`{3,})${MODULE_FENCE_LANG}(?:[ \t]+([^\`\n]*))?$`);

/** 当前格式的源码放哪个键：只有 react 用 code，其余（含缺省）都是 html */
function sourceKey(format: unknown): 'code' | 'html' {
  return format === 'react' ? 'code' : 'html';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 来自组件库的模块才写 component：至少要有字符串 id 与数字 version，空值（null、缺省）不落盘 */
function isComponentLike(value: unknown): boolean {
  return isPlainObject(value) && typeof value.id === 'string' && typeof value.version === 'number';
}

function longestBacktickRun(text: string): number {
  let max = 0;
  for (const m of text.matchAll(/`+/g)) max = Math.max(max, m[0].length);
  return max;
}

/** 属性 → 整段围栏块（不含末尾换行） */
export function serializeModuleFence(attrs: ModuleFenceAttrs): string {
  const key = sourceKey(attrs.format);
  const otherKey = key === 'code' ? 'html' : 'code';
  const source = typeof attrs[key] === 'string' ? attrs[key] as string : '';
  const meta: Record<string, unknown> = {
    version: attrs.version,
    title: attrs.title,
    format: attrs.format,
    layout: attrs.layout,
    width: attrs.width,
  };
  if (typeof attrs.id === 'string' && MODULE_ID_RE.test(attrs.id)) meta.id = attrs.id;
  const permissions = normalizeModulePermissions(attrs.permissions);
  if (permissions.length > 0) meta.permissions = permissions;
  if (isComponentLike(attrs.component)) meta.component = attrs.component;
  if (isPlainObject(attrs.state) && Object.keys(attrs.state).length > 0) meta.state = attrs.state;
  if (isPlainObject(attrs.texts) && Object.keys(attrs.texts).length > 0) meta.texts = attrs.texts;
  const other = attrs[otherKey];
  if (typeof other === 'string' && other) meta[otherKey] = other;
  const json = JSON.stringify(meta).replace(/`/g, '\\u0060');
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(source) + 1));
  const open = `${fence}${MODULE_FENCE_LANG} ${json}`;
  return source ? `${open}\n${source}\n${fence}` : `${open}\n${fence}`;
}

/** 闭围栏：一行只有 ≥ fenceLength 个反引号，允许行尾空白 */
function isCloseFence(line: string, fenceLength: number): boolean {
  const m = /^(`+)[ \t]*$/.exec(line);
  return !!m && m[1].length >= fenceLength;
}

/**
 * 整段围栏块（开围栏到闭围栏）→ 属性。结构不对、JSON 坏了、JSON 不是对象，
 * 或 JSON 里又写了一份当前格式的源码（与块体冲突），都返回 null。
 */
export function parseModuleFence(block: string): { attrs: ModuleFenceAttrs } | null {
  const lines = block.replace(/\n$/, '').split('\n');
  if (lines.length < 2) return null;
  const open = OPEN_RE.exec(lines[0]);
  if (!open || !isCloseFence(lines[lines.length - 1], open[1].length)) return null;
  // 块体中间不该再有闭围栏（否则不是一整块）
  const body = lines.slice(1, -1);
  if (body.some(line => isCloseFence(line, open[1].length))) return null;
  let meta: unknown;
  try {
    meta = JSON.parse(open[2] ?? '');
  } catch {
    return null;
  }
  if (!isPlainObject(meta)) return null;
  const key = sourceKey(meta.format);
  if (key in meta) return null;
  if (Array.isArray(meta.permissions)) meta.permissions = normalizeModulePermissions(meta.permissions);
  return { attrs: { ...meta, [key]: body.join('\n') } };
}

/**
 * src 以模块开围栏行开头时，返回到匹配闭围栏为止的整段原文（不含闭围栏后的换行）；
 * 不是模块围栏或没闭合返回 null。marked tokenizer 与整篇扫描共用。
 */
export function matchModuleFence(src: string): string | null {
  const firstEnd = src.indexOf('\n');
  if (firstEnd === -1) return null;
  const open = OPEN_RE.exec(src.slice(0, firstEnd));
  if (!open) return null;
  const fenceLength = open[1].length;
  let lineStart = firstEnd + 1;
  while (lineStart <= src.length) {
    const nl = src.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? src.length : nl;
    if (isCloseFence(src.slice(lineStart, lineEnd), fenceLength)) return src.slice(0, lineEnd);
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return null;
}

/** 普通围栏代码块的开围栏（反引号围栏的信息串里不许有反引号）。列表项里的代码块缩进可以超过三格，这里不限缩进 */
const CODE_OPEN_RE = /^ *(`{3,}(?=[^`]*$)|~{3,})/;

/** 带缩进的模块开围栏行：列表项里的模块整段带着列表缩进 */
const INDENTED_OPEN_RE = new RegExp(String.raw`^( *)(\`{3,})${MODULE_FENCE_LANG}(?:[ \t]+[^\`\n]*)?$`);

/**
 * src 以（可带空格缩进的）模块开围栏行开头时，返回到闭围栏行末为止的整段原文。
 * 闭围栏：缩进不超过开围栏、反引号不短于开围栏的一行。块体中间不检查（与 matchModuleFence 一致）。
 */
function matchIndentedModuleFence(src: string): string | null {
  const firstEnd = src.indexOf('\n');
  if (firstEnd === -1) return null;
  const open = INDENTED_OPEN_RE.exec(src.slice(0, firstEnd));
  if (!open) return null;
  const indent = open[1].length;
  const fenceLength = open[2].length;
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
 * 整篇 Markdown 里所有模块块的位置（start 是开围栏行首、含缩进；end 是闭围栏行末，不含换行）。
 * 认行首与列表项里带空格缩进的开围栏，不认引用块（`> ` 前缀）里的；跳过普通 ``` / ~~~ 代码块内部——
 * 代码块里举例的 reading-module 不算。
 */
export function findModuleFences(markdown: string): Array<{ start: number; end: number; raw: string }> {
  const out: Array<{ start: number; end: number; raw: string }> = [];
  /** 正在其中的普通代码块的围栏字符与长度 */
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
      const raw = line.trimStart().startsWith('```') ? matchIndentedModuleFence(markdown.slice(lineStart)) : null;
      if (raw) {
        out.push({ start: lineStart, end: lineStart + raw.length, raw });
        next = lineStart + raw.length + 1;
      } else {
        // 没闭合的模块开围栏按 CommonMark 也是一个代码块的开头（一直到文末）
        const open = CODE_OPEN_RE.exec(line);
        if (open) code = { char: open[1][0], length: open[1].length };
      }
    }
    lineStart = next;
  }
  return out;
}

/**
 * findModuleFences 找到的整段（可带列表缩进）→ 属性：每行去掉开围栏行那么多的前导空格再解析，
 * 结构或 JSON 不对返回 null。
 */
export function parseIndentedModuleFence(raw: string): { attrs: ModuleFenceAttrs } | null {
  const indent = /^ */.exec(raw)![0].length;
  if (indent === 0) return parseModuleFence(raw);
  return parseModuleFence(raw.split('\n').map(line => line.slice(Math.min(indent, /^ */.exec(line)![0].length))).join('\n'));
}

/** 任意前缀（空格、制表符、引用块的 `>`）后的模块开围栏 */
const COUNT_OPEN_RE = new RegExp(String.raw`^[ \t>]*(\`{3,})${MODULE_FENCE_LANG}(\s|$)`);
/** 任意前缀后的普通围栏代码块开围栏 / 闭围栏 */
const PREFIXED_CODE_OPEN_RE = /^[ \t>]*(`{3,}(?=[^`]*$)|~{3,})/;
const PREFIXED_CODE_CLOSE_RE = /^[ \t>]*(`+|~+)[ \t]*$/;

/**
 * 数整篇里的模块开围栏（含引用块里的、没闭合的），跳过普通代码块与模块块体内部。
 * 比 findModuleFences 宽：给写入前的防误删兜底用，宁多数不少数。
 */
export function countModuleFenceOpens(markdown: string): number {
  let count = 0;
  let code: { char: string; length: number } | null = null;
  for (const line of markdown.split('\n')) {
    if (code) {
      const close = PREFIXED_CODE_CLOSE_RE.exec(line);
      if (close && close[1][0] === code.char && close[1].length >= code.length) code = null;
      continue;
    }
    const module = COUNT_OPEN_RE.exec(line);
    if (module) {
      count += 1;
      code = { char: '`', length: module[1].length };
      continue;
    }
    const open = PREFIXED_CODE_OPEN_RE.exec(line);
    if (open) code = { char: open[1][0], length: open[1].length };
  }
  return count;
}
