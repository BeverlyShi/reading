/**
 * i18nScan.ts — 扫 src 里写死的中文（界面语言守门测试 tests/i18nHardcoded.test.ts 的扫描部分）。
 *
 * 单独成文件是为了让生成待迁移名单的一次性脚本与测试共用同一套口径：
 *   pnpm tsx -e "import('./tests/i18nScan.ts').then(m => console.log(JSON.stringify(m.filesWithHits(), null, 2)))" > tests/i18n-pending.json
 *
 * 口径：
 * - 扫 src 下 .ts / .tsx；跳过 __tests__、node_modules、*.test.*、src/i18n/locales（文案本身）、src/data（精选目录等数据）、
 *   src/services/prompts（给 LLM 的提示词不是界面；提示词的目标语言批 3 另行处理）。
 * - 先去掉注释（块注释、JSX 的 {/* *\/}、行注释），字符串与正则字面量里的 `//`（如 https://）不算注释。
 * - 命中 = 剩下的代码里有 CJK 字符；命中行本身或上一行带 `i18n-exception` 的豁免。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

const SKIP_DIRS = new Set(['__tests__', 'node_modules']);
const SKIP_PREFIXES = ['src/i18n/locales/', 'src/data/', 'src/services/prompts/'];
const CJK = /[一-鿿]/;

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** 正则字面量只可能出现在这些字符之后（否则 `/` 是除号）；不含 `<`，JSX 的闭合标签 `</` 不是正则 */
const REGEX_PRECEDERS = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '>', '~', '^']);

/**
 * 把注释换成空格（换行保留，行号不变）。单 / 双引号字符串到行尾强制结束：JSX 文本里的撇号（Don't）
 * 被误认作字符串时，误差只停在这一行。模板字符串可跨行，不处理 ${} 里再嵌套反引号的情况。
 */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let lastSignificant = '';
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') j++;
        else if (src[j] === '\n' && c !== '`') break;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      lastSignificant = c;
      continue;
    }
    if (c === '/' && REGEX_PRECEDERS.has(lastSignificant)) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      lastSignificant = '/';
      continue;
    }
    out += c;
    if (!/\s/.test(c)) lastSignificant = c;
    i++;
  }
  return out;
}

/** 所有命中：文件（相对仓库根）→ 「行号: 内容」列表 */
export function scanHardcodedCjk(): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const file of walk(SRC)) {
    const r = rel(file);
    if (SKIP_PREFIXES.some(prefix => r.startsWith(prefix))) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const rawLines = raw.split('\n');
    const codeLines = stripComments(raw).split('\n');
    codeLines.forEach((line, i) => {
      if (!CJK.test(line)) return;
      if (rawLines[i].includes('i18n-exception') || rawLines[i - 1]?.includes('i18n-exception')) return;
      const list = hits.get(r) ?? [];
      list.push(`${i + 1}: ${rawLines[i].trim()}`);
      hits.set(r, list);
    });
  }
  return hits;
}

/** 有命中的文件，排序（生成待迁移名单用） */
export function filesWithHits(): string[] {
  return [...scanHardcodedCjk().keys()].sort();
}
