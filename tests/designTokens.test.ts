// @vitest-environment node
/**
 * designTokens.test.ts — 字号 / 字重 / 图标的守门测试（规范见 docs/architecture/design-spec.md §2）
 *
 * 扫 src 下所有 ts / tsx / css（排除 __tests__），命中不在档内的写法即失败，报 文件:行:命中的类。
 * - 字号档 10 / 11 / 12 / 13 / 14 / 16（10 只给角标、头像首字母；2026-10-08 整体缩小一档，最大 16）：任意值 text-[Npx] 的 N 必须在档内；text-lg、text-xl 及以上禁用。
 * - 字重只 400 / 600：font-medium / bold / extrabold / black / light 与 font-[数字]、font-数字 禁用。
 * - 图标：strokeWidth 禁用（线宽用 lucide 默认）；尺寸档 10 / 12 / 14 / 16 见规范。
 * - CSS（含 tsx 里的样式字符串）：`font-size: Npx` 的 N 必须在档内；`font-weight` 只允许 400 / 600 / normal / inherit。
 *
 * 例外两种写法：
 * - 行级：命中行本身或上一行带 `design-token-exception: 原因`（阅读器正文、prose 正文、代码块等）；
 * - 文件级：下面的 ALLOWED_FILES，每项写明原因；尽量不用，优先写行级注释。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const ALLOWED_PX = new Set([10, 11, 12, 13, 14, 16]);

const RULES: { name: string; re: RegExp; ok?: (m: RegExpExecArray) => boolean }[] = [
  {
    name: '字号任意值不在 10/11/12/13/14/16 档内',
    re: /\btext-\[(\d+(?:\.\d+)?)px\]/g,
    ok: m => ALLOWED_PX.has(Number(m[1])),
  },
  { name: '字号超出档位（最大 16：text-lg / text-xl 及以上禁用）', re: /\btext-(?:lg|[1-9]?xl)\b/g },
  { name: '字重只允许 font-normal / font-semibold', re: /\bfont-(?:medium|bold|extrabold|black|light)\b/g },
  { name: '字重任意值', re: /\bfont-(?:\[\d+\]|\d+\b)/g },
  { name: '图标线宽用 lucide 默认，不传 strokeWidth', re: /\bstrokeWidth\b/g },
  {
    name: 'CSS 字号不在 10/11/12/13/14/16 档内',
    re: /\bfont-size:\s*(\d+(?:\.\d+)?)px/g,
    ok: m => ALLOWED_PX.has(Number(m[1])),
  },
  { name: 'CSS 字重只允许 400 / 600', re: /\bfont-weight:\s*(?!(?:400|600|normal|inherit)\b)[\w-]+/g },
];

/** 文件级允许名单（相对仓库根的路径 → 原因）。 */
const ALLOWED_FILES: Record<string, string> = {
  // 「填入示例」写进用户交互模块的示例 HTML，在沙箱 iframe 里渲染，属用户内容；模板字符串里写不了行级注释
  'src/services/wiki/interactiveModule.ts': '交互模块示例代码（用户内容）',
};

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

function scan(): string[] {
  const hits: string[] = [];
  for (const file of walk(SRC)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (rel in ALLOWED_FILES) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (line.includes('design-token-exception') || lines[i - 1]?.includes('design-token-exception')) return;
      for (const rule of RULES) {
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

describe('设计规范守门：字号 / 字重 / 图标', () => {
  it('src 里没有档外的字号、字重与图标写法', () => {
    expect(scan()).toEqual([]);
  });

  it('允许名单里的文件都还存在（改名 / 删除后要同步清掉）', () => {
    const missing = Object.keys(ALLOWED_FILES).filter(rel => !fs.existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });
});
