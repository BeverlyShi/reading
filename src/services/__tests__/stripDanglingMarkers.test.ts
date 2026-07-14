import { describe, it, expect } from 'vitest';
import { stripDanglingMarkers } from '../stripDanglingMarkers';
import type { LedgerState, EvidenceEntry } from '../aiChatLedger';

// 构造测试用 ledger
function createTestLedger(eIds: number[], wIds: number[]): LedgerState {
  const evidence: EvidenceEntry[] = [
    ...eIds.map(id => ({
      id,
      quote: `evidence ${id}`,
      source: 'book' as const,
      sourceIndex: id,
      chunkId: `chunk-${id}`,
      cfiStart: '/2/4',
      cfiEnd: '/2/4',
      supports: [],
    })),
    ...wIds.map(id => ({
      id,
      quote: `web evidence ${id}`,
      source: 'web' as const,
      sourceIndex: 0,
      chunkId: '',
      cfiStart: '',
      cfiEnd: '',
      web: { url: `https://example.com/${id}`, pageTitle: `Page ${id}` },
      supports: [],
    })),
  ];

  return {
    questions: [],
    evidence,
    conflicts: [],
    nextEvidenceId: Math.max(...eIds, 0) + 1,
    nextWebEvidenceId: Math.max(...wIds, 0) + 1,
    rejectedCount: 0,
  };
}

describe('stripDanglingMarkers', () => {
  it('应保留全有效角标，输入输出全等', () => {
    const ledger = createTestLedger([1, 2, 3], [10, 11]);
    const text = '这是文本[E1]和[E2]以及[W10]。还有[E3][W11]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe(text);
  });

  it('应摘除无效 E 编号', () => {
    const ledger = createTestLedger([1], []);
    const text = '有效[E1]但无效[E999]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('有效[E1]但无效');
  });

  it('应摘除无效 W 编号', () => {
    const ledger = createTestLedger([], [10]);
    const text = '网页有效[W10]但无效[W888]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('网页有效[W10]但无效');
  });

  it('应处理 E/W 混合，部分有效部分无效', () => {
    const ledger = createTestLedger([1, 3], [10]);
    const text = '文本[E1]有效[E2]无效[W10]有效[W99]无效[E3]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('文本[E1]有效无效[W10]有效无效[E3]');
  });

  it('应处理角标格式变体（空格变化）', () => {
    const ledger = createTestLedger([1, 2, 3], []);
    const text = '[E1] [E 2] [E  3]';
    const result = stripDanglingMarkers(text, ledger);
    // 保留原文本排版，包括多空格
    expect(result).toBe('[E1] [E 2] [E  3]');
  });

  it('应摘除无效角标的格式变体', () => {
    const ledger = createTestLedger([1], []);
    const text = '[E1] [E 999] [E  888]';
    const result = stripDanglingMarkers(text, ledger);
    // 摘除无效角标，有效角标后的中间空格清除（行尾清理）
    expect(result).toBe('[E1]');
  });

  it('应处理连续角标', () => {
    const ledger = createTestLedger([1, 2], []);
    const text = '文本[E1][E2]后续';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('文本[E1][E2]后续');
  });

  it('摘除后应清理标点前的残余空格', () => {
    const ledger = createTestLedger([], []);
    const text = '结论 [E3]。';
    const result = stripDanglingMarkers(text, ledger);
    // E3 无效被摘除，标点前空格清理
    expect(result).toBe('结论。');
  });

  it('连续无效角标应折叠为单空格', () => {
    const ledger = createTestLedger([], []);
    const text = '甲 [E8] [E9] 乙';
    const result = stripDanglingMarkers(text, ledger);
    // 摘除后连续空格折叠
    expect(result).toBe('甲 乙');
  });

  it('未发生摘除的行即使含双空格也保持全等', () => {
    const ledger = createTestLedger([1, 2], []);
    const text = '文本  [E1]  [E2]  后续';
    const result = stripDanglingMarkers(text, ledger);
    // 全部有效无摘除，原排版保留
    expect(result).toBe('文本  [E1]  [E2]  后续');
  });

  it('表格行发生摘除时保留列间距不折叠', () => {
    const ledger = createTestLedger([1], []);
    const text = '| 内容 [E1] | 下一列  [E999]  | 结尾 |';
    const result = stripDanglingMarkers(text, ledger);
    // 发生摘除但含表格符，只做标点前清理不折叠空格（保护对齐）
    // 摘除后保留原间距，不做全行空格折叠
    expect(result).toBe('| 内容 [E1] | 下一列    | 结尾 |');
  });

  it('应摘除句末角标后的多余空格', () => {
    const ledger = createTestLedger([], []);
    const text = '句子[E1]  ';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('句子');
  });

  it('应保持多行 Markdown 换行原样不动', () => {
    const ledger = createTestLedger([1], []);
    const text = '第一行[E1]\n第二行[E999]\n第三行';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('第一行[E1]\n第二行\n第三行');
  });

  it('应处理多行混合有效无效', () => {
    const ledger = createTestLedger([1, 3], [10]);
    const text = '行1[E1]和[E2]\n行2[W10]和[W99]\n行3[E3]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('行1[E1]和\n行2[W10]和\n行3[E3]');
  });

  it('应处理句中角标摘除', () => {
    const ledger = createTestLedger([1], []);
    const text = '这是一个[E999]不存在的角标。';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('这是一个不存在的角标。');
  });

  it('应处理行首角标摘除', () => {
    const ledger = createTestLedger([], []);
    const text = '[E1]开头的句子';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('开头的句子');
  });

  it('应保留空行', () => {
    const ledger = createTestLedger([1], []);
    const text = '第一行[E1]\n\n第三行[E999]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('第一行[E1]\n\n第三行');
  });

  it('空文本应返回空', () => {
    const ledger = createTestLedger([], []);
    const text = '';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('');
  });

  it('仅有无效角标的文本应返回纯文本', () => {
    const ledger = createTestLedger([], []);
    const text = '[E1][E2][W10]';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('');
  });

  it('应处理 E 和 W 同时存在的场景', () => {
    const ledger = createTestLedger([1], [10]);
    const text = '文本[E1]有效[E999]无效[W10]有效[W888]无效[E1][W10]连续';
    const result = stripDanglingMarkers(text, ledger);
    expect(result).toBe('文本[E1]有效无效[W10]有效无效[E1][W10]连续');
  });
});
