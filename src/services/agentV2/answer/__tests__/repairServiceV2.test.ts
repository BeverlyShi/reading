/**
 * repairServiceV2.test.ts — Repair v2 单测（BEV-377 P1-3：allowlist 带内容节选 + 重映射优先于删除）
 *
 * 覆盖：allowlist 序列化进 payload 含 excerpt；修复只能保留原稿已有别名、不得新增事实，
 * 并锁定综合结论与缺席证据的收窄规则。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createRepairServiceV2,
  repairExcerptCharsFor,
  REPAIR_ALLOWLIST_EXCERPT_MAX_CHARS,
  REPAIR_ALLOWLIST_EXCERPT_MIN_CHARS,
  REPAIR_ALLOWLIST_TOTAL_EXCERPT_BUDGET_CHARS,
  type RepairAllowlistEntry,
  type RepairV2Input,
} from '../repairServiceV2';
import type { ChatResult } from '../../../llm/types';

function chatResult(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

const CONTRACT: RepairV2Input['contract'] = {
  resolvedQuestion: '作者为什么反对经验主义？',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
};

function baseInput(overrides: Partial<RepairV2Input> = {}): RepairV2Input {
  return {
    answerDraft: '这是回答草稿 [[cite:src_1]]。',
    coverage: 'complete',
    contract: CONTRACT,
    issues: [{ code: 'citation_mismatch', message: '现有论断与引用不匹配。' }],
    allowlist: [
      { alias: 'src_1', sourceType: 'book', summary: '活着 · 第一章', excerpt: '原文节选……' } satisfies RepairAllowlistEntry,
    ],
    ...overrides,
  };
}

describe('createRepairServiceV2 — allowlist 含 excerpt（BEV-377 P1-3）', () => {
  it('allowlist 序列化进 payload 时携带 excerpt 字段', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ content: string | null }>;
    const userMessage = messages.find(m => typeof m.content === 'string' && m.content.includes('<allowlist>'));
    expect(userMessage?.content).toContain('原文节选……');
    expect(userMessage?.content).toContain('"excerpt"');
  });
});

describe('createRepairServiceV2 — system prompt 关键词（BEV-377 P1-3）', () => {
  it('要求 repair() 不新增事实或别名，原稿无可保留引用时交系统兜底', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ role: string; content: string | null }>;
    const systemMessage = messages.find(m => m.role === 'system');
    expect(systemMessage?.content).toContain('不得新增任何原草稿没有的事实性主张');
    expect(systemMessage?.content).toContain('不得新增引用别名');
    expect(systemMessage?.content).toContain('交由系统兜底');
    expect(systemMessage?.content).toContain('excerpt');
  });

  it('P0-4：修复动作收窄为「换一句 excerpt 逐字原文，换不出就删句删引用」，不再提及已裁剪的 unsupported_synthesis/absence_handling', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ role: string; content: string | null }>;
    const systemMessage = messages.find(m => m.role === 'system');
    expect(systemMessage?.content).toContain('删除该句及其引用');
    expect(systemMessage?.content).not.toContain('unsupported_synthesis');
    expect(systemMessage?.content).not.toContain('absence_handling');
  });
});

describe('createRepairServiceV2 — 逐字引文依据（BEV-378 P0）', () => {
  it('解析并透传 citationQuotes', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      answerDraft: '修复后正文 [[cite:src_1]]。',
      coverage: 'partial',
      limitations: ['缺材料'],
      citationQuotes: [{ alias: 'src_1', quote: '原文节选' }],
    })));
    const result = await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);
    expect(result.citationQuotes).toEqual([{ alias: 'src_1', quote: '原文节选' }]);
  });

  it('citationQuotes 缺省不触发格式重试（缺失由作答闸门判 quote_missing）', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    const result = await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(result.citationQuotes).toBeUndefined();
  });

  it('system prompt 要求从 excerpt 逐字复制、保持原文语种，并交代 quote_unverified 的修法', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ role: string; content: string | null }>;
    const systemMessage = messages.find(m => m.role === 'system');
    expect(systemMessage?.content).toContain('citationQuotes');
    expect(systemMessage?.content).toContain('逐字复制');
    expect(systemMessage?.content).toContain('原文语种');
    expect(systemMessage?.content).toContain('quote_unverified');
  });
});

describe('createRepairServiceV2 — 单调收窄边界', () => {
  it('不得把 partial 升级为 complete，payload 不携带按提交来源区分的政策文本', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete })
      .repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ content: string | null }>;
    const systemMessage = messages[0];
    expect(systemMessage?.content).toContain('不得把 partial 升级为 complete');
    const userMessage = messages.find(m => typeof m.content === 'string' && m.content.includes('<allowlist>'));
    expect(userMessage?.content).not.toContain('本次由系统代为提交');
    expect(userMessage?.content).not.toContain('本次提交由研究员');
  });

  it('输出新增原稿没有的 alias → 两次尝试都被拒绝（P0-4：input 未给 citationQuotes 时并集退化为原有的单一 answerDraft 口径，不放宽）', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      answerDraft: '改写稿 [[cite:src_2]]。',
      coverage: 'partial',
      limitations: ['原引用不足'],
      citationQuotes: [{ alias: 'src_2', quote: '另一条材料的原文节选' }],
    })));
    await expect(createRepairServiceV2({ complete })
      .repair(baseInput({
        allowlist: [
          ...baseInput().allowlist,
          { alias: 'src_2', sourceType: 'book', summary: '另一来源', excerpt: '另一条材料的原文节选' },
        ],
      }), new AbortController().signal))
      .rejects.toThrow('repair must not add citation aliases: src_2');
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('P0-4：允许集合是 aliasesIn(answerDraft) ∪ 原 citationQuotes 的 alias——原正文无引用，citationQuotes 含 src_1 → 修复稿使用 src_1 被允许', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      answerDraft: '补上引用后的回答 [[cite:src_1]]。',
      coverage: 'partial',
      limitations: ['缺材料'],
      citationQuotes: [{ alias: 'src_1', quote: '原文节选……' }],
    })));
    const result = await createRepairServiceV2({ complete }).repair(baseInput({
      answerDraft: '这是回答草稿，没有引用。',
      citationQuotes: [{ alias: 'src_1', quote: '原文节选……' }],
    }), new AbortController().signal);
    expect(result.answerDraft).toContain('[[cite:src_1]]');
  });

  it('P0-4：使用并集外（既不在 answerDraft 也不在原 citationQuotes 里）的 src_2 仍被拒绝', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      answerDraft: '补上引用后的回答 [[cite:src_2]]。',
      coverage: 'partial',
      limitations: ['缺材料'],
      citationQuotes: [{ alias: 'src_2', quote: '另一条材料的原文节选' }],
    })));
    await expect(createRepairServiceV2({ complete }).repair(baseInput({
      answerDraft: '这是回答草稿，没有引用。',
      citationQuotes: [{ alias: 'src_1', quote: '原文节选……' }],
    }), new AbortController().signal))
      .rejects.toThrow('repair must not add citation aliases: src_2');
  });

  it('修复只保留原 alias，且不修改输入 research output 边界对象', async () => {
    const repairInput = baseInput();
    const before = structuredClone(repairInput);
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      answerDraft: '收窄后的回答 [[cite:src_1]]。',
      coverage: 'partial',
      limitations: ['只能确认现有证据范围'],
      citationQuotes: [{ alias: 'src_1', quote: '原文节选……' }],
    })));
    const result = await createRepairServiceV2({ complete })
      .repair(repairInput, new AbortController().signal);
    expect(repairInput).toEqual(before);
    expect(result.answerDraft).toContain('[[cite:src_1]]');
    expect(result.answerDraft).not.toContain('src_2');
  });
});

describe('repairExcerptCharsFor — allowlist 体积按候选数摊分（BEV-378 P0）', () => {
  it('候选少时给足上限', () => {
    expect(repairExcerptCharsFor(1)).toBe(REPAIR_ALLOWLIST_EXCERPT_MAX_CHARS);
    expect(repairExcerptCharsFor(20)).toBe(REPAIR_ALLOWLIST_EXCERPT_MAX_CHARS);
  });

  it('候选多时压缩每条篇幅，总量守住预算', () => {
    const count = 40;
    const per = repairExcerptCharsFor(count);
    expect(per).toBeLessThan(REPAIR_ALLOWLIST_EXCERPT_MAX_CHARS);
    expect(per * count).toBeLessThanOrEqual(REPAIR_ALLOWLIST_TOTAL_EXCERPT_BUDGET_CHARS);
  });

  it('压缩有下限——再多候选也不会把节选压到读不懂', () => {
    expect(repairExcerptCharsFor(10000)).toBe(REPAIR_ALLOWLIST_EXCERPT_MIN_CHARS);
  });

  it('条数为 0 时返回上限（不做除零）', () => {
    expect(repairExcerptCharsFor(0)).toBe(REPAIR_ALLOWLIST_EXCERPT_MAX_CHARS);
  });
});
