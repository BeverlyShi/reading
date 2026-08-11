/**
 * loopMessages.test.ts — renderSearchToolResult 渲染（BEV-372 + BEV-377 P0-1 notice）
 *
 * 只测确定性渲染本身：同输入必须逐字节稳定（见 research/loopMessages.ts 头注释的
 * 前缀稳定性约束），notice 行渲染在候选列表之后、searchAvailability 之前。
 */
import { describe, it, expect } from 'vitest';
import { renderSearchToolResult } from '../research/loopMessages';
import type { SearchToolResult } from '../protocol';

function baseResult(overrides: Partial<SearchToolResult> = {}): SearchToolResult {
  return {
    toolUseId: 'tu-1',
    status: 'ok',
    candidates: [
      { alias: 'src_1', snippet: '原文片段', citable: true, source: 'book' },
    ],
    budgetRemaining: { searchCalls: 5, pageReads: 3 },
    ...overrides,
  };
}

describe('renderSearchToolResult · notice（BEV-377 P0-1）', () => {
  it('带 notice → 渲染出该行，且位置在候选列表之后、searchAvailability 之前', () => {
    const result = baseResult({ notice: '本次命中的书为短文档，已一次性返回其全部内容。' });
    const text = renderSearchToolResult(result);
    const lines = text.split('\n');
    const candidateIdx = lines.findIndex(l => l.startsWith('- src_1'));
    const noticeIdx = lines.findIndex(l => l.startsWith('notice: '));
    const budgetIdx = lines.findIndex(l => l.startsWith('searchAvailability: '));
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(noticeIdx).toBeGreaterThan(candidateIdx);
    expect(noticeIdx).toBeLessThan(budgetIdx);
    expect(text).toContain('notice: 本次命中的书为短文档，已一次性返回其全部内容。');
  });

  it('不带 notice → 不渲染该行', () => {
    const text = renderSearchToolResult(baseResult());
    expect(text).not.toContain('notice:');
  });

  it('同一 SearchToolResult 重复渲染逐字节稳定', () => {
    const result = baseResult({ notice: '继续检索不会有新结果。' });
    expect(renderSearchToolResult(result)).toBe(renderSearchToolResult(result));
  });

  it('code review 修复 5：不带 notice 的输入重复渲染同样逐字节稳定', () => {
    const result = baseResult();
    expect(renderSearchToolResult(result)).toBe(renderSearchToolResult(result));
  });
});

describe('renderSearchToolResult · 二值化预算可见性（P0-4b，BEV-368 §8.5）', () => {
  it('预算充裕 → searchAvailability/pageReadAvailability 均 available，不含剩余次数数字', () => {
    const text = renderSearchToolResult(baseResult({ budgetRemaining: { searchCalls: 3, pageReads: 2 } }));
    expect(text).toContain('searchAvailability: available');
    expect(text).toContain('pageReadAvailability: available');
    expect(text).not.toContain('budgetRemaining');
    expect(text).not.toMatch(/searchCalls=\d/);
    expect(text).not.toMatch(/pageReads=\d/);
  });

  it('预算耗尽 → closure_required', () => {
    const text = renderSearchToolResult(baseResult({ budgetRemaining: { searchCalls: 0, pageReads: 0 } }));
    expect(text).toContain('searchAvailability: closure_required');
    expect(text).toContain('pageReadAvailability: closure_required');
  });
});

describe('renderSearchToolResult · availability 反映来源耗尽（BEV-386 层 2）', () => {
  it('预算充裕但 sourcesExhausted=true → searchAvailability 仍报 closure_required，不与拒绝消息矛盾', () => {
    const text = renderSearchToolResult(baseResult({
      status: 'rejected',
      rejection: { code: 'source_exhausted', message: '这些来源已经完整读取；重复搜索不会产生新证据。' },
      budgetRemaining: { searchCalls: 8, pageReads: 3 },
      sourcesExhausted: true,
    }));
    expect(text).toContain('searchAvailability: closure_required');
    // 未涉及 read_page 的场景不应连带误报
    expect(text).toContain('pageReadAvailability: available');
  });

  it('预算充裕但 pageReadPermanentlyUnavailable=true（book_only）→ pageReadAvailability 报 closure_required', () => {
    const text = renderSearchToolResult(baseResult({
      budgetRemaining: { searchCalls: 5, pageReads: 3 },
      pageReadPermanentlyUnavailable: true,
    }));
    expect(text).toContain('searchAvailability: available');
    expect(text).toContain('pageReadAvailability: closure_required');
  });

  it('两个标记都缺省（未涉及层 2 场景）→ 行为与改动前一致，只看预算', () => {
    const text = renderSearchToolResult(baseResult({ budgetRemaining: { searchCalls: 5, pageReads: 3 } }));
    expect(text).toContain('searchAvailability: available');
    expect(text).toContain('pageReadAvailability: available');
  });
});

describe('renderSearchToolResult · 候选来历标记（BEV-378：citable → origin）', () => {
  it('web 检索摘要（origin=search）→ [snippet] 标记', () => {
    const result = baseResult({
      candidates: [
        { alias: 'src_1', snippet: '摘要正文', citable: true, source: 'example.com', origin: 'search' },
      ],
    });
    const text = renderSearchToolResult(result);
    expect(text).toContain('- src_1 [snippet] [日期未知] example.com: 摘要正文');
  });

  it('read_page 抽取产物（origin=read_page）→ [page] 标记', () => {
    const result = baseResult({
      candidates: [
        { alias: 'src_2', snippet: '正文段落', citable: true, source: 'example.com', origin: 'read_page' },
      ],
    });
    const text = renderSearchToolResult(result);
    expect(text).toContain('- src_2 [page] [日期未知] example.com: 正文段落');
  });

  it('book 候选（不带 origin）→ [book] 标记', () => {
    const result = baseResult({
      candidates: [
        { alias: 'src_1', snippet: '原文片段', citable: true, source: 'book' },
      ],
    });
    const text = renderSearchToolResult(result);
    expect(text).toContain('- src_1 [book] book: 原文片段');
  });

  it('snippet 为空串（如骨架候选，标题已由 source 承载）→ 省略冒号尾巴，不留空冒号', () => {
    const result = baseResult({
      candidates: [
        { alias: 'src_1', snippet: '', citable: true, source: '《书名》· Introduction' },
      ],
    });
    const text = renderSearchToolResult(result);
    expect(text).toContain('- src_1 [book] 《书名》· Introduction');
    expect(text).not.toContain('Introduction:');
  });
});

describe('renderSearchToolResult · contextNote 分栏渲染（P0-3B，BEV-368 §8.4）', () => {
  it('候选带 contextNote → 正文行之后另起一行，显式标注 non-citable', () => {
    const result = baseResult({
      candidates: [
        {
          alias: 'src_1',
          snippet: '原文片段',
          citable: true,
          source: 'book',
          contextNote: '这段说明为什么命中',
        },
      ],
    });
    const text = renderSearchToolResult(result);
    const lines = text.split('\n');
    const candidateIdx = lines.findIndex(l => l.startsWith('- src_1'));
    const noteIdx = lines.findIndex(l => l.includes('context_note [non-citable]:'));
    expect(candidateIdx).toBeGreaterThan(-1);
    expect(noteIdx).toBe(candidateIdx + 1);
    expect(text).toContain('context_note [non-citable]: 这段说明为什么命中');
    // 正文行本身不变（不能只靠字段名暗示，note 必须独立成行、不混进正文）
    expect(text).toContain('- src_1 [book] book: 原文片段');
  });

  it('候选不带 contextNote → 不渲染该行，输出与改动前逐字节一致', () => {
    const result = baseResult({
      candidates: [
        { alias: 'src_1', snippet: '原文片段', citable: true, source: 'book' },
      ],
    });
    const text = renderSearchToolResult(result);
    expect(text).not.toContain('context_note');
    expect(text).toContain('- src_1 [book] book: 原文片段');
  });
});

describe('renderSearchToolResult · web 候选日期标记（特斯拉方案 3）', () => {
  it('带 publishedAt → 来历标记后渲染 [日期: YYYY-MM-DD]', () => {
    const result = baseResult({
      candidates: [
        {
          alias: 'src_1',
          snippet: 'TSLA closed at 328.58.',
          citable: true,
          source: 'example.com · 行情快讯',
          origin: 'search',
          publishedAt: '2026-08-07',
        },
      ],
    });
    expect(renderSearchToolResult(result))
      .toContain('- src_1 [snippet] [日期: 2026-08-07] example.com · 行情快讯: TSLA closed at 328.58.');
  });

  it('缺 publishedAt → 显式渲染 [日期未知]，不能省略（省略等于默认它是新的）', () => {
    const result = baseResult({
      candidates: [
        { alias: 'src_1', snippet: '正文段落', citable: true, source: 'example.com', origin: 'read_page' },
      ],
    });
    expect(renderSearchToolResult(result)).toContain('[日期未知]');
  });

  it('book 候选不带日期标记（书没有发布日期语义）', () => {
    const text = renderSearchToolResult(baseResult());
    expect(text).not.toContain('日期');
  });
});
