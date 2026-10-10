/**
 * wikiMarkup.ts — wiki 正文语法的两条共用口径，app 与 MCP 工具共用这一份。
 *
 * ① `[[链接]]` 里面那一段怎么匹配：文件名可以带方括号（`[AINews] …` 这类网页标题），
 *    所以允许成对的单层 `[…]`，不跨行。全仓认 `[[ ]]` 的正则都从这里拼，别再各写一个 `[^[\]]+`
 *    ——那样遇到名字里的第一个 `]` 就断，链接原样露出来。
 * ② 正文开头的一级标题：页面的一级标题由页头的页面名（= 文件名）承担，正文从二级标题开始。
 *    开头那行 `# ` 与页面名相同就删掉，不同就降成 `## `（内容不丢）；正文中间的一级标题不管。
 *    markdown 正文与 TipTap JSON 文档各一个版本，同一套口径。
 */

// ── `[[链接]]` ──────────────────────────────────────────────────────────────

/**
 * 链接里一段文字的正则源：普通字符或一对单层方括号，重复一次以上。
 * `exclude` 是额外不许出现的字符（拿来切「目标 | 别名」「目标 # 锚点」时用，如 `'|'`、`'#|'`）。
 */
export function wikiLinkText(exclude = ''): string {
  return `(?:[^\\[\\]\\n${exclude}]|\\[[^\\[\\]\\n${exclude}]*\\])+`;
}

/** `[[ ]]` 里面整段（目标、锚点、别名都在内）的正则源 */
export const WIKI_LINK_INNER = wikiLinkText();

/** `[[…]]` 整个链接，第 1 组是里面那一段 */
export function wikiLinkRegExp(flags = 'g'): RegExp {
  return new RegExp(`\\[\\[(${WIKI_LINK_INNER})\\]\\]`, flags);
}

// ── 开头的一级标题 ──────────────────────────────────────────────────────────

export type LeadingTitleChange = 'none' | 'removed' | 'demoted';

/** ATX 一级标题：至多三格缩进、一个 `#`、后面是空白或行尾（`##` 与 `#标签` 都不算） */
const ATX_H1 = /^( {0,3})#(?=[ \t]|$)/;
/** 行尾块 id（同 blockIds.BLOCK_ID_TAIL） */
const BLOCK_ID_TAIL = /[ \t]\^[a-z0-9]{4,12}[ \t]*$/;

/** 比较用：去首尾空白、空白折叠、不分大小写 */
function sameTitle(a: string, b: string): boolean {
  const squash = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return squash(a) === squash(b);
}

/** 一级标题那一行的文字：去掉 `#`、行尾块 id 与收尾的 ` #…` */
function headingText(line: string): string {
  return line
    .replace(ATX_H1, '')
    .replace(BLOCK_ID_TAIL, '')
    .replace(/(?:^|[ \t]+)#+[ \t]*$/, '')
    .trim();
}

/**
 * markdown 正文（已去掉 `---` 页头块）开头的一级标题：只看第一个非空行。
 * 与页面名相同就连同紧跟的空行一起删掉；不同就降成二级标题。
 * 标题带着行尾块 id 时即便同名也只降级：别的页面可能正拿这个 id 引用它，删了出处就断。
 * 其余情况原样返回，一个字节不改。
 */
export function normalizeLeadingTitle(body: string, pageTitle: string): { body: string; change: LeadingTitleChange } {
  const lineRe = /[^\n]*(?:\n|$)/g;
  let at = 0;
  for (;;) {
    lineRe.lastIndex = at;
    const match = lineRe.exec(body);
    if (!match || match[0] === '') return { body, change: 'none' };
    const raw = match[0];
    const line = raw.replace(/\r?\n$/, '');
    if (line.trim() === '') {
      at += raw.length;
      continue;
    }
    if (!ATX_H1.test(line)) return { body, change: 'none' };
    const end = at + raw.length;
    if (sameTitle(headingText(line), pageTitle) && !BLOCK_ID_TAIL.test(line)) {
      let rest = end;
      for (let next = /^[ \t]*\r?\n/.exec(body.slice(rest)); next; next = /^[ \t]*\r?\n/.exec(body.slice(rest))) {
        rest += next[0].length;
      }
      return { body: body.slice(0, at) + body.slice(rest), change: 'removed' };
    }
    return { body: body.slice(0, at) + line.replace(ATX_H1, '$1##') + raw.slice(line.length) + body.slice(end), change: 'demoted' };
  }
}

/** TipTap JSON 节点里本函数用得到的那几样 */
interface DocNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
}

/** 节点里的文字：文本节点取 text，`[[链接]]` 这类原子节点取原文 raw */
function nodeText(node: DocNode): string {
  if (typeof node.text === 'string') return node.text;
  if (!node.content && typeof node.attrs?.raw === 'string') return node.attrs.raw;
  return (node.content ?? []).map(nodeText).join('');
}

/**
 * TipTap JSON 文档版（主题原生文档走它）：第一个块是一级标题时同一套口径删除 / 降成二级。
 * 删完文档空了就留一个空段落（文档至少要有一个块）。不动时返回原对象。
 */
export function normalizeLeadingTitleDoc<T extends DocNode>(doc: T, pageTitle: string): { doc: T; change: LeadingTitleChange } {
  const blocks = doc.content ?? [];
  const first = blocks[0];
  if (!first || first.type !== 'heading' || Number(first.attrs?.level) !== 1) return { doc, change: 'none' };
  if (sameTitle(nodeText(first), pageTitle) && !first.attrs?.blockId) {
    const rest = blocks.slice(1);
    return { doc: { ...doc, content: rest.length > 0 ? rest : [{ type: 'paragraph' }] }, change: 'removed' };
  }
  const demoted: DocNode = { ...first, attrs: { ...first.attrs, level: 2 } };
  return { doc: { ...doc, content: [demoted, ...blocks.slice(1)] }, change: 'demoted' };
}
