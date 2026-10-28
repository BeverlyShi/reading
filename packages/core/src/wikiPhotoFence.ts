/**
 * wikiPhotoFence.ts — 总结页里的照片模块（photoModule）在 Markdown 里的写法，app 与 MCP 工具共用。
 *
 * ```reading-photos {"version":1}
 * {"album":"<照片集 bookId>","since":<ms>,"photos":["<photoId>",…],"groups":[{"name":"…","photos":[…]}]|null,"keep":[…]}
 * ```
 *
 * - 信息串放版本与排版（`{"version":1,"layout":"left","width":60}`，同 reading-module）：layout / width 是缺省值
 *   （居中整宽）时不写，老页面一个字节不变。块体 = 单行 JSON，键顺序固定（album / since / photos / groups / keep）。
 * - 照片不复制：模块只记用了照片集里的哪几张、顺序、分组与「保留」标记，图从照片集读。
 * - 结构、类型不对或多出未知键都算坏块（返回 null），由调用方原样保管，不悄悄丢信息。
 */

import { MODULE_LAYOUTS, MODULE_WIDTH_MAX, MODULE_WIDTH_MIN } from './wikiModuleSpec.js';

export const PHOTO_FENCE_LANG = 'reading-photos';

export type PhotoModuleLayout = 'block' | 'left' | 'right';

export interface PhotoModuleGroup {
  name: string;
  photos: string[];
}

export interface PhotoModuleAttrs {
  version: 1;
  /** 照片集（books 里 format='photos' 的一行）的 id */
  album: string;
  /** 上次对齐照片集的时间（ms）：照片集里比它新的照片在模块顶上提示「加进来」 */
  since: number;
  /** 模块里的照片 id，按显示顺序 */
  photos: string[];
  /** 分组；null = 按拍摄日分段 */
  groups: PhotoModuleGroup[] | null;
  /** 标了「保留」的照片 id */
  keep: string[];
  /** 排版：居中整块 / 靠左 / 靠右（文字绕排），同自定义模块 */
  layout: PhotoModuleLayout;
  /** 占正文宽的百分比（25–100） */
  width: number;
}

export const PHOTO_LAYOUT_DEFAULT: PhotoModuleLayout = 'block';
export const PHOTO_WIDTH_DEFAULT = 100;
const META_KEYS = new Set(['version', 'layout', 'width']);

const BODY_KEYS = new Set(['album', 'since', 'photos', 'groups', 'keep']);
const GROUP_KEYS = new Set(['name', 'photos']);

/** 开围栏行：≥3 个反引号紧跟 `reading-photos`，之后是空白 + 信息（可空）；信息串里不许有反引号 */
const OPEN_RE = new RegExp(String.raw`^(\`{3,})${PHOTO_FENCE_LANG}(?:[ \t]+([^\`\n]*))?$`);
/** 带缩进的开围栏行：列表项里的模块整段带着列表缩进 */
const INDENTED_OPEN_RE = new RegExp(String.raw`^( *)(\`{3,})${PHOTO_FENCE_LANG}(?:[ \t]+[^\`\n]*)?$`);
/** 普通围栏代码块的开围栏（同 wikiModuleFence：反引号围栏的信息串里不许有反引号） */
const CODE_OPEN_RE = /^ *(`{3,}(?=[^`]*$)|~{3,})/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/** 闭围栏：一行只有 ≥ fenceLength 个反引号，允许行尾空白 */
function isCloseFence(line: string, fenceLength: number): boolean {
  const m = /^(`+)[ \t]*$/.exec(line);
  return !!m && m[1].length >= fenceLength;
}

/** 属性 → 整段围栏块（不含末尾换行） */
export function serializePhotoFence(attrs: PhotoModuleAttrs): string {
  const body = {
    album: attrs.album,
    since: attrs.since,
    photos: attrs.photos,
    groups: attrs.groups ? attrs.groups.map(group => ({ name: group.name, photos: group.photos })) : null,
    keep: attrs.keep,
  };
  const meta: Record<string, unknown> = { version: 1 };
  if (attrs.layout !== PHOTO_LAYOUT_DEFAULT) meta.layout = attrs.layout;
  if (attrs.width !== PHOTO_WIDTH_DEFAULT) meta.width = attrs.width;
  return `\`\`\`${PHOTO_FENCE_LANG} ${JSON.stringify(meta)}\n${JSON.stringify(body)}\n\`\`\``;
}

/** 信息串 + 块体 JSON → 属性；类型不对、多出未知键返回 null。groups / keep / layout / width 缺省按 null / [] / 居中 / 整宽补 */
function photoAttrsFromJson(meta: unknown, body: unknown): PhotoModuleAttrs | null {
  if (!isPlainObject(meta) || meta.version !== 1 || Object.keys(meta).some(key => !META_KEYS.has(key))) return null;
  const layout = meta.layout ?? PHOTO_LAYOUT_DEFAULT;
  const width = meta.width ?? PHOTO_WIDTH_DEFAULT;
  if (typeof layout !== 'string' || !MODULE_LAYOUTS.includes(layout)) return null;
  if (typeof width !== 'number' || !Number.isFinite(width) || width < MODULE_WIDTH_MIN || width > MODULE_WIDTH_MAX) return null;
  if (!isPlainObject(body) || Object.keys(body).some(key => !BODY_KEYS.has(key))) return null;
  const { album, since, photos } = body;
  const groups = body.groups ?? null;
  const keep = body.keep ?? [];
  if (typeof album !== 'string' || !album.trim()) return null;
  if (typeof since !== 'number' || !Number.isFinite(since)) return null;
  if (!isStringList(photos) || !isStringList(keep)) return null;
  if (groups !== null) {
    if (!Array.isArray(groups)) return null;
    for (const group of groups) {
      if (!isPlainObject(group) || Object.keys(group).some(key => !GROUP_KEYS.has(key))) return null;
      if (typeof group.name !== 'string' || !isStringList(group.photos)) return null;
    }
  }
  return {
    version: 1,
    album,
    since,
    photos: [...photos],
    groups: groups ? (groups as PhotoModuleGroup[]).map(group => ({ name: group.name, photos: [...group.photos] })) : null,
    keep: [...keep],
    layout: layout as PhotoModuleLayout,
    width,
  };
}

/**
 * 整段围栏块（开围栏到闭围栏，可带列表缩进）→ 属性。结构不对、JSON 坏了、类型不对或有未知键都返回 null。
 */
export function parsePhotoFence(block: string): PhotoModuleAttrs | null {
  const indent = /^ */.exec(block)![0].length;
  const lines = block.replace(/\n$/, '').split('\n')
    .map(line => (indent ? line.slice(Math.min(indent, /^ */.exec(line)![0].length)) : line));
  if (lines.length < 2) return null;
  const open = OPEN_RE.exec(lines[0]);
  if (!open || !isCloseFence(lines[lines.length - 1], open[1].length)) return null;
  const inner = lines.slice(1, -1);
  if (inner.some(line => isCloseFence(line, open[1].length))) return null;
  try {
    return photoAttrsFromJson(JSON.parse(open[2] ?? ''), JSON.parse(inner.join('\n')));
  } catch {
    return null;
  }
}

/**
 * src 以照片模块开围栏行开头时，返回到匹配闭围栏为止的整段原文（不含闭围栏后的换行）；
 * 不是照片模块围栏或没闭合返回 null。marked tokenizer 用。
 */
export function matchPhotoFence(src: string): string | null {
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
 * 整篇 Markdown 里所有照片模块块的位置（start 是开围栏行首、含缩进；end 是闭围栏行末，不含换行）。
 * 与 findModuleFences 同一套口径：认行首与列表项里带缩进的，不认引用块里的，跳过普通代码块内部
 * （reading-module 块在这里也只是一个普通代码块）。
 */
export function findPhotoFences(markdown: string): Array<{ start: number; end: number; raw: string }> {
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
