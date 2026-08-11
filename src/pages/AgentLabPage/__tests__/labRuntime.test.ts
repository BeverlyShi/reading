/**
 * AgentLabPage/__tests__/labRuntime.test.ts — Lab 内存版登记簿的别名分配语义
 *
 * Lab 与生产的唯一差异就在这颗桩上，所以它必须与 registryStore 同口径：
 * 同 candidateRef 幂等回原别名（一段材料只有一个 src_N），新 candidateRef 取 MAX+1。
 */

import { describe, expect, it } from 'vitest';
import { createLabRegistry } from '../labRuntime';

function candidate(candidateRef: string) {
  return {
    candidateRef,
    actionId: 'a1',
    researchSessionId: 'agent-lab:test',
    sourceType: 'book' as const,
    citable: true,
    resultId: candidateRef,
    snippet: '原文片段',
    sourceFacts: {},
  };
}

describe('createLabRegistry', () => {
  it('新候选按 MAX+1 递增分配 aliasOrdinal', async () => {
    const registry = createLabRegistry();
    const first = await registry.registerCandidate(candidate('cand_a'));
    const second = await registry.registerCandidate(candidate('cand_b'));
    expect(first.aliasOrdinal).toBe(1);
    expect(second.aliasOrdinal).toBe(2);
  });

  it('同 candidateRef 重放回原记录，不新增编号', async () => {
    const registry = createLabRegistry();
    await registry.registerCandidate(candidate('cand_a'));
    await registry.registerCandidate(candidate('cand_b'));
    const replayed = await registry.registerCandidate(candidate('cand_a'));
    expect(replayed.aliasOrdinal).toBe(1);
    const next = await registry.registerCandidate(candidate('cand_c'));
    expect(next.aliasOrdinal).toBe(3);
  });

  it('attempt 按登记顺序留痕，供导出 trace 对照', async () => {
    const registry = createLabRegistry();
    await registry.insertAttempt({
      actionId: 'a1',
      researchSessionId: 'agent-lab:test',
      turnIndex: 0,
      tool: 'search_books',
      query: '福贵',
      queryFingerprint: 'fp1',
      targetRefs: ['book:b1'],
      status: 'completed',
    });
    expect(registry.attempts).toHaveLength(1);
    expect(registry.attempts[0].tool).toBe('search_books');
  });
});
