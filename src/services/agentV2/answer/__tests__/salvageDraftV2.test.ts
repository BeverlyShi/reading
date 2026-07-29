import { describe, expect, it } from 'vitest';
import { salvageDraftByExcerpts } from '../salvageDraftV2';
import type { SemanticReviewCheck } from '../../protocol';

function check(claimExcerpt?: string): SemanticReviewCheck {
  return {
    code: 'fabricated_fact',
    severity: 'material',
    analysis: 'x',
    ...(claimExcerpt ? { claimExcerpt } : {}),
  };
}

describe('salvageDraftByExcerpts', () => {
  it('删除包含 claimExcerpt 的整句，其余保留，limitations 追加说明', () => {
    const draft = '第一句结论成立 [[cite:src_1]]。应流股份42%营收来自SpaceX订单 [[cite:src_3]]。第三句结论也成立 [[cite:src_2]]。';
    const result = salvageDraftByExcerpts({
      answerDraft: draft,
      limitations: ['原有局限'],
      materialChecks: [check('应流股份42%营收来自SpaceX订单')],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).toContain('第一句结论成立');
    expect(result!.answerDraft).toContain('第三句结论也成立');
    expect(result!.answerDraft).not.toContain('应流股份');
    expect(result!.removedSentences).toHaveLength(1);
    expect(result!.limitations[0]).toBe('原有局限');
    expect(result!.limitations[1]).toContain('已从回答中移除');
  });

  it('excerpt 跨空白/换行仍能定位（空白归一匹配）', () => {
    const draft = '甲论断 [[cite:src_1]]。乙公司  签了\n4730万英镑的合同 [[cite:src_2]]。丙论断 [[cite:src_3]]。';
    const result = salvageDraftByExcerpts({
      answerDraft: draft,
      materialChecks: [check('乙公司签了4730万英镑的合同')],
    });
    expect(result).not.toBeNull();
    expect(result!.answerDraft).not.toContain('4730万');
  });

  it('任何一条 material check 缺 claimExcerpt → 不抢救返回 null', () => {
    const result = salvageDraftByExcerpts({
      answerDraft: '甲。乙。',
      materialChecks: [check('甲'), check(undefined)],
    });
    expect(result).toBeNull();
  });

  it('excerpt 定位不到（草稿已被 repair 改写）→ 返回 null', () => {
    const result = salvageDraftByExcerpts({
      answerDraft: '完全无关的内容。',
      materialChecks: [check('找不到的句子')],
    });
    expect(result).toBeNull();
  });

  it('删除后正文为空 → 返回 null（不交付空壳）', () => {
    const result = salvageDraftByExcerpts({
      answerDraft: '唯一一句有问题的话。',
      materialChecks: [check('唯一一句有问题的话')],
    });
    expect(result).toBeNull();
  });

  it('多条 material check 全部命中时逐条删除', () => {
    const draft = '好句 [[cite:src_1]]。坏句一。中句 [[cite:src_2]]。坏句二。';
    const result = salvageDraftByExcerpts({
      answerDraft: draft,
      materialChecks: [check('坏句一'), check('坏句二')],
    });
    expect(result).not.toBeNull();
    expect(result!.removedSentences).toHaveLength(2);
    expect(result!.answerDraft).toContain('好句');
    expect(result!.answerDraft).toContain('中句');
  });
});
