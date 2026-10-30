// @vitest-environment node
/**
 * designTokens.test.ts — 设计规范守门测试（规范见 docs/architecture/design-spec.md）
 *
 * 扫 src 下所有 ts / tsx / css（排除 __tests__），命中不合规的写法即失败，报 文件:行:命中内容。
 * - 字号：用具名档 text-tiny 10 / text-meta 11 / text-xs 12 / text-ui 13 / text-sm 14 / text-base 16（定义在 App.css @theme），
 *   不写 text-[Npx] 任意值；text-lg、text-xl 及以上禁用。CSS 里 `font-size: Npx` 的 N 必须在这六档内。
 * - 字重只 400 / 600：font-medium / bold / extrabold / black / light 与 font-[数字] 禁用；CSS font-weight 只允许 400 / 600 / normal / inherit。
 * - 图标：不传 strokeWidth；lucide 图标（components/ui 底座之外）必须写尺寸，且只能是 10 / 12 / 14 / 16
 *   （size-2.5 / size-3 / size-3.5 / size-4，或 size={10|12|14|16}）。尺寸由变量传入的放行。
 * - 颜色：ts / tsx 里不写 #hex、rgb()、rgba() 色值，一律走 App.css 的 token；不用 Tailwind 调色板类（red-500 之类）；
 *   不用透明度拼出来的灰（text-foreground/70、text-muted-foreground/60、border-border/50 → text-fg-2 / text-fg-4 / border-border-soft）。
 * - 圆角：只用 xs 4 / sm 6 / md 8 / lg 10 / xl 14 / 2xl 16 / full，不写 rounded-[Npx]，也不写裸 rounded（它等于 10px）；
 *   min() / calc() / var() / inherit 表达式放行，1–2px 的小方块标记放行。
 *
 * 例外两种写法：
 * - 行级：命中行本身或上一行带 `design-token-exception: 原因`（阅读器正文、prose 正文、代码块等）；
 * - 文件级：下面的 ALLOWED_FILES，每项写明原因、写明对哪些规则放行；尽量不用，优先写行级注释。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const ALLOWED_PX = new Set([10, 11, 12, 13, 14, 16]);

type Rule = { id: string; name: string; re: RegExp; ok?: (m: RegExpExecArray) => boolean; only?: RegExp };

const TS = /\.tsx?$/;

const RULES: Rule[] = [
  { id: 'font-size', name: '字号用具名档（text-tiny / meta / xs / ui / sm / base），不写 text-[Npx]', re: /\btext-\[\d+(?:\.\d+)?px\]/g },
  { id: 'font-size', name: '字号超出档位（最大 16：text-lg / text-xl 及以上禁用）', re: /\btext-(?:lg|[1-9]?xl)\b/g },
  { id: 'font-weight', name: '字重只允许 font-normal / font-semibold', re: /\bfont-(?:medium|bold|extrabold|black|light)\b/g },
  { id: 'font-weight', name: '字重任意值', re: /\bfont-(?:\[\d+\]|\d+\b)/g },
  { id: 'stroke', name: '图标线宽用 lucide 默认，不传 strokeWidth', re: /\bstrokeWidth\b/g },
  {
    id: 'font-size',
    name: 'CSS 字号不在 10/11/12/13/14/16 档内',
    re: /\bfont-size:\s*(\d+(?:\.\d+)?)px/g,
    ok: m => ALLOWED_PX.has(Number(m[1])),
  },
  { id: 'font-weight', name: 'CSS 字重只允许 400 / 600', re: /\bfont-weight:\s*(?!(?:400|600|normal|inherit)\b)[\w-]+/g },
  {
    id: 'color',
    name: '色值写死（用 App.css 的 token）',
    re: /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])|\brgba?\(/g,
    only: TS,
  },
  {
    id: 'color',
    name: 'Tailwind 调色板类（用语义 token）',
    re: /\b(?:bg|text|border|ring|fill|stroke|outline|decoration|divide|from|via|to|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g,
    only: TS,
  },
  {
    id: 'color',
    name: '透明度拼的灰（用 text-fg-2 / text-fg-4 / text-fg-5 / border-border-soft / bg-hover）',
    re: /\b(?:text-(?:foreground|muted-foreground)|border-border|bg-muted)\/\d+\b/g,
    only: TS,
  },
  {
    id: 'radius',
    name: '圆角任意值（用 rounded-xs / sm / md / lg / xl / 2xl / full）',
    re: /\brounded(?:-[a-z]{1,2})?-\[(?!min\(|calc\(|var\(|inherit|[12]px\])[^\]]*\]/g,
    only: TS,
  },
  {
    id: 'radius',
    name: '裸 rounded 读的是 --radius（10px），写明档位（rounded-xs / sm / md / lg）',
    re: /(?<![\w:/-])rounded(?=[\s"'`])/g,
    only: TS,
  },
];

/** 文件级允许名单（相对仓库根的路径 → 放行的规则与原因）。 */
const ALLOWED_FILES: Record<string, { rules: string[]; reason: string }> = {
  // 「填入示例」写进用户交互模块的示例 HTML，在沙箱 iframe 里渲染，属用户内容；模板字符串里写不了行级注释
  'src/services/wiki/interactiveModule.ts': { rules: ['font-size', 'font-weight', 'color', 'radius', 'stroke'], reason: '交互模块示例代码（用户内容）' },
  // 内置组件源码写进用户页面的 reading-module 围栏，在沙箱 iframe 里渲染，照模块写作规范用 text-[13px]；模板字符串里写不了行级注释
  'src/data/moduleComponents.ts': { rules: ['font-size'], reason: '内置组件源码（插入后是用户内容）' },
  'src/lib/cover.ts': { rules: ['color'], reason: '没有封面时生成的书封配色，属内容' },
  'src/hooks/useEpub.ts': { rules: ['color'], reason: 'EPUB 正文在独立 iframe 里，读不到 app 的 CSS 变量' },
  'src/components/ui/chart.tsx': { rules: ['color'], reason: 'shadcn 图表用 recharts 自带的 #ccc / #fff 选择器做覆盖' },
  'src/components/SelectionActionBar/index.tsx': { rules: ['color'], reason: '划词浮条的毛玻璃材质（半透明白 + 阴影），不是界面色' },
  'src/pages/ReaderPage/glass.ts': { rules: ['color'], reason: '阅读器浮动工具条的毛玻璃材质' },
  'src/components/agent/AiCompanionIcon.tsx': { rules: ['color'], reason: '助手悬浮球的橙绿渐变，助手的身份标记' },
};

/** lucide 图标尺寸：允许的类 / 属性 */
const ICON_SIZE_OK = /\bsize-(?:2\.5|3|3\.5|4)(?![\d.])|\bsize=\{?["']?(?:10|12|14|16)["']?\}?(?![\d])/;
const ICON_SIZE_ANY = /\bsize-[\d.[]|\bsize=\{?["']?\d|\b[hw]-[\d.[]/;
/** 尺寸由变量传入（className={size}、size={iconSize}），静态查不了，放行 */
const ICON_SIZE_DYNAMIC = /\bclassName=\{(?!["'`])|\bsize=\{(?!\d)/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walk(full, out);
    } else if (/\.(tsx?|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const relOf = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const isComment = (line: string) => /^\s*(?:\/\/|\*|\/\*)/.test(line);
const excepted = (lines: string[], i: number) =>
  lines[i]?.includes('design-token-exception') || lines[i - 1]?.includes('design-token-exception');

function scan(): string[] {
  const hits: string[] = [];
  for (const file of walk(SRC)) {
    const rel = relOf(file);
    const allowed = new Set(ALLOWED_FILES[rel]?.rules ?? []);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (excepted(lines, i)) return;
      for (const rule of RULES) {
        if (allowed.has(rule.id)) continue;
        if (rule.only && !rule.only.test(file)) continue;
        if (rule.only && isComment(line)) continue;
        rule.re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = rule.re.exec(line))) {
          if (rule.ok?.(m)) continue;
          hits.push(`${rel}:${i + 1}: ${m[0]}（${rule.name}）`);
        }
      }
    });
  }
  return hits;
}

/** 从 `<Name` 开始找到这个 JSX 开标签的结尾（跳过 {…} 表达式和引号里的 >） */
function openTag(src: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (depth === 0 && (c === '"' || c === "'")) { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

function scanIcons(): string[] {
  const hits: string[] = [];
  for (const file of walk(SRC)) {
    if (!file.endsWith('.tsx')) continue;
    const rel = relOf(file);
    if (rel.startsWith('src/components/ui/')) continue; // 底座组件靠 [&_svg] 兜底尺寸
    const src = fs.readFileSync(file, 'utf8');
    const imp = /import\s*\{([^}]*)\}\s*from\s*["']lucide-react["']/.exec(src);
    if (!imp) continue;
    const names = imp[1].split(',')
      .map(s => s.trim()).filter(s => s && !s.startsWith('type '))
      .map(s => s.split(/\s+as\s+/).pop()!.trim())
      .filter(s => /^[A-Z]/.test(s));
    if (!names.length) continue;
    const lines = src.split('\n');
    const tagRe = new RegExp(`<(${names.join('|')})\\b`, 'g');
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(src))) {
      const tag = openTag(src, m.index);
      if (ICON_SIZE_OK.test(tag) || ICON_SIZE_DYNAMIC.test(tag)) continue;
      const line = src.slice(0, m.index).split('\n').length - 1;
      if (excepted(lines, line)) continue;
      const why = ICON_SIZE_ANY.test(tag) ? '尺寸不在 10/12/14/16 档内' : '没写尺寸';
      hits.push(`${rel}:${line + 1}: <${m[1]}>（图标${why}）`);
    }
  }
  return hits;
}

describe('设计规范守门', () => {
  it('src 里没有档外的字号、字重、颜色、圆角与线宽写法', () => {
    expect(scan()).toEqual([]);
  });

  it('lucide 图标都写了 10 / 12 / 14 / 16 的尺寸', () => {
    expect(scanIcons()).toEqual([]);
  });

  it('允许名单里的文件都还存在（改名 / 删除后要同步清掉）', () => {
    const missing = Object.keys(ALLOWED_FILES).filter(rel => !fs.existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });
});
