// @vitest-environment node
/**
 * i18nLocales.test.ts — 中英文案对齐（规范见 docs/architecture/design-spec.md §9「界面语言（i18n）」）
 *
 * - zh 与 en 的 namespace 文件一一对应，每个文件展开嵌套后的键集合完全一致；复数后缀（_zero / _one / _two / _few / _many / _other）
 *   归一后再比——中文只有 _other，英文有 _one / _other。
 * - en 里不得有 CJK 字符；语言名「中文」是切换按钮上要原样显示的，白名单放行。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const LOCALES = path.resolve(__dirname, '../src/i18n/locales');
const CJK = /[一-鿿]/;
/** en 文案里允许原样出现的中文（整条值） */
const EN_CJK_ALLOWED = new Set(['中文']);

type Json = { [key: string]: string | Json };

function load(lang: string, file: string): Json {
  return JSON.parse(fs.readFileSync(path.join(LOCALES, lang, file), 'utf8'));
}

function flatten(obj: Json, prefix = '', out = new Map<string, string>()): Map<string, string> {
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(full, value);
    else flatten(value, full, out);
  }
  return out;
}

const normalizeKey = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, '');

const files = (lang: string) => fs.readdirSync(path.join(LOCALES, lang)).filter(f => f.endsWith('.json')).sort();

describe('中英文案对齐', () => {
  it('两种语言的 namespace 文件一一对应', () => {
    expect(files('en')).toEqual(files('zh'));
  });

  for (const file of files('zh')) {
    it(`${file}：键集合一致（复数后缀归一）`, () => {
      const zh = [...new Set([...flatten(load('zh', file)).keys()].map(normalizeKey))].sort();
      const en = [...new Set([...flatten(load('en', file)).keys()].map(normalizeKey))].sort();
      expect(en).toEqual(zh);
    });

    it(`${file}：英文里没有中文`, () => {
      const offenders = [...flatten(load('en', file))]
        .filter(([, value]) => CJK.test(value) && !EN_CJK_ALLOWED.has(value))
        .map(([key, value]) => `${key}: ${value}`);
      expect(offenders).toEqual([]);
    });
  }
});
