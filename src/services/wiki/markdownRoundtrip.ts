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
  getSchema,
  mergeAttributes,
  type AnyExtension,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownParseResult,
  type MarkdownRendererHelpers,
  type MarkdownToken,
  type RenderContext,
} from '@tiptap/react';
import type { Node as PMNode, NodeType } from '@tiptap/pm/model';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { ListItem, TaskItem, TaskList, getListMarker } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { BLOCK_ID_RE, BLOCK_ID_TAIL, isListBlock } from '@/services/wiki/blockIds';
import { WIKI_BLOCK_NAMES } from '@/services/wiki/remarkWikiBlocks';
import { WIKI_LINK_INNER } from '@reading/core/wikiMarkup';
import { findModuleFences } from '@reading/core/wikiModuleFence';
import { findPhotoFences } from '@reading/core/wikiPhotoFence';
import { InteractiveModule } from './interactiveModule';
import { PhotoModule } from './photoModule';
import { isImageSize, splitImageAlt } from './imageSize';
import { boundTokenizer, type TokenizerSpec } from './boundedTokenizers';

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

/**
 * 容器块可以嵌套（grid 里放 card），按围栏配对数出整块。
 * 每个块起点都会被调用，src 是剩下的整篇：先只看首行，逐行往下找闭围栏，不整篇切行（否则整篇解析是平方级）。
 */
function matchContainer(src: string): string | null {
  const firstEnd = src.indexOf('\n');
  if (!CONTAINER_OPEN.test(firstEnd === -1 ? src : src.slice(0, firstEnd))) return null;
  let depth = 0;
  let lineStart = 0;
  while (lineStart <= src.length) {
    const nl = src.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? src.length : nl;
    const line = src.slice(lineStart, lineEnd);
    if (CONTAINER_CLOSE.test(line)) {
      depth -= 1;
      if (depth === 0) return src.slice(0, lineEnd);
    } else if (CONTAINER_OPEN.test(line)) {
      depth += 1;
    }
    if (nl === -1) break;
    lineStart = nl + 1;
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
const WIKI_LINK_AT_START = new RegExp(String.raw`^\[\[${WIKI_LINK_INNER}\]\]`);
function matchWikiLink(src: string): string | null {
  const m = WIKI_LINK_AT_START.exec(src);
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
      const m = /^:::/m.exec(src);
      return m ? m.index : -1;
    },
    // 公式归 mathBlock、认得的容器块归 wikiContainer（都排在本节点之前）；
    // 这里只兜底剩下的——名字不认识的 `:::xxx`，原样留着不吞。
    tokenize: (src: string) => {
      const text = matchContainer(src);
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
    // 行内公式归 mathInline、`[[链接]]` 归 wikiLink，这里只剩转义与 HTML 实体
    start: (src: string) => {
      const m = /\\|&/.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string) => {
      const raw = matchLiteralEntity(src);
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

// ── wiki 链接 ─────────────────────────────────────────────────────────────

/**
 * 拆 `[[页面#^块id|别名]]`：竖线与 `#^块id` 都可无。名字与别名都去掉首尾空白，
 * 原文另存不受影响。带块 id 的是出处角标（段落引用 · 形态二），target 仍是纯页面名。
 */
export function parseWikiLinkParts(raw: string): {
  target: string;
  alias: string | null;
  blockId: string | null;
} {
  const inner = raw.slice(2, -2);
  const bar = inner.indexOf('|');
  const head = bar === -1 ? inner : inner.slice(0, bar);
  const alias = bar === -1 ? null : inner.slice(bar + 1).trim();
  const hash = head.indexOf('#^');
  const id = hash === -1 ? '' : head.slice(hash + 2).trim();
  return {
    target: (hash === -1 ? head : head.slice(0, hash)).trim(),
    alias,
    blockId: BLOCK_ID_RE.test(id) ? id : null,
  };
}

/**
 * 普通链接在正文里显示的那串字（别名优先，否则页名）。出处 / 书 / 订阅条目角标画成上标或图标，
 * 没有可读的文字，返回 null。与编辑器 NodeView（WikiLinkView）的分流同口径。
 */
export function wikiLinkLabel(attrs: Record<string, unknown>): string | null {
  if (attrs.blockId) return null;
  const target = String(attrs.target ?? '').trim();
  const alias = attrs.alias == null ? null : String(attrs.alias);
  if (alias != null) return alias;
  if (!target || /^(book|feed):/.test(target)) return null;
  return target;
}

/**
 * `[[页面]]` / `[[页面|别名]]`：原子节点，序列化只吐原文 `raw`——target/alias 仅供
 * NodeView 显示与跳转用，绝不参与反拼（用户写的空格、大小写都得原样留着）。
 */
export const WikiLink = Node.create({
  name: 'wikiLink',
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
      target: { default: '' },
      alias: { default: null },
      // 原生主题中记录从哪本书选取；不改变知识页的唯一身份。
      bookId: { default: null },
      // 有块 id = 出处角标：指向源页面的某一段（NodeView 据此画成上标序号）
      blockId: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-wiki-link]' }];
  },

  // HTML 里的文字（复制到外部富文本编辑器时看到的）与纯文本都给读者看到的那串字：普通链接是
  // 别名或页名，不是 `[[…]]` 源码；粘回本应用靠 data-raw 等属性还原成链接
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-wiki-link': '' }),
      wikiLinkLabel(node.attrs) ?? String(node.attrs.raw ?? ''),
    ];
  },

  // 复制成纯文本 / getText：普通链接给显示文字；角标（出处、书、订阅条目）不是正文，不出字
  renderText: ({ node }) => wikiLinkLabel(node.attrs) ?? '',

  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: (src: string) => {
      const m = /\[\[/.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string) => {
      const raw = matchWikiLink(src);
      if (!raw) return;
      return { type: 'wikiLink', raw, text: raw };
    },
  },

  parseMarkdown: token => {
    const raw = token.raw ?? '';
    const { target, alias, blockId } = parseWikiLinkParts(raw);
    return { type: 'wikiLink', attrs: { raw, target, alias, blockId } };
  },

  renderMarkdown: (node: JSONContent) => String(node.attrs?.raw ?? ''),
});

// ── 容器块 ────────────────────────────────────────────────────────────────

/** 拆开围栏：`:::grid{cols=2}` → fence `:::`、name `grid`、attrsRaw `{cols=2}` */
const CONTAINER_HEAD = /^(:{3,})([A-Za-z][\w-]*)(\{[^}]*\})?[ \t]*$/;

function parseContainerParts(
  block: string,
): { fence: string; name: string; attrsRaw: string; inner: string } | null {
  const lines = block.split('\n');
  const head = CONTAINER_HEAD.exec(lines[0]);
  if (!head) return null;
  // 末行是闭围栏（matchContainer 保证配对），中间就是内容
  return {
    fence: head[1],
    name: head[2],
    attrsRaw: head[3] ?? '',
    inner: lines.slice(1, -1).join('\n'),
  };
}

/**
 * 比较用的归一形状：逐行去掉行尾空白，再削掉内容首尾的空行。
 * 只用来判断「内部有没有被编辑过」，不参与输出。
 */
function normalizeContainerSource(src: string): string {
  const lines = src.split('\n').map(line => line.replace(/[ \t]+$/, ''));
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.join('\n');
}

/**
 * 容器块 `:::card` / `:::note` / `:::excerpt` / `:::grid{cols=2}`：内部内容可编辑，
 * 所以是有 content 的节点（不是原子），子内容递归走同一套解析——嵌套（grid 里放 card）
 * 因此天然成立。名字不认识的 `:::xxx` 不认领，落回 wikiRawBlock 原样留着。
 *
 * 序列化与表格同一套保真策略：内部没改过就吐原文，改过才按规范形状重拼。
 */
export const WikiContainer = Node.create({
  name: 'wikiContainer',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      name: { default: 'card' },
      attrsRaw: { default: '' },
      // 原始围栏宽度：`::::` 写法的块编辑后不该被削成 `:::`
      fence: { default: ':::' },
      // 整块原文，内部没被改过时照它原样写回
      raw: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-wiki-block]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-wiki-block': String(node.attrs.name ?? '') }),
      0,
    ];
  },

  markdownTokenizer: {
    name: 'wikiContainer',
    level: 'block',
    start: (src: string) => {
      const m = /^:::/m.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string, _tokens, lexer) => {
      const text = matchContainer(src);
      if (!text) return;
      const parts = parseContainerParts(text);
      // 认不出名字的交给 wikiRawBlock 原样保管
      if (!parts || !(WIKI_BLOCK_NAMES as readonly string[]).includes(parts.name)) return;
      const tail = /^[ \t]*\n?/.exec(src.slice(text.length))?.[0] ?? '';
      return {
        type: 'wikiContainer',
        raw: text + tail,
        text,
        // 内部内容递归走 lexer：嵌套容器、列表、表格、公式都按原样规则各自认领
        tokens: lexer.blockTokens(parts.inner),
        wikiName: parts.name,
        wikiAttrsRaw: parts.attrsRaw,
        wikiFence: parts.fence,
        wikiSource: text,
      } as unknown as MarkdownToken;
    },
  },

  parseMarkdown: (token, helpers) => {
    const t = token as unknown as Record<string, unknown>;
    const children = helpers.parseChildren((token.tokens ?? []) as MarkdownToken[]);
    return {
      type: 'wikiContainer',
      attrs: {
        name: String(t.wikiName ?? 'card'),
        attrsRaw: String(t.wikiAttrsRaw ?? ''),
        fence: String(t.wikiFence ?? ':::'),
        raw: String(t.wikiSource ?? ''),
      },
      // content 是 block+，空容器也得给一个落脚的空段落
      content: children.length > 0 ? children : [{ type: 'paragraph' }],
    };
  },

  renderMarkdown: (node: JSONContent, helpers) => {
    const attrs = node.attrs ?? {};
    const fence = String(attrs.fence ?? ':::');
    // 块之间要空行隔开（renderChildren 默认无缝拼接，标题和段落会粘成一行）
    const inner = helpers.renderChildren(node.content ?? [], '\n\n');
    const canonical = `${fence}${String(attrs.name ?? '')}${String(attrs.attrsRaw ?? '')}\n${inner}\n${fence}`;
    const raw = attrs.raw;
    if (
      typeof raw === 'string'
      && raw
      && normalizeContainerSource(raw) === normalizeContainerSource(canonical)
    ) {
      return raw;
    }
    return canonical;
  },
});

// ── 数学公式 ──────────────────────────────────────────────────────────────

/**
 * 行内公式 `$...$`：原子节点，只存原文。序列化直接吐 `raw`——保真不靠反拼。
 * 富渲染（KaTeX）与双击改源码都在 NodeView 里（见 wikiEditorExtensions），
 * 这一层保持纯净：转换层不碰 React，往返测试才不用拖起编辑器。
 */
export const MathInline = Node.create({
  name: 'mathInline',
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
    return [{ tag: 'span[data-wiki-math-inline]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-wiki-math-inline': '' }),
      String(node.attrs.raw ?? ''),
    ];
  },

  markdownTokenizer: {
    name: 'mathInline',
    level: 'inline',
    start: (src: string) => {
      const m = /\$/.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string) => {
      const raw = matchInlineMath(src);
      if (!raw) return;
      return { type: 'mathInline', raw, text: raw };
    },
  },

  parseMarkdown: token => ({ type: 'mathInline', attrs: { raw: token.raw ?? '' } }),

  renderMarkdown: (node: JSONContent) => String(node.attrs?.raw ?? ''),
});

/** 块级公式 `$$...$$`：同上，只是自成一块 */
export const MathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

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
    return [{ tag: 'div[data-wiki-math-block]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-wiki-math-block': '' }),
      String(node.attrs.raw ?? ''),
    ];
  },

  markdownTokenizer: {
    name: 'mathBlock',
    level: 'block',
    start: (src: string) => {
      const m = /^\$\$/m.exec(src);
      return m ? m.index : -1;
    },
    tokenize: (src: string) => {
      const text = matchBlockMath(src);
      if (!text) return;
      // 连上块尾换行，marked 靠它推进游标（同 wikiRawBlock）
      const tail = /^[ \t]*\n?/.exec(src.slice(text.length))?.[0] ?? '';
      return { type: 'mathBlock', raw: text + tail, text };
    },
  },

  parseMarkdown: token => ({ type: 'mathBlock', attrs: { raw: token.text ?? token.raw ?? '' } }),

  renderMarkdown: (node: JSONContent) => String(node.attrs?.raw ?? ''),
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
 * 仍是行内节点（老页面、原生主题 JSON 都按行内存，不迁移）；显示上独占一行、居中，见 imageBlock。
 * size 属性的存法见 imageSize。
 */
export const WikiImage = Node.create({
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
      size: {
        default: null,
        parseHTML: element => {
          const size = element.getAttribute('data-size');
          return isImageSize(size) ? size : null;
        },
        renderHTML: attrs => (isImageSize(attrs.size) ? { 'data-size': attrs.size } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes)];
  },

  markdownTokenName: 'image',

  parseMarkdown: token => {
    const { alt, size } = splitImageAlt(token.text ?? null);
    return {
      type: 'image',
      attrs: {
        src: token.href ?? '',
        alt,
        title: token.title ?? null,
        size,
      },
    };
  },

  renderMarkdown: (node: JSONContent) => {
    const attrs = node.attrs ?? {};
    const title = attrs.title ? ` "${String(attrs.title)}"` : '';
    const size = isImageSize(attrs.size) ? `|${attrs.size}` : '';
    return `![${String(attrs.alt ?? '')}${size}](${String(attrs.src ?? '')}${title})`;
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

// ── 块 id ─────────────────────────────────────────────────────────────────

/**
 * 段落与标题的块 id：磁盘上是块末的 ` ^k3f9a2`（Obsidian 块引用语法），文档里是节点属性
 * `blockId`。出处角标 `[[页面#^k3f9a2]]` 靠它指到具体一段（见 blockIds / refClipboard）。
 *
 * 属性不随 HTML 走（parseHTML 恒为 null）：编辑器里复制一整段再粘贴，粘出来那份不该顶着
 * 源段落的 id——一个 id 只属于一段。渲染到 DOM 上是为了「打开来源」能把那一段找出来。
 */
const BLOCK_ID_ATTRIBUTE = {
  blockId: {
    default: null,
    parseHTML: () => null,
    renderHTML: (attributes: Record<string, unknown>) => (
      attributes.blockId ? { 'data-block-id': String(attributes.blockId) } : {}
    ),
  },
};

/** 解析：块末的 ` ^id` 从最后一个文本节点上剥下来，存进属性。剥空了就把那个文本节点去掉 */
function takeBlockId(node: JSONContent): JSONContent {
  const content = node.content;
  if (!Array.isArray(content) || content.length === 0) return node;
  const last = content[content.length - 1];
  if (last?.type !== 'text' || typeof last.text !== 'string') return node;
  const m = BLOCK_ID_TAIL.exec(last.text);
  if (!m) return node;
  const text = last.text.slice(0, m.index);
  return {
    ...node,
    attrs: { ...node.attrs, blockId: m[1] },
    content: text ? [...content.slice(0, -1), { ...last, text }] : content.slice(0, -1),
  };
}

/**
 * 解析的逆操作：把属性上的 id 还回正文末尾。给非顶层块用——那里的 ` ^id` 是字面量，
 * 不该被当成块 id（见 markdownToDoc 的后处理）。
 */
function giveBackBlockId(node: JSONContent): JSONContent {
  const id = node.attrs?.blockId;
  // 只管段落与标题：wikiLink 上也有个 blockId，那是角标指向的目标，与这里无关
  if ((node.type !== 'paragraph' && node.type !== 'heading') || typeof id !== 'string' || !id) return node;
  const attrs = { ...node.attrs, blockId: null };
  const content = node.content ?? [];
  const last = content[content.length - 1];
  if (last?.type === 'text' && typeof last.text === 'string') {
    return { ...node, attrs, content: [...content.slice(0, -1), { ...last, text: `${last.text} ^${id}` }] };
  }
  // 剥空了的那种（整段就是个 ` ^id`）：补回一个文本节点
  return { ...node, attrs, content: [...content, { type: 'text', text: ` ^${id}` }] };
}

/**
 * 块 id 支持顶层和列表里的段落与标题；引用块、容器、表格里的 ` ^id` 仍是字面量。
 * paragraph/heading 的 parseMarkdown 看不见父级，在整篇解析后按祖先结构还原不支持的块。
 */
function unnestBlockIds(node: JSONContent, allowed: boolean): JSONContent {
  // 紧凑列表的段落由列表解析器直接构造，不经过 paragraph.parseMarkdown。
  const out = allowed
    ? (!node.attrs?.blockId && (node.type === 'paragraph' || node.type === 'heading') ? takeBlockId(node) : node)
    : giveBackBlockId(node);
  const content = out.content;
  if (!Array.isArray(content) || content.length === 0) return out;
  const allowChildren = allowed && (node.type === 'doc' || isListBlock(node.type ?? ''));
  return { ...out, content: content.map(child => unnestBlockIds(child, allowChildren)) };
}

/** 序列化：有 id 就补回块末。空块不补——那一行本来什么都没有，凭空多个 `^id` 更糟 */
function putBlockId(out: string, node: JSONContent): string {
  const id = node.attrs?.blockId;
  if (!out || typeof id !== 'string' || !id) return out;
  return `${out} ^${id}`;
}

type MarkdownNodeConfig = {
  parseMarkdown?: (token: MarkdownToken, helpers: MarkdownParseHelpers) => MarkdownParseResult;
  renderMarkdown?: (node: JSONContent, helpers: MarkdownRendererHelpers, ctx: RenderContext) => string;
};

/**
 * 给 StarterKit 里的 paragraph / heading 套上块 id：只包一层属性与两个转换函数，
 * 其余（命令、快捷键、HTML 进出）原样继承官方那份。
 */
function withBlockId(extension: AnyExtension): AnyExtension {
  const base = (extension as unknown as { config: MarkdownNodeConfig }).config;
  const baseParse = base.parseMarkdown;
  const baseRender = base.renderMarkdown;
  return (extension as unknown as {
    extend: (config: Record<string, unknown>) => AnyExtension;
  }).extend({
    addAttributes(this: { parent?: () => Record<string, unknown> }) {
      return { ...this.parent?.(), ...BLOCK_ID_ATTRIBUTE };
    },
    parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
      const parsed = baseParse?.(token, helpers);
      // 图片独占的段落（官方那条分支）返回的是数组，那种块不打 id
      return parsed && !Array.isArray(parsed) ? takeBlockId(parsed) : parsed;
    },
    renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers, ctx: RenderContext) =>
      putBlockId(baseRender?.(node, helpers, ctx) ?? '', node),
  });
}

// ── 空段落 ────────────────────────────────────────────────────────────────

/**
 * 空段落的落盘沿用官方 paragraph：一串连续空段落里，第一个写空串（前后的分隔凑成两个空行，读回来就是一个空段落），
 * 第二个起写单独一段 `&nbsp;`。这里只补读的那一半。
 */
const EMPTY_PARAGRAPH_MARKDOWN = '&nbsp;';

/**
 * 整段只有一个 `&nbsp;`（允许首尾空白，也认字面的 U+00A0）。官方 paragraph 解析时本来会把它还原成空段落，
 * 但它只认纯文本 token，而 `&nbsp;` 先被 wikiRawInline 收成了原样节点，那条识别就落空了——
 * 空行读回来成了一格格代码底色的 `&nbsp;`。所以在整篇解析完之后补认一遍。
 */
function isEmptyParagraphMarker(node: JSONContent): boolean {
  const content = node.content;
  if (node.type !== 'paragraph' || !Array.isArray(content) || content.length === 0) return false;
  let text = '';
  for (const child of content) {
    if (child.marks?.length) return false;
    if (child.type === 'wikiRawInline') text += String(child.attrs?.raw ?? '');
    else if (child.type === 'text') text += child.text ?? '';
    else return false;
  }
  // 不用 trim()：它连 U+00A0 一起剥掉
  const core = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  return core === EMPTY_PARAGRAPH_MARKDOWN || core === '\u00A0';
}

/** StarterKit 原样用，只把段落与标题换成带块 id 的那两个（`#`–`###` 输入规则照官方：几个 `#` 出几级） */
const WikiStarterKit = StarterKit.extend({
  addExtensions() {
    const children = (this.parent?.() ?? []) as AnyExtension[];
    return children.map(child => (
      child.name === 'heading' || child.name === 'paragraph' ? withBlockId(child) : child
    ));
  },
});

// ── 对外出入口 ────────────────────────────────────────────────────────────

/** 编辑器与往返测试共用的扩展表：schema 与 markdown 转换必须同一套，否则往返就不成立 */
export const wikiMarkdownExtensions = [
  WikiStarterKit.configure({
    // 尾随空段落只是编辑器的点击落脚点，会污染序列化结果
    trailingNode: false,
    // 缩进宽度由 WikiListItem 自己按标记宽度算，这里只管代码块等其余场合
    listItem: false,
    // wiki 里链接靠 `[[]]` 与普通 markdown 链接，不需要自动识别裸 URL。
    // 点击与悬停由 ExternalLinkHint 在正文栏上代理（系统浏览器打开 + 显示网址）；颜色与站内链接同一个链接蓝
    link: {
      openOnClick: false,
      autolink: false,
      HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow', class: 'text-link no-underline hover:underline cursor-pointer' },
    },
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
  // 注意顺序反直觉：marked 的 use() 是 unshift 注册的，**排在后面的先被尝试**。
  // 容器块要抢在 wikiRawBlock（认所有 `:::`，兜底未知名字）之前认领，所以必须排它后面。
  WikiContainer,
  MathBlock,
  MathInline,
  WikiLink,
  InteractiveModule,
  PhotoModule,
];

let manager: MarkdownManager | null = null;
let schema: ReturnType<typeof getSchema> | null = null;

/**
 * 单独一行的图片，解析器会把它直接挂在正文（或引用块、列表项）下面，不包段落。
 * 这样的文档不合 schema：正文这一层的任何增删（回车分段、往上插空行）都会被拒或直接报错。
 * 这里把块容器里成串的行内节点包回一个段落；序列化出来仍是原来那一行，文件不变。
 */
function wrapStrayInline(node: JSONContent): JSONContent {
  schema ??= getSchema(wikiMarkdownExtensions);
  const type = node.type ? schema.nodes[node.type] : undefined;
  if (!node.content?.length) return fillEmptyContainer(node, type);
  const content = node.content.map(wrapStrayInline);
  if (!type || type.isTextblock || !type.contentMatch.matchType(schema.nodes.paragraph)) return { ...node, content };
  const isInline = (child: JSONContent) => child.type === 'text' || Boolean(child.type && schema!.nodes[child.type]?.isInline);
  if (!content.some(isInline)) return { ...node, content };
  const wrapped: JSONContent[] = [];
  let run: JSONContent[] | null = null;
  for (const child of content) {
    if (!isInline(child)) { run = null; wrapped.push(child); continue; }
    if (!run) { run = []; wrapped.push({ type: 'paragraph', content: run }); }
    run.push(child);
  }
  return { ...node, content: wrapped };
}

/**
 * 有序列表最后一项是空项（落盘为 `4. `）时，官方解析器给出一个没有子节点的 listItem。
 * listItem 至少要一个段落，这样的项编辑器里点进去光标落不下、打不了字。
 * 必须有内容却是空的块容器，补一个空段落；序列化出来仍是原来的 `4. `。
 */
function fillEmptyContainer(node: JSONContent, type: NodeType | undefined): JSONContent {
  if (!type || type.isTextblock || type.isLeaf || type.contentMatch.validEnd) return node;
  if (!type.contentMatch.matchType(schema!.nodes.paragraph)) return node;
  return { ...node, content: [{ type: 'paragraph' }] };
}

/** 编辑器同款 schema（节点集合与 wikiEditorExtensions 一致，后者只多了 NodeView） */
export function wikiMarkdownSchema(): ReturnType<typeof getSchema> {
  schema ??= getSchema(wikiMarkdownExtensions);
  return schema;
}

/**
 * 注册进 marked 的块级分词器统一包一层（见 boundedTokenizers）：开销只和当前块有关，整篇解析是线性的。
 * registerTokenizer 在 @tiptap/markdown 里是私有方法，构造时逐个调用，只能在原型上接管。
 */
export class WikiMarkdownManager extends MarkdownManager {}
{
  const proto = MarkdownManager.prototype as unknown as { registerTokenizer(spec: TokenizerSpec): void };
  const register = proto.registerTokenizer;
  (WikiMarkdownManager.prototype as unknown as typeof proto).registerTokenizer = function (this: unknown, spec: TokenizerSpec) {
    register.call(this, boundTokenizer(spec));
  };
}

function getManager(): MarkdownManager {
  if (!manager) manager = new WikiMarkdownManager({ extensions: wikiMarkdownExtensions });
  return manager;
}

/** markdown → 编辑器文档（正文，不含 frontmatter） */
export function markdownToDoc(markdown: string): JSONContent {
  const doc = wrapStrayInline(unnestBlockIds(getManager().parse(markdown), true));
  // 只认顶层段落：列表项、引用块、表格里的 `&nbsp;` 仍按原样节点保留
  doc.content = doc.content?.map(node => (isEmptyParagraphMarker(node) ? { ...node, content: [] } : node));
  // 空 markdown 会解析成没有子节点的 doc；补一个段落才能显示占位提示并承接光标。
  if (!doc.content?.length) doc.content = [{ type: 'paragraph' }];
  return doc;
}

/** 整行都是空白/`>` 的行去掉行尾空白（见 docToMarkdown） */
function stripBlankLinePadding(markdown: string): string {
  return markdown.replace(/^([ \t>]*?)[ \t]+$/gm, '$1');
}

/**
 * 编辑器文档 → markdown。只清两样东西：列表/引用块渲染器给空行补上的缩进与 `> ` 前缀，
 * 以及文末的空行。正文里的行尾双空格是硬换行，必须留着，所以只处理整行都是空白/`>` 的行。
 * 顶层模块块里是用户源码，只含空白的行也得原样留着，跳过不清（照片模块块同样跳过）。
 */
export function docToMarkdown(doc: JSONContent): string {
  return finishMarkdown(getManager().serialize(doc));
}

function finishMarkdown(markdown: string): string {
  let out = '';
  let from = 0;
  const fences = [...findModuleFences(markdown), ...findPhotoFences(markdown)].sort((a, b) => a.start - b.start);
  for (const fence of fences) {
    out += stripBlankLinePadding(markdown.slice(from, fence.start)) + fence.raw;
    from = fence.end;
  }
  out += stripBlankLinePadding(markdown.slice(from));
  return out.replace(/\s+$/, '');
}

/** 同 MarkdownManager 的 isEmptyOutput（它是 private）：整篇只剩空白或 `&nbsp;` 算空 */
function isEmptyMarkdown(markdown: string): boolean {
  return markdown.replace(/&nbsp;/g, '').replace(/\u00A0/g, '').trim() === '';
}

/** 顶层块的 markdown，按节点对象缓存（ProseMirror 节点不可变：没改过的块下次还是同一个对象） */
const blockMarkdown = new WeakMap<PMNode, { prev: string; md: string }>();

/**
 * 与 docToMarkdown(doc.toJSON()) 逐字节相同，但按顶层块缓存：只转改过的块（停笔同步、保存时用，
 * 200 节的页面整篇转一遍约 20ms，只转改过的那一块不到 1ms）。
 * 整篇的序列化就是顶层块各自渲染、用空行连起来；块的渲染只看它自己和前一块（段落要知道前一块是不是空段落，
 * 见 @tiptap/extension-paragraph），所以缓存按「前一块的类型与是否为空」分开记。
 * 收尾（模块围栏外的空白行、文末空白）仍对整篇做，和 docToMarkdown 同一条路。
 */
export function docToMarkdownCached(doc: PMNode): string {
  const manager = getManager();
  const parts: string[] = [];
  let prev: PMNode | null = null;
  doc.forEach(node => {
    const prevKey = prev ? `${prev.type.name}:${prev.childCount === 0 ? 0 : 1}` : '';
    let hit = blockMarkdown.get(node);
    if (!hit || hit.prev !== prevKey) {
      const json = node.toJSON() as JSONContent;
      const parent: JSONContent = { type: 'doc', content: prev ? [prev.toJSON() as JSONContent, json] : [json] };
      hit = { prev: prevKey, md: manager.renderNodeToMarkdown(json, parent, prev ? 1 : 0, 0) };
      blockMarkdown.set(node, hit);
    }
    parts.push(hit.md);
    prev = node;
  });
  const markdown = parts.join('\n\n');
  return finishMarkdown(isEmptyMarkdown(markdown) ? '' : markdown);
}

/** 往返一趟，供测试与排查用 */
export function roundtripMarkdown(markdown: string): string {
  return docToMarkdown(markdownToDoc(markdown));
}
