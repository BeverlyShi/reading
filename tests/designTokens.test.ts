/**
 * designTokens.test.ts — 字号 / 字重 / 图标的守门测试（规范见 docs/architecture/design-spec.md §2）
 *
 * 扫 src 下所有 ts / tsx / css（排除 __tests__），命中不在档内的写法即失败，报 文件:行:命中的类。
 * - 字号只 5 档 12 / 13 / 14 / 16 / 20：任意值 text-[Npx] 的 N 必须在档内；text-lg、text-2xl 及以上禁用。
 * - 字重只 400 / 600：font-medium / bold / extrabold / black / light 与 font-[数字]、font-数字 禁用。
 * - 图标：size-2.5 与 strokeWidth 禁用。
 *
 * 例外两种写法：
 * - 行级：命中行本身或上一行带 `design-token-exception: 原因`（阅读器正文、prose 正文、代码块等）；
 * - 文件级：下面的 ALLOWED_FILES，每项写明原因。批 2 待改的文件先挂在这里，批 2 完成后只留真例外。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const ALLOWED_PX = new Set([12, 13, 14, 16, 20]);

const RULES: { name: string; re: RegExp; ok?: (m: RegExpExecArray) => boolean }[] = [
  {
    name: '字号任意值不在 12/13/14/16/20 档内',
    re: /\btext-\[(\d+(?:\.\d+)?)px\]/g,
    ok: m => ALLOWED_PX.has(Number(m[1])),
  },
  { name: '字号超出档位（text-lg / text-2xl 及以上）', re: /\btext-(?:lg|[2-9]xl)\b/g },
  { name: '字重只允许 font-normal / font-semibold', re: /\bfont-(?:medium|bold|extrabold|black|light)\b/g },
  { name: '字重任意值', re: /\bfont-(?:\[\d+\]|\d+\b)/g },
  { name: '图标最小 size-3（12px）', re: /\bsize-2\.5\b/g },
  { name: '图标线宽用 lucide 默认，不传 strokeWidth', re: /\bstrokeWidth\b/g },
];

/** 文件级允许名单（相对仓库根的路径 → 原因）。 */
const ALLOWED_FILES: Record<string, string> = {
  // ── 批 2：wiki 与阅读器，待改 ──
  'src/components/wiki/CiteParagraphPicker.tsx': '批 2',
  'src/components/wiki/DocCard.tsx': '批 2',
  'src/components/wiki/EditorBubbleMenu.tsx': '批 2',
  'src/components/wiki/GraphNodeGlyph.tsx': '批 2',
  'src/components/wiki/InteractiveModuleView.tsx': '批 2',
  'src/components/wiki/KnowledgeMap.tsx': '批 2',
  'src/components/wiki/OutputCitations.tsx': '批 2',
  'src/components/wiki/PeekColumn.tsx': '批 2',
  'src/components/wiki/RailPanel.tsx': '批 2',
  'src/components/wiki/ReaderKnowledgePanel.tsx': '批 2',
  'src/components/wiki/ReaderSidePanel.tsx': '批 2',
  'src/components/wiki/ReviewAnnotation.tsx': '批 2',
  'src/components/wiki/TabStrip.tsx': '批 2',
  'src/components/wiki/TopicDocumentOutline.tsx': '批 2',
  'src/components/wiki/TopicMaterialsRail.tsx': '批 2',
  'src/components/wiki/TopicSidePanel.tsx': '批 2',
  'src/components/wiki/WikiDocCard.tsx': '批 2',
  'src/components/wiki/WikiInlineImage.tsx': '批 2',
  'src/components/wiki/WikiMarkdown.tsx': '批 2',
  'src/components/wiki/WikiPageShell.tsx': '批 2',
  'src/components/wiki/WikiReadingView.tsx': '批 2',
  'src/components/wiki/WikiTabShared.tsx': '批 2',
  'src/components/wiki/slashMenu.tsx': '批 2',
  'src/components/wiki/wikiEditorExtensions.tsx': '批 2',
  'src/components/wiki/wikiLinkSuggestion.tsx': '批 2',
  'src/pages/ReaderPage/components/EpubReaderArea.tsx': '批 2',
  'src/pages/ReaderPage/components/NonEpubReaderView.tsx': '批 2',
  'src/components/PlainTextReader.tsx': '批 2',
  'src/components/TocPanel.tsx': '批 2',
  'src/components/TranslationBubble.tsx': '批 2',
  'src/components/SelectionActionBar/index.tsx': '批 2',
  // ── 真例外 ──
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
