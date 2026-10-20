// @vitest-environment node
/**
 * blockIds.test.ts — 段落级块 id 的读写口径（段落引用 · 形态二）
 *
 * 出处角标指到哪一段全靠这几个纯函数：id 长什么样、行尾怎么剥、从一页 markdown 里
 * 怎么把那一段找回来。列表段落也能被引用，代码与引用块中的字面量仍保留。
 */
import { describe, it, expect } from 'vitest';
import {
  BLOCK_ID_RE,
  findBlockIndex,
  findBlockText,
  listCitableBlocks,
  newBlockId,
  stripBlockId,
  stripBlockIdLine,
  withBlockIdAt,
} from '../blockIds';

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

  it('列表项里的 id 指向该段落', () => {
    expect(findBlockText(page, 'ffff11')).toBe('列表项');
  });

  it('松散列表中的段落和标题只返回自身，不混入相邻项', () => {
    const source = '10. 第一段\n\n    第二段 ^abcd12\n\n    ### 标题 ^efgh34\n\n11. 后一项';
    expect(findBlockText(source, 'abcd12')).toBe('第二段');
    expect(findBlockText(source, 'efgh34')).toBe('标题');
    expect(findBlockIndex(source, 'abcd12')).toBe(2);
    expect(findBlockIndex(source, 'efgh34')).toBe(3);
  });
});

describe('findBlockIndex', () => {
  const page = [
    '---',
    'type: concept',
    '---',
    '',
    '第一段。',
    '',
    '## 小标题 ^ab12cd',
    '',
    '第三块，带 id。 ^k3f9a2',
    '',
    '- 列表项 ^ffff11',
  ].join('\n');

  it('数的是正文里的第几块，页头不算', () => {
    expect(findBlockIndex(page, 'ab12cd')).toBe(2);
    expect(findBlockIndex(page, 'k3f9a2')).toBe(3);
  });

  it('软换行的多行仍算一块', () => {
    expect(findBlockIndex('第一段。\n\n上半句，\n下半句。 ^k3f9a2', 'k3f9a2')).toBe(2);
  });

  it('列表项沿用所在块的段号，找不到就是 null', () => {
    expect(findBlockIndex(page, 'zzzz99')).toBeNull();
    expect(findBlockIndex(page, 'ffff11')).toBe(4);
    expect(findBlockIndex(page, '不是合法 id')).toBeNull();
  });
});

describe('listCitableBlocks', () => {
  const page = [
    '---',
    'type: concept',
    '---',
    '',
    '第一段。',
    '',
    '## 小标题',
    '',
    '- 列表项',
    '- 又一项',
    '',
    '| a | b |',
    '| --- | --- |',
    '',
    '第五块，带 id。 ^k3f9a2',
    '',
    '> 引用里的一段',
  ].join('\n');

  it('只列顶层的段落与标题：列表项、表格、引用块都不列', () => {
    expect(listCitableBlocks(page).map(b => b.text)).toEqual([
      '第一段。',
      '小标题',
      '第五块，带 id。',
    ]);
  });

  it('段号与 findBlockIndex 同口径：没列出来的块照样占号', () => {
    expect(listCitableBlocks(page).map(b => b.index)).toEqual([1, 2, 5]);
    expect(findBlockIndex(page, 'k3f9a2')).toBe(5);
  });

  it('已有的块 id 一并带出来，没打过就是 null', () => {
    expect(listCitableBlocks(page).map(b => b.blockId)).toEqual([null, null, 'k3f9a2']);
  });

  it('软换行的多行仍是一块，文字连着带上', () => {
    expect(listCitableBlocks('上半句，\n下半句。')).toEqual([
      { index: 1, text: '上半句，\n下半句。', blockId: null },
    ]);
  });
});

describe('withBlockIdAt', () => {
  const page = '---\ntype: concept\n---\n\n第一段。\n\n- 列表项\n\n第三块。 ^k3f9a2\n';

  it('把 ` ^id` 补在那一块的末行，页头原样留着', () => {
    const next = withBlockIdAt(page, 1, 'abc123');
    expect(next).toContain('第一段。 ^abc123');
    expect(next.startsWith('---\ntype: concept\n---\n')).toBe(true);
    expect(findBlockIndex(next, 'abc123')).toBe(1);
  });

  it('多行的块补在最后一行', () => {
    expect(withBlockIdAt('上半句，\n下半句。', 1, 'abc123')).toBe('上半句，\n下半句。 ^abc123');
  });

  it('块不在、打不了 id、已经有 id：一律原样返回', () => {
    expect(withBlockIdAt(page, 9, 'abc123')).toBe(page);
    expect(withBlockIdAt(page, 2, 'abc123')).toBe(page);
    expect(withBlockIdAt(page, 3, 'abc123')).toBe(page);
  });
});
