/**
 * researcherCall.test.ts — research/researcherCall.ts 默认装配单测（延迟优化第三轮）
 *
 * mock 手法同 reviewServiceV2.test.ts：桩 chatComplete，断言默认实现传给它的 maxTokens。
 */
import { describe, expect, it, vi } from 'vitest';
import { chatComplete } from '../../llm/llmClient';
import { createResearcherCallService, FORCED_CLOSURE_MAX_TOKENS, RESEARCHER_CALL_MAX_TOKENS } from '../research/researcherCall';
import type { ChatResult } from '../../llm/types';

vi.mock('../../llm/llmClient', () => ({ chatComplete: vi.fn() }));

function chatResult(): ChatResult {
  return { content: '', finishReason: 'tool_calls', toolCalls: [] };
}

describe('createResearcherCallService · 默认装配 maxTokens', () => {
  it('未传 maxTokens（普通研究轮）→ chatComplete 收到 RESEARCHER_CALL_MAX_TOKENS（4000）', async () => {
    vi.mocked(chatComplete).mockResolvedValue(chatResult());
    const service = createResearcherCallService();
    await service.call({ messages: [], tools: [], signal: new AbortController().signal });

    expect(RESEARCHER_CALL_MAX_TOKENS).toBe(4000);
    expect(chatComplete).toHaveBeenCalledWith(
      'researcher',
      expect.any(Array),
      expect.objectContaining({ maxTokens: 4000 }),
    );
  });

  it('传入 maxTokens=FORCED_CLOSURE_MAX_TOKENS（forced 轮）→ 原样透传给 chatComplete', async () => {
    vi.mocked(chatComplete).mockResolvedValue(chatResult());
    const service = createResearcherCallService();
    await service.call({
      messages: [], tools: [], signal: new AbortController().signal, maxTokens: FORCED_CLOSURE_MAX_TOKENS,
    });

    expect(FORCED_CLOSURE_MAX_TOKENS).toBe(1500);
    expect(chatComplete).toHaveBeenCalledWith(
      'researcher',
      expect.any(Array),
      expect.objectContaining({ maxTokens: 1500 }),
    );
  });
});
