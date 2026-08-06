/**
 * queryLanguage.test.ts — query 与目标资源语言机械一致性判定的纯函数测试（P0-2）
 *
 * 覆盖中/英/混合/空/未知各况：宁可漏拦不可误拦是硬要求，混合与拿不准的场景必须放行。
 */
import { describe, expect, it } from 'vitest';
import { isQueryLanguageMismatch } from '../research/tools/queryLanguage';

describe('isQueryLanguageMismatch · 目标语言 zh', () => {
  it('纯英文 query → 明显不符', () => {
    expect(isQueryLanguageMismatch('How does the book define "Busy Brain"?', 'zh')).toBe(true);
  });

  it('纯中文 query → 不判不符', () => {
    expect(isQueryLanguageMismatch('作者如何定义"忙碌大脑"', 'zh')).toBe(false);
  });

  it('中文夹英文专名 → 仍放行（不能因专名误拦）', () => {
    expect(isQueryLanguageMismatch('作者对 Busy Brain 的定义', 'zh')).toBe(false);
  });

  it('空/纯空白 query → 放行（由 invalid_arguments 闸单独处理）', () => {
    expect(isQueryLanguageMismatch('', 'zh')).toBe(false);
    expect(isQueryLanguageMismatch('   ', 'zh')).toBe(false);
  });

  it('纯数字/符号 query（无字母类字符）→ 拿不准，放行', () => {
    expect(isQueryLanguageMismatch('2024 GDP', 'zh')).toBe(true); // 含拉丁字母、无 CJK → 不符
    expect(isQueryLanguageMismatch('2024 %', 'zh')).toBe(false); // 无任何字母类字符 → 拿不准
  });
});

describe('isQueryLanguageMismatch · 目标语言 en', () => {
  it('纯中文 query → 明显不符', () => {
    expect(isQueryLanguageMismatch('作者如何定义"忙碌大脑"', 'en')).toBe(true);
  });

  it('纯英文 query → 不判不符', () => {
    expect(isQueryLanguageMismatch('How does the book define "Busy Brain"?', 'en')).toBe(false);
  });

  it('英文为主夹少量中文（占比 ≤50%）→ 放行', () => {
    expect(isQueryLanguageMismatch('What does 忙碌大脑 mean in this book?', 'en')).toBe(false);
  });

  it('中文为主夹少量英文（CJK 占比 >50%）→ 判不符', () => {
    expect(isQueryLanguageMismatch('作者为什么认为 open source 毫无价值', 'en')).toBe(true);
  });

  it('空/纯空白 query → 放行', () => {
    expect(isQueryLanguageMismatch('', 'en')).toBe(false);
    expect(isQueryLanguageMismatch('   ', 'en')).toBe(false);
  });

  it('无字母类字符（未知）→ 拿不准，放行', () => {
    expect(isQueryLanguageMismatch('2024 42%', 'en')).toBe(false);
  });
});
