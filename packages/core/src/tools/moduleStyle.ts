/**
 * tools/moduleStyle.ts — React 模块源码的样式自查，给 MCP 写入用（edit_page）：查明显违反「交互模块写作规范」
 * skill 第三部分「风格」的写法（色板类名、写死的色值、dark: 前缀、space-x/y、字重、字号）。只提醒不拒写。
 *
 * 只看源码文本、用正则：类名前可以带 `hover:`、`md:` 这类前缀；前面紧挨着字母数字、`-`、`/` 的不算
 * （`ring-offset-blue-500` 的后半截、路径里的 `/bg-red-500.png` 都不报）。样例取命中处所在的整个类名
 * （连前缀），去重后最多 3 个。
 */

export type ModuleStyleKind =
  | 'palette-color'
  | 'raw-color'
  | 'dark-variant'
  | 'space-utility'
  | 'font-weight'
  | 'font-size';

export interface ModuleStyleIssue {
  kind: ModuleStyleKind;
  /** 源码里的原文片段，去重，最多 3 个 */
  samples: string[];
}

const SAMPLE_LIMIT = 3;
/** 类名的左边界：前面不能紧挨字母数字、`-`、`/`（`:` 可以，那是前缀） */
const LEFT = String.raw`(?<![\w\-/])`;
/** 类名的右边界；`/50`、`/[0.3]` 这类透明度 / 行高修饰算在类名里 */
const RIGHT = String.raw`(?:/(?:[\w.]+|\[[^\]\s]+\]))?(?![\w\-])`;

const PALETTE_PREFIX = 'bg|text|border|ring|outline|fill|stroke|from|via|to|decoration|divide|accent|caret|placeholder|shadow';
const PALETTE_NAME = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';

const PALETTE = new RegExp(`${LEFT}!?(?:${PALETTE_PREFIX})-(?:${PALETTE_NAME})-(?:50|[1-9]00|950)${RIGHT}`, 'g');
/** 类名里的任意值颜色：bg-[#fff]、text-[rgb(0,0,0)]、border-[oklch(…)] */
const ARBITRARY_COLOR = new RegExp(
  String.raw`${LEFT}!?[a-z][\w\-]*-\[(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch)\([^\]\s]*\))\]${RIGHT}`, 'g',
);
/** 整串就是色号的字符串字面量："#333"、'#ff0000' */
const HEX_STRING = /(["'`])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\1/g;
/** rgb( / hsl( 开头的字符串；hsl(var(--chart-1)) 这类包着变量的不算 */
const FUNC_STRING = /(["'`])(?:rgba?|hsla?)\((?!\s*var\()[^"'`\n]*\1/g;
const DARK = new RegExp(`${LEFT}dark:(?=[!\\w\\-\\[])`, 'g');
const SPACE = new RegExp(String.raw`${LEFT}!?-?space-[xy]-(?:[\d.]+|px|reverse|\[[^\]\s]+\])${RIGHT}`, 'g');
const WEIGHT = new RegExp(String.raw`${LEFT}!?font-(?:medium|bold|extrabold|black|light|thin|extralight|\[\d+\])${RIGHT}`, 'g');
const SIZE_NAMED = new RegExp(`${LEFT}!?text-(?:lg|xl|[2-9]xl)${RIGHT}`, 'g');
const SIZE_PX = new RegExp(String.raw`${LEFT}!?text-\[(\d+(?:\.\d+)?)px\]${RIGHT}`, 'g');
const ALLOWED_PX = new Set(['10', '11', '12', '13', '14', '16']);

/** 类名的边界字符：空白、引号、括号、逗号分号 */
const TOKEN_BREAK = /[\s"'`{}(),;<>]/;

/** 命中处向左扩到整个类名（把 hover: 这类前缀带上），右边就到命中结尾 */
function classToken(source: string, start: number, end: number): string {
  let from = start;
  while (from > 0 && !TOKEN_BREAK.test(source[from - 1])) from--;
  let to = end;
  while (to < source.length && !TOKEN_BREAK.test(source[to])) to++;
  return source.slice(from, to);
}

function collect(source: string, patterns: RegExp[], keep: (match: RegExpMatchArray) => boolean = () => true, literal = false): string[] {
  const samples = new Set<string>();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (!keep(match)) continue;
      const start = match.index!;
      samples.add(literal ? match[0] : classToken(source, start, start + match[0].length));
    }
  }
  return [...samples].slice(0, SAMPLE_LIMIT);
}

/** 按固定顺序返回命中的各类问题；干净的源码返回空数组 */
export function checkModuleStyle(source: string): ModuleStyleIssue[] {
  const found: Array<[ModuleStyleKind, string[]]> = [
    ['palette-color', collect(source, [PALETTE])],
    ['raw-color', [...new Set([
      ...collect(source, [ARBITRARY_COLOR]),
      ...collect(source, [HEX_STRING, FUNC_STRING], undefined, true),
    ])].slice(0, SAMPLE_LIMIT)],
    ['dark-variant', collect(source, [DARK])],
    ['space-utility', collect(source, [SPACE])],
    ['font-weight', collect(source, [WEIGHT])],
    ['font-size', [...new Set([
      ...collect(source, [SIZE_NAMED]),
      ...collect(source, [SIZE_PX], match => !ALLOWED_PX.has(match[1])),
    ])].slice(0, SAMPLE_LIMIT)],
  ];
  return found.filter(([, samples]) => samples.length > 0).map(([kind, samples]) => ({ kind, samples }));
}
