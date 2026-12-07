/**
 * boundedTokenizers — 让自定义 markdown 分词器的开销只和「当前这一块」有关，而不是和「剩下的整篇」有关。
 *
 * marked 的分词方式：在每个块的起点，把**剩下的整篇原文**交给每个块级扩展的 tokenize 试一遍；
 * 每个段落还要把剩下的整篇交给每个扩展的 start，找最近的打断点。@tiptap/markdown 自带的几个分词器
 * （有序列表、任务列表、表格的 start）和我们早先的容器块一进来就 `src.split('\n')` 整篇切行，
 * 于是一篇有 n 个块的页面要切 n 遍整篇——平方级。200 节的大页面解析要 350–500ms，九成多耗在这里。
 *
 * 这里在注册进 marked 之前把每个块级分词器包一层，语义不变：
 * - start 只看到「当前段落」这么长的原文。start 只被段落分支用来截断段落（marked 的 blockTokens），
 *   段落遇到空行（或只有空格的行）就结束，空行之后找到的打断点不会改变结果；
 * - tokenize 先用一个宽松的首行条件把门：首行连可能都不可能时直接跳过，可能的才交给原分词器。
 *   门是原分词器自己判定条件的**超集**（只会多放行、不会多拦），所以不改变分词结果。
 *
 * 没有门的分词器照原样调用；新加分词器时，若它一进来就整篇切行，在 FIRST_LINE_GATES 里给它配一个门。
 */

type Tokenize = (src: string, tokens: unknown[], helper: unknown) => unknown;
type Start = ((src: string) => number | undefined) | string;

export interface TokenizerSpec {
  name: string;
  level?: 'block' | 'inline';
  start?: Start;
  tokenize: Tokenize;
}

/**
 * 首行门：src（当前块起点往后的原文）必须匹配，原分词器才可能认领。都锚在开头，只看前几个字符。
 * - orderedList：官方逐行匹配 `^(\s*)(\d+|罗马数字|一两个字母)([.)])\s+(.*)$`，首行不中即不认；
 * - taskList：官方跳过开头空行后，首个非空行必须是 `- [ ] ` 这样的任务项。
 */
const FIRST_LINE_GATES: Record<string, RegExp> = {
  orderedList: /^\s*[0-9A-Za-z]+[.)]\s/,
  taskList: /^\s*[-+*]\s+\[[ xX]\]\s/,
};

/** 段落在空行或只含空格的行处结束（marked 段落规则里的 `| +\n`）；start 只需看到这里 */
const PARAGRAPH_END = /\n *\n/;

/**
 * 列表窗口：有序列表和任务列表的原分词器认领后还会把剩下的整篇 split('\n')，
 * 一篇有 n 个列表就切 n 遍整篇。它们都在「顶格、非空、又不像列表项」的一行处停下
 * （有序列表还要求这行前面是空行，否则会被当成上一项的懒续行），所以把原文截到这一行为止
 * （含这一行，好让原分词器照旧在这里停）不改变结果。找不到这样的行就给整篇。
 */
const LOOSE_ITEM = /^(?:[-+*]\s|[0-9A-Za-z]+[.)]\s)/;
const BLANK = /^\s*$/;

function listWindow(src: string, needsBlankBefore: boolean): string {
  let pos = 0;
  let seenItem = false;
  let prevBlank = false;
  while (pos < src.length) {
    const nl = src.indexOf('\n', pos);
    const end = nl === -1 ? src.length : nl;
    const line = src.slice(pos, end);
    const blank = BLANK.test(line);
    if (!seenItem) {
      if (!blank) seenItem = true;
    } else if (!blank && !/^\s/.test(line) && !LOOSE_ITEM.test(line) && (!needsBlankBefore || prevBlank)) {
      return src.slice(0, end);
    }
    prevBlank = blank;
    if (nl === -1) break;
    pos = nl + 1;
  }
  return src;
}

/** 认领后要整篇切行的分词器：名字 → 是否要求停止行前面有空行 */
const LIST_WINDOWS: Record<string, boolean> = { orderedList: true, taskList: false };

function paragraphWindow(src: string): string {
  const m = PARAGRAPH_END.exec(src);
  return m ? src.slice(0, m.index + 1) : src;
}

export function boundTokenizer<T extends TokenizerSpec>(spec: T): T {
  if (spec.level !== 'block') return spec;
  const { start, tokenize } = spec;
  const gate = FIRST_LINE_GATES[spec.name];
  const windowed = spec.name in LIST_WINDOWS
    ? (src: string, tokens: unknown[], helper: unknown) => tokenize(listWindow(src, LIST_WINDOWS[spec.name]), tokens, helper)
    : tokenize;
  return {
    ...spec,
    // 没有 start 时 @tiptap/markdown 会拿 tokenize 去整篇试，那种情况保持原样
    start: typeof start === 'function'
      ? (src: string) => start(paragraphWindow(src))
      : typeof start === 'string' ? (src: string) => paragraphWindow(src).indexOf(start) : start,
    tokenize: gate
      ? (src: string, tokens: unknown[], helper: unknown) => (gate.test(src) ? windowed(src, tokens, helper) : undefined)
      : windowed,
  };
}
