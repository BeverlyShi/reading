/**
 * answer/__tests__/renderAnswerV2.test.ts — Finalize v2 渲染
 *
 * 重点覆盖 BEV-378 P0 的用户可感知承诺：点引用跳过去，落点是**引文那几句**而不是整段 chunk
 * 开头。定位数据来自 Evidence.payload.quoteLocators（验真时算出），取不到时回落段级 CFI。
 */
import { describe, expect, it } from 'vitest';
import { evidenceV2ToDisplay, renderFinalAnswerV2 } from '../renderAnswerV2';
import { type EvidenceV2Record } from '../../protocol';

function bookEvidence(payload: Partial<EvidenceV2Record['payload']> = {}): EvidenceV2Record {
  return {
    id: 'ev2_1',
    researchSessionId: 'research:task-1',
    conversationId: 'conv-1',
    sourceType: 'book',
    candidateRef: 'cand_book_1',
    payload: {
      quote: 'The SHIFT method starts with sleep',
      aliasOrdinal: 1,
      sourceFacts: {
        bookRef: 'book:b1',
        bookTitle: 'The Busy Brain Cure',
        chapterTitle: 'Chapter 1',
        cfiStart: 'epubcfi(/6/4!/para-start)',
        cfiEnd: 'epubcfi(/6/4!/para-end)',
      },
      ...payload,
    },
  };
}

describe('evidenceV2ToDisplay · 书内引用的跳转定位（BEV-378 P0）', () => {
  it('有句级定位 → 跳到引文所在的那一句，而不是整段开头', () => {
    const display = evidenceV2ToDisplay(bookEvidence({ quoteLocators: ['epubcfi(/6/4!/s2)'] }));
    expect(display.sourceType).toBe('book');
    if (display.sourceType !== 'book') return;
    expect(display.locator.cfiStart).toBe('epubcfi(/6/4!/s2)');
    // 单句：不产出多余的 cfiEnd
    expect(display.locator.cfiEnd).toBeUndefined();
  });

  it('引文跨多句 → 高亮区间覆盖首尾句', () => {
    const display = evidenceV2ToDisplay(
      bookEvidence({ quoteLocators: ['epubcfi(/6/4!/s2)', 'epubcfi(/6/4!/s3)'] }),
    );
    if (display.sourceType !== 'book') return;
    expect(display.locator.cfiStart).toBe('epubcfi(/6/4!/s2)');
    expect(display.locator.cfiEnd).toBe('epubcfi(/6/4!/s3)');
  });

  it('无句级定位（PDF 页级 / 旧数据 / 定位失败）→ 回落段级 CFI，即旧行为', () => {
    const display = evidenceV2ToDisplay(bookEvidence());
    if (display.sourceType !== 'book') return;
    expect(display.locator.cfiStart).toBe('epubcfi(/6/4!/para-start)');
    expect(display.locator.cfiEnd).toBe('epubcfi(/6/4!/para-end)');
  });

  it('quoteLocators 为空数组 → 同样回落段级，不产出空定位串', () => {
    const display = evidenceV2ToDisplay(bookEvidence({ quoteLocators: [] }));
    if (display.sourceType !== 'book') return;
    expect(display.locator.cfiStart).toBe('epubcfi(/6/4!/para-start)');
  });

  it('展示的 quote 是验真过的逐字引文，不是整段 chunk', () => {
    const display = evidenceV2ToDisplay(bookEvidence({ quoteLocators: ['epubcfi(/6/4!/s2)'] }));
    expect(display.sourceType === 'book' && display.quote).toBe('The SHIFT method starts with sleep');
  });
});

describe('renderFinalAnswerV2 · 角标与证据', () => {
  it('引用标记换成 [C n] 角标，证据按引用顺序带上句级定位', () => {
    const evidence = bookEvidence({ quoteLocators: ['epubcfi(/6/4!/s2)'] });
    const final = renderFinalAnswerV2({
      answerDraft: '结论如此 [[cite:src_1]]。',
      coverage: 'complete',
      citations: [{ alias: 'src_1', candidateRef: 'cand_book_1', evidenceId: 'ev2_1' }],
      evidenceByCandidateRef: new Map([['cand_book_1', evidence]]),
    });
    expect(final.body).toBe('结论如此 [C1]。');
    expect(final.evidenceIds).toEqual(['ev2_1']);
    expect(final.evidence).toHaveLength(1);
    const shown = final.evidence![0];
    expect(shown.sourceType === 'book' && shown.locator.cfiStart).toBe('epubcfi(/6/4!/s2)');
  });
});
