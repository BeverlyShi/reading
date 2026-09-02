/**
 * blockIds.test.ts — 段落级块 id 的读写口径（段落引用 · 形态二）
 *
 * 出处角标指到哪一段全靠这几个纯函数：id 长什么样、行尾怎么剥、从一页 markdown 里
 * 怎么把那一段找回来。列表项里的 ` ^xxx` 是字面量，不能被当成块 id——那会让角标指错地方。
 */
import { describe, it, expect } from 'vitest';
import { BLOCK_ID_RE, findBlockText, newBlockId, stripBlockId, stripBlockIdLine } from '../blockIds';

describe('newBlockId', () => {
  it('是 6 位小写字母数字', () => {
    for (let i = 0; i < 50; i += 1) {
      const id = newBlockId();
      expect(id).toHaveLength(6);
      expect(BLOCK_ID_RE.test(id)).toBe(true);
    }
  });
});

describe('stripBlockId', () => {
  it('剥掉行尾的 ` ^id`（连同前面那个空格）', () => {
    expect(stripBlockId('这是一段话。 ^k3f9a2')).toBe('这是一段话。');
    expect(stripBlockId('## 标题 ^ab12cd')).toBe('## 标题');
  });

  it('没有块 id 的原样返回', () => {
    expect(stripBlockId('这是一段话。')).toBe('这是一段话。');
    // 紧贴着没有空格的不算
    expect(stripBlockId('公式 x^k3f9a2')).toBe('公式 x^k3f9a2');
  });

  it('列表项里的 ` ^id` 是字面量，不剥', () => {
    expect(stripBlockIdLine('- 列表项 ^k3f9a2')).toBe('- 列表项 ^k3f9a2');
    expect(stripBlockIdLine('> 引用 ^k3f9a2')).toBe('> 引用 ^k3f9a2');
    expect(stripBlockIdLine('正文 ^k3f9a2')).toBe('正文');
  });
});

describe('findBlockText', () => {
  const page = [
    '# 折现率',
    '',
    '第一段没有 id。',
    '',
    '第二段带 id。 ^k3f9a2',
    '',
    '## 小标题 ^ab12cd',
    '',
    '- 列表项 ^ffff11',
  ].join('\n');

  it('找段落', () => {
    expect(findBlockText(page, 'k3f9a2')).toBe('第二段带 id。');
  });

  it('找标题（去掉 `#`）', () => {
    expect(findBlockText(page, 'ab12cd')).toBe('小标题');
  });

  it('段落软换行时把上面连着的行一并带上', () => {
    const src = '上半句，\n下半句。 ^k3f9a2';
    expect(findBlockText(src, 'k3f9a2')).toBe('上半句，\n下半句。');
  });

  it('找不到就是 null（段落已删）', () => {
    expect(findBlockText(page, 'zzzz99')).toBeNull();
  });

  it('列表项里的 id 不算', () => {
    expect(findBlockText(page, 'ffff11')).toBeNull();
  });
});
