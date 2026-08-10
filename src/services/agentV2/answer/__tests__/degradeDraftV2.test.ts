import { describe, expect, it } from 'vitest';
import { degradeDraftByAliases } from '../degradeDraftV2';

describe('degradeDraftByAliases', () => {
  it('删除引用了坏别名的整句，其余保留，citationQuotes 同步剔除', () => {
    const draft = '第一句结论成立 [[cite:src_1]]。第二句结论有问题 [[cite:src_2]]。第三句结论也成立 [[cite:src_3]]。';
    const result = degradeDraftByAliases({
      answerDraft: draft,
      citationQuotes: [
        { alias: 'src_1', quote: 'q1' },
        { alias: 'src_2', quote: 'q2' },
        { alias: 'src_3', quote: 'q3' },
      ],
      badAliases: ['src_2'],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).toContain('第一句结论成立');
    expect(result!.answerDraft).toContain('第三句结论也成立');
    expect(result!.answerDraft).not.toContain('第二句结论有问题');
    expect(result!.removedSentences).toHaveLength(1);
    expect(result!.remainingAliases).toEqual(['src_1', 'src_3']);
    expect(result!.citationQuotes).toEqual([
      { alias: 'src_1', quote: 'q1' },
      { alias: 'src_3', quote: 'q3' },
    ]);
  });

  it('同一坏别名在多处引用 → 全部所在句子都被删除', () => {
    const draft = '第一次提到坏别名 [[cite:src_1]]。中间正常句子 [[cite:src_2]]。第二次提到坏别名 [[cite:src_1]]。';
    const result = degradeDraftByAliases({
      answerDraft: draft,
      citationQuotes: [{ alias: 'src_1', quote: 'q1' }, { alias: 'src_2', quote: 'q2' }],
      badAliases: ['src_1'],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).toBe('中间正常句子 [[cite:src_2]]。');
    expect(result!.removedSentences).toHaveLength(2);
    expect(result!.remainingAliases).toEqual(['src_2']);
  });

  it('句界切分覆盖中英文标点与换行', () => {
    const draft = '中文句号结尾坏 [[cite:src_1]]。英文问号结尾好 [[cite:src_2]]?\n换行分隔的好句 [[cite:src_3]]';
    const result = degradeDraftByAliases({
      answerDraft: draft,
      badAliases: ['src_1'],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).not.toContain('中文句号结尾坏');
    expect(result!.answerDraft).toContain('英文问号结尾好');
    expect(result!.answerDraft).toContain('换行分隔的好句');
  });

  it('删完唯一一句后正文为空 → remainingAliases 为空数组（非 null，调用方据此判断"一条引用都不剩"）', () => {
    const result = degradeDraftByAliases({
      answerDraft: '唯一一句话 [[cite:src_1]]。',
      badAliases: ['src_1'],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).toBe('');
    expect(result!.remainingAliases).toEqual([]);
  });

  it('badAliases 为空 → 返回 null（没有可删的引用）', () => {
    const result = degradeDraftByAliases({
      answerDraft: '一句正常的话 [[cite:src_1]]。',
      badAliases: [],
    });
    expect(result).toBeNull();
  });

  it('badAliases 里的别名在正文里找不到真实标记（如疑似 malformed 别名）→ 返回 null', () => {
    const result = degradeDraftByAliases({
      answerDraft: '一句正常的话 [[cite:src_1]]。',
      badAliases: ['src_9'],
    });
    expect(result).toBeNull();
  });

  it('一个标记里混有好坏别名 → 整句仍被删除（含标记内的好别名）', () => {
    const draft = '混合引用的句子 [[cite:src_1,src_2]]。另一句好句 [[cite:src_3]]。';
    const result = degradeDraftByAliases({
      answerDraft: draft,
      badAliases: ['src_1'],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).toBe('另一句好句 [[cite:src_3]]。');
    expect(result!.remainingAliases).toEqual(['src_3']);
  });
});
