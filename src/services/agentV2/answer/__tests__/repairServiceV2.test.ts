/**
 * repairServiceV2.test.ts — Repair v2 单测（BEV-377 P1-3：allowlist 带内容节选 + 重映射优先于删除）
 *
 * 覆盖：allowlist 序列化进 payload 含 excerpt；system prompt 含"改挂"（重映射优先级）
 * 与"至少一条"（零引用兜底）关键词。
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
    answerDraft: '这是回答草稿 [[cite:src_9]]。',
    coverage: 'complete',
    contract: CONTRACT,
    issues: [{ code: 'unknown_alias', message: '引用了不存在的别名 src_9。' }],
    allowlist: [
      { alias: 'src_1', sourceType: 'book', summary: '活着 · 第一章', excerpt: '原文节选……' } satisfies RepairAllowlistEntry,
    ],
    submissionOrigin: 'researcher',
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
  it('要求 repair() 实际发出的 system prompt 含"改挂"与"至少一条"', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ role: string; content: string | null }>;
    const systemMessage = messages.find(m => m.role === 'system');
    expect(systemMessage?.content).toContain('改挂');
    expect(systemMessage?.content).toContain('至少一条');
    expect(systemMessage?.content).toContain('excerpt');
  });

  it('允许在审查指出前提不符时加入前提纠偏说明（BEV-377 P1-4）', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete }).repair(baseInput(), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ role: string; content: string | null }>;
    const systemMessage = messages.find(m => m.role === 'system');
    expect(systemMessage?.content).toContain('问题前提与材料不符');
    expect(systemMessage?.content).toContain('不算新增事实性主张');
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

describe('createRepairServiceV2 — coverage 升级许可（P0-4b，BEV-368 §8.5）', () => {
  it('submissionOrigin=researcher → payload 提示允许升级为 complete', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete })
      .repair(baseInput({ submissionOrigin: 'researcher' }), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ content: string | null }>;
    const userMessage = messages.find(m => typeof m.content === 'string' && m.content.includes('<allowlist>'));
    expect(userMessage?.content).toContain('可以把 coverage 从 "partial" 升级为 "complete"');
  });

  it('submissionOrigin=system_fallback → payload 明确不得升级', async () => {
    const complete = vi.fn().mockResolvedValue(
      chatResult('{"answerDraft":"修复后正文 [[cite:src_1]]。","coverage":"partial","limitations":["缺材料"]}'),
    );
    await createRepairServiceV2({ complete })
      .repair(baseInput({ submissionOrigin: 'system_fallback' }), new AbortController().signal);

    const messages = complete.mock.calls[0][0] as Array<{ content: string | null }>;
    const userMessage = messages.find(m => typeof m.content === 'string' && m.content.includes('<allowlist>'));
    expect(userMessage?.content).toContain('coverage 不得从 "partial" 升级为 "complete"');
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
