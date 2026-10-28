// @vitest-environment node
/**
 * i18nHardcoded.test.ts — 界面写死中文的守门测试（规范见 docs/architecture/design-spec.md §9「界面语言（i18n）」）
 *
 * 扫描口径见 tests/i18nScan.ts：src 下 ts / tsx 去掉注释后的 CJK 字符，报 文件:行:内容。
 * 跳过的目录：__tests__、src/i18n/locales（文案本身）、src/data（数据）、
 * src/services/prompts（给 LLM 的提示词不属于界面；提示词的目标语言批 3 另行处理）。
 *
 * 待迁移名单 tests/i18n-pending.json（只减不增）：批 0 时还没翻译的文件一次性列进去，翻完一个删一个，批 3 清空。
 * - 名单外的文件不得有命中：新代码的界面文案一律走 t()，放进 src/i18n/locales/<语言>/*.json；
 * - 名单里的文件必须仍有命中：翻完了就从名单删掉；
 * - 名单里的文件都存在：删 / 改名文件时顺手改名单。
 *
 * 例外：命中行本身或上一行带 `i18n-exception: 原因`（匹配中文标点的正则、分词停用词、品牌名等确属合理的中文）。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, scanHardcodedCjk } from './i18nScan';

const PENDING: string[] = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/i18n-pending.json'), 'utf8'));

describe('界面写死中文（i18n 守门）', () => {
  const hits = scanHardcodedCjk();
  const pending = new Set(PENDING);

  it('待迁移名单外的文件没有写死的中文', () => {
    const offenders: string[] = [];
    for (const [file, lines] of hits) {
      if (pending.has(file)) continue;
      for (const line of lines) offenders.push(`${file}:${line}`);
    }
    expect(offenders, '界面文案请改用 t()（见 src/i18n），确属合理的中文加行级 i18n-exception 注释').toEqual([]);
  });

  it('名单里的文件都还有写死的中文（翻完了就从名单删掉）', () => {
    const done = PENDING.filter(file => fs.existsSync(path.join(ROOT, file)) && !hits.has(file));
    expect(done, '这些文件已迁移完，从 tests/i18n-pending.json 删掉').toEqual([]);
  });

  it('名单里的文件都存在', () => {
    const missing = PENDING.filter(file => !fs.existsSync(path.join(ROOT, file)));
    expect(missing, '这些文件已不存在，从 tests/i18n-pending.json 删掉').toEqual([]);
  });

  it('名单按路径排序、没有重复', () => {
    expect(PENDING).toEqual([...new Set(PENDING)].sort());
  });
});
