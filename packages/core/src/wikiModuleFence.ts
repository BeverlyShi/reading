/**
 * wikiModuleFence.ts — 自定义模块（interactiveModule）在 Markdown 里的无损写法，app 与 MCP 工具共用。
 *
 * ```reading-module {"version":1,"title":"时间线","format":"react","layout":"left","width":60,"state":{…}}
 * export function Pattern() { … }
 * ```
 *
 * - 信息串 = 围栏 + `reading-module` + 一个空格 + 单行 JSON；JSON 放除当前源码外的全部属性，键顺序固定。
 *   JSON 里的反引号一律写成 ```：CommonMark 的反引号围栏信息串里不许出现反引号。
 * - 块体 = 当前格式的源码原样（react 取 code，html 取 html），不转义。另一份源码（切过格式留下的）进 JSON。
 * - 围栏长度 = max(3, 源码里最长连续反引号 + 1)，源码里任何一行都不可能被当成闭围栏。
 *
 * 这里只管结构与 JSON：属性合不合法（大小上限、取值范围）由 app 侧 validateModuleAttrs 判。
 */

export const MODULE_FENCE_LANG = 'reading-module';

/** 模块属性：形状与编辑器节点 attrs 一致，这里不做取值校验 */
export interface ModuleFenceAttrs {
  version?: unknown;
  title?: unknown;
  format?: unknown;
  layout?: unknown;
  width?: unknown;
  html?: unknown;
  code?: unknown;
  state?: unknown;
  texts?: unknown;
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

/** 普通围栏代码块的开围栏（CommonMark：至多三格缩进；反引号围栏的信息串里不许有反引号） */
const CODE_OPEN_RE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;

/**
 * 整篇 Markdown 里所有模块块的位置（end 是闭围栏行末，不含换行）。
 * 只认行首的开围栏，跳过普通 ``` / ~~~ 代码块内部——代码块里举例的 reading-module 不算。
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
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
      if (close && close[1][0] === code.char && close[1].length >= code.length) code = null;
    } else {
      const raw = line.startsWith('```') ? matchModuleFence(markdown.slice(lineStart)) : null;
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
