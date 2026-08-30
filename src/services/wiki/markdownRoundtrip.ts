/**
 * markdownRoundtrip — wiki 编辑器的 markdown ↔ 编辑器文档 双向转换（所见即所得 · 批 1）
 *
 * 磁盘 markdown 是唯一事实源：编辑器打开时 markdown→文档，保存时文档→markdown，这一趟不许
 * 改动没被编辑过的字节（审查引擎和 git 历史都按文本逐块比对）。基于 @tiptap/markdown，另加三件事：
 * ① 关掉它默认的文本转义与 HTML 实体编码——不然 `[[页面]]` 会被写成 `\[\[页面\]\]`；
 * ② 批 1 认不出的语法（`:::` 容器块、`$` 公式、`[[链接]]`、块级 HTML）整块收进原样节点，序列化逐字吐回；
 * ③ 表格记住原始文本，单元格没改过就照原样写回，不重排列宽。
 *
 * 编辑器（WikiEditor）与往返测试共用这里的扩展表，转换只有这一个出入口。
 */

import {
  Extension,
  Node,
  mergeAttributes,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownToken,
  type RenderContext,
} from '@tiptap/react';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { ListItem, TaskItem, TaskList, getListMarker } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';

// @tiptap/markdown 序列化文本节点时无条件做两件我们担不起的事：HTML 实体编码（`<` → `&lt;`）
// 和反斜杠转义（`snake_case` → `snake\_case`）。两者都没有开关，方法本身还是 private，
// 只能在原型上换掉。代价是用户手打的 `*` 之类不再自动转义——磁盘 markdown 是事实源，
// 宁可保真也不替用户改写。
(MarkdownManager.prototype as unknown as Record<string, unknown>).encodeTextForMarkdown =
  (text: string) => text;

// ── 原样保管的语法 ────────────────────────────────────────────────────────

/** `:::card` / `:::grid{cols=2}` 这类开围栏；单独一行的 `:::` 是闭围栏 */
const CONTAINER_OPEN = /^:::+\S/;
const CONTAINER_CLOSE = /^:::+[ \t]*$/;

/** 容器块可以嵌套（grid 里放 card），按围栏配对数出整块 */
function matchContainer(src: string): string | null {
  const lines = src.split('\n');
  if (!CONTAINER_OPEN.test(lines[0])) return null;
  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (CONTAINER_CLOSE.test(lines[i])) {
      depth -= 1;
      if (depth === 0) return lines.slice(0, i + 1).join('\n');
    } else if (CONTAINER_OPEN.test(lines[i])) {
      depth += 1;
    }
  }
  return null; // 围栏没闭合，不认，退回让 marked 当普通段落
}

/** 块级公式：`$$` 开头，且闭合的 `$$` 之后该行没有别的正文（否则是行内公式） */
function matchBlockMath(src: string): string | null {
  if (!src.startsWith('$$')) return null;
  const end = src.indexOf('$$', 2);
  if (end === -1) return null;
  if (!/^[ \t]*(\n|$)/.test(src.slice(end + 2))) return null;
  return src.slice(0, end + 2);
}

/** 行内公式：`$` 后不许紧跟空白，闭合 `$` 前也不许是空白（免得把 `$100 和 $200` 当公式） */
function matchInlineMath(src: string): string | null {
  if (!src.startsWith('$') || src.startsWith('$$')) return null;
  const m = /^\$(?!\s)((?:\\.|[^$\n\\])+)\$/.exec(src);
  if (!m || /\s$/.test(m[1])) return null;
  return m[0];
}

/** `[[页面]]` / `[[页面|别名]]`：批 1 不渲染，但也不能被 marked 的强调配对拆掉 */
function matchWikiLink(src: string): string | null {
  const m = /^\[\[[^[\]\n]+\]\]/.exec(src);
  return m ? m[0] : null;
}

/**
 * 反斜杠转义与 HTML 实体：marked 在自己的 inline 分支里就把 `\[` 拆成 `[`、把 `&amp;` 解成 `&`
 * （@tiptap/markdown 硬编码处理这两种 token，扩展插不进去），我们不再做转义输出，
 * 于是只能抢在 marked 之前把这两种写法整段收下。
 */
function matchLiteralEntity(src: string): string | null {
  const m = /^(?:\\[!-/:-@[-`{-~]|&(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/.exec(src);
  return m ? m[0] : null;
}

/**
 * 原样块：容器块、块级公式、块级 HTML。做成 code 型 textblock（同代码块）而不是 atom，
 * 用户在编辑器里还能直接改这几行源码，批 2 再给它们做富渲染。
 */
const WikiRawBlock = Node.create({
  name: 'wikiRawBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,
  whitespace: 'pre',

  parseHTML() {
    return [{ tag: 'div[data-wiki-raw-block]', preserveWhitespace: 'full' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-wiki-raw-block': '' }), 0];
  },

  markdownTokenizer: {
    name: 'wikiRawBlock',
    level: 'block',
    start: (src: string) => {
      const m = /^(:::|\$\$)/m.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string) => {
      const text = matchContainer(src) ?? matchBlockMath(src);
      if (!text) return;
      // raw 要连上块尾的换行，marked 靠它推进游标
      const tail = /^[ \t]*\n?/.exec(src.slice(text.length))?.[0] ?? '';
      return { type: 'wikiRawBlock', raw: text + tail, text };
    },
  },

  parseMarkdown: token => ({
    type: 'wikiRawBlock',
    content: [{ type: 'text', text: token.text ?? token.raw ?? '' }],
  }),

  renderMarkdown: (node: JSONContent) =>
    (node.content ?? []).map(child => child.text ?? '').join(''),
});

/** 原样行内片段：行内公式、`[[链接]]`、行内 HTML。批 1 只保证不被改写，整块进出。 */
const WikiRawInline = Node.create({
  name: 'wikiRawInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      raw: {
        default: '',
        parseHTML: element => element.getAttribute('data-raw') ?? element.textContent ?? '',
        renderHTML: attributes => ({ 'data-raw': String(attributes.raw ?? '') }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-wiki-raw-inline]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-wiki-raw-inline': '' }),
      String(node.attrs.raw ?? ''),
    ];
  },

  markdownTokenizer: {
    name: 'wikiRawInline',
    level: 'inline',
    start: (src: string) => {
      const m = /\$|\[\[|\\|&/.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string) => {
      const raw = matchInlineMath(src) ?? matchWikiLink(src) ?? matchLiteralEntity(src);
      if (!raw) return;
      return { type: 'wikiRawInline', raw, text: raw };
    },
  },

  parseMarkdown: token => ({ type: 'wikiRawInline', attrs: { raw: token.raw ?? '' } }),

  renderMarkdown: (node: JSONContent) => String(node.attrs?.raw ?? ''),
});

/**
 * HTML 片段：marked 会把它单独成 token，默认按 schema 解析会把标签吃掉
 * （`<div align="center">居中</div>` 只剩「居中」），这里接管成原样节点。
 */
const WikiRawHtml = Extension.create({
  name: 'wikiRawHtml',
  markdownTokenName: 'html',
  parseMarkdown: token => {
    const raw = (token.raw ?? '').replace(/\n+$/, '');
    if (!raw) return [];
    return token.block === false
      ? { type: 'wikiRawInline', attrs: { raw } }
      : { type: 'wikiRawBlock', content: [{ type: 'text', text: raw }] };
  },
});

// ── 列表 ──────────────────────────────────────────────────────────────────

/** 与官方 ListItem 同一套标记推导（`- ` / `1. ` / 罗马数字） */
function listItemMarker(ctx?: RenderContext): string {
  if (ctx?.parentType !== 'orderedList') return '- ';
  const parentAttrs = ctx.meta?.parentAttrs as { start?: number; type?: string } | undefined;
  const start = parentAttrs?.start || 1;
  return getListMarker(parentAttrs?.type, start - 1 + (ctx.index || 0), '. ');
}

/**
 * 官方 ListItem 把子块一律缩进 2 格，有序列表的子列表因此从 `   1.` 掉成 `  1.`——
 * CommonMark 下这已经不算嵌套了（内容列是 3），reader 侧会渲染成两个平级列表。
 * 这里改成按标记宽度缩进，其余照抄官方的 renderNestedMarkdownContent。
 */
const WikiListItem = ListItem.extend({
  renderMarkdown: (node: JSONContent, helpers, ctx) => {
    const children = node.content ?? [];
    if (children.length === 0) return listItemMarker(ctx);
    const marker = listItemMarker(ctx);
    const pad = ' '.repeat(marker.length);
    const [first, ...rest] = children;
    let out = `${marker}${helpers.renderChildren([first])}`;
    rest.forEach((child, index) => {
      const rendered = helpers.renderChild?.(child, index + 1) ?? helpers.renderChildren([child]);
      const indented = rendered
        .split('\n')
        .map(line => (line ? pad + line : line))
        .join('\n');
      out += child.type === 'paragraph' ? `\n\n${indented}` : `\n${indented}`;
    });
    return out;
  },
});

// ── 图片 ──────────────────────────────────────────────────────────────────

/**
 * StarterKit 不带图片节点，缺了它 `![图](a.png)` 会在解析时整个丢掉。
 * 批 1 只求进出无损，本地图片的真实预览（要走 Rust 读盘，见 WikiMarkdown）留给批 2。
 */
const WikiImage = Node.create({
  name: 'image',
  group: 'inline',
  inline: true,
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: '' },
      alt: { default: null },
      title: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes)];
  },

  markdownTokenName: 'image',

  parseMarkdown: token => ({
    type: 'image',
    attrs: {
      src: token.href ?? '',
      alt: token.text ?? null,
      title: token.title ?? null,
    },
  }),

  renderMarkdown: (node: JSONContent) => {
    const attrs = node.attrs ?? {};
    const title = attrs.title ? ` "${String(attrs.title)}"` : '';
    return `![${String(attrs.alt ?? '')}](${String(attrs.src ?? '')}${title})`;
  },
});

// ── 表格 ──────────────────────────────────────────────────────────────────

type TableAlign = 'left' | 'center' | 'right' | null;

function normalizeAlign(value: unknown): TableAlign {
  return value === 'left' || value === 'center' || value === 'right' ? value : null;
}

/** 拆一行表格文本成单元格：去掉首尾竖线，按未被反斜杠转义的 `|` 切，再逐格 trim */
function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map(cell => cell.trim());
}

const SEPARATOR_CELL = /^:?-+:?$/;

/** 把一段表格源码归一成「单竖线单空格」的形状，用来判断它和当前节点是不是同一张表 */
function normalizeTableSource(src: string): string {
  return src
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => {
      const cells = splitTableRow(line);
      if (cells.length > 0 && cells.every(cell => SEPARATOR_CELL.test(cell))) {
        return `| ${cells.map(cell => cell.replace(/-+/, '---')).join(' | ')} |`;
      }
      return `| ${cells.join(' | ')} |`;
    })
    .join('\n');
}

function renderTableRow(cells: string[]): string {
  return `| ${cells.join(' | ')} |`;
}

/** 自己拼表格：官方的 renderTableToMarkdown 会补内边距、前后各加一个空行，属于重排 */
function renderTableCanonical(
  node: JSONContent,
  renderChildren: (nodes: JSONContent[]) => string,
): string {
  const rows = node.content ?? [];
  if (rows.length === 0) return '';
  const aligns: TableAlign[] = [];
  const texts = rows.map(row =>
    (row.content ?? []).map((cell, index) => {
      if (!aligns[index]) aligns[index] = normalizeAlign(cell.attrs?.align);
      // 单元格里换行在 markdown 表格里表达不出来，照官方的做法降级成 <br>
      return renderChildren(cell.content ?? [])
        .replace(/[ \t]*\r?\n[ \t]*/g, '<br>')
        .trim();
    }),
  );
  const columns = texts.reduce((max, row) => Math.max(max, row.length), 0);
  const fill = (row: string[]) =>
    Array.from({ length: columns }, (_, i) => row[i] ?? '');
  const hasHeader = (rows[0].content ?? []).some(cell => cell.type === 'tableHeader');
  const separator = Array.from({ length: columns }, (_, i) => {
    const align = aligns[i];
    if (align === 'left') return ':---';
    if (align === 'right') return '---:';
    if (align === 'center') return ':---:';
    return '---';
  });
  const out = [
    renderTableRow(fill(hasHeader ? texts[0] : Array.from({ length: columns }, () => ''))),
    renderTableRow(separator),
    ...(hasHeader ? texts.slice(1) : texts).map(row => renderTableRow(fill(row))),
  ];
  return out.join('\n');
}

/** 复用官方的表格解析，只往结果上多挂一份原始源码 */
const baseTableParseMarkdown = (
  Table as unknown as {
    config: {
      parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => JSONContent;
    };
  }
).config.parseMarkdown;

const WikiTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      // 原始表格源码。序列化时若单元格没被改过就照它原样写回，保住列宽/分隔线的写法
      wikiRaw: { default: null, rendered: false },
    };
  },

  parseMarkdown: (token, helpers) => {
    const node = baseTableParseMarkdown?.(token, helpers) as JSONContent;
    const raw = (token.raw ?? '').replace(/\n+$/, '');
    return { ...node, attrs: { ...node.attrs, wikiRaw: raw } };
  },

  renderMarkdown: (node: JSONContent, helpers) => {
    const canonical = renderTableCanonical(node, nodes => helpers.renderChildren(nodes));
    const raw = node.attrs?.wikiRaw;
    if (typeof raw === 'string' && raw && normalizeTableSource(raw) === canonical) return raw;
    return canonical;
  },
});

// ── 对外出入口 ────────────────────────────────────────────────────────────

/** 编辑器与往返测试共用的扩展表：schema 与 markdown 转换必须同一套，否则往返就不成立 */
export const wikiMarkdownExtensions = [
  StarterKit.configure({
    // 尾随空段落只是编辑器的点击落脚点，会污染序列化结果
    trailingNode: false,
    // 缩进宽度由 WikiListItem 自己按标记宽度算，这里只管代码块等其余场合
    listItem: false,
    // wiki 里链接靠 `[[]]` 与普通 markdown 链接，不需要自动识别裸 URL
    link: { openOnClick: false, autolink: false },
  }),
  WikiListItem,
  TaskList,
  TaskItem.configure({ nested: true }),
  WikiTable,
  TableRow,
  TableHeader,
  TableCell,
  WikiImage,
  WikiRawBlock,
  WikiRawInline,
  WikiRawHtml,
];

let manager: MarkdownManager | null = null;

function getManager(): MarkdownManager {
  if (!manager) manager = new MarkdownManager({ extensions: wikiMarkdownExtensions });
  return manager;
}

/** markdown → 编辑器文档（正文，不含 frontmatter） */
export function markdownToDoc(markdown: string): JSONContent {
  return getManager().parse(markdown);
}

/**
 * 编辑器文档 → markdown。只清两样东西：列表/引用块渲染器给空行补上的缩进与 `> ` 前缀，
 * 以及文末的空行。正文里的行尾双空格是硬换行，必须留着，所以只处理整行都是空白/`>` 的行。
 */
export function docToMarkdown(doc: JSONContent): string {
  return getManager()
    .serialize(doc)
    .replace(/^([ \t>]*?)[ \t]+$/gm, '$1')
    .replace(/\s+$/, '');
}

/** 往返一趟，供测试与排查用 */
export function roundtripMarkdown(markdown: string): string {
  return docToMarkdown(markdownToDoc(markdown));
}
