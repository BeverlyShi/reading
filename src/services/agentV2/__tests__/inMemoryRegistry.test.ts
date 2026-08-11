/**
 * inMemoryRegistry.test.ts — 登记簿内存替身的语义（testing/inMemoryRegistry.ts）
 *
 * Lab 与 e2e harness 跟生产的唯一差异就在这颗桩上，所以它必须与 registryStore 同口径：
 * 同 candidateRef 幂等回原别名（一段材料只有一个 src_N）、新 candidateRef 取 MAX+1、
 * 读页升级只换快照不动别名。
 */

import { describe, expect, it } from 'vitest';
import { createInMemoryRegistry } from '../testing/inMemoryRegistry';

const SESSION_ID = 'agent-lab:test';

function candidate(candidateRef: string) {
  return {
    candidateRef,
    actionId: 'a1',
    researchSessionId: SESSION_ID,
    sourceType: 'book' as const,
    citable: true,
    resultId: candidateRef,
    snippet: '原文片段',
    sourceFacts: {},
  };
}

describe('createInMemoryRegistry', () => {
  it('新候选按 MAX+1 递增分配 aliasOrdinal', async () => {
    const registry = createInMemoryRegistry();
    const first = await registry.registerCandidate(candidate('cand_a'));
    const second = await registry.registerCandidate(candidate('cand_b'));
    expect(first.aliasOrdinal).toBe(1);
    expect(second.aliasOrdinal).toBe(2);
  });

  it('同 candidateRef 重放回原记录，不新增编号', async () => {
    const registry = createInMemoryRegistry();
    await registry.registerCandidate(candidate('cand_a'));
    await registry.registerCandidate(candidate('cand_b'));
    const replayed = await registry.registerCandidate(candidate('cand_a'));
    expect(replayed.aliasOrdinal).toBe(1);
    const next = await registry.registerCandidate(candidate('cand_c'));
    expect(next.aliasOrdinal).toBe(3);
  });

  it('attempt 按登记顺序留痕，供导出 trace 对照', async () => {
    const registry = createInMemoryRegistry();
    await registry.insertAttempt({
      actionId: 'a1',
      researchSessionId: SESSION_ID,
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

  it('先 register 后 upgrade：别名不变，快照换成全文', async () => {
    const registry = createInMemoryRegistry();
    const registered = await registry.registerCandidate({
      ...candidate('cand_web'),
      sourceType: 'web',
      snippet: '搜索摘要',
      sourceFacts: { url: 'https://example.com/a', origin: 'search' },
      origin: 'search',
    });
    const upgraded = await registry.upgradeCandidateSnapshot(SESSION_ID, 'cand_web', {
      snippet: '读页抓到的全文正文……',
      sourceFacts: { url: 'https://example.com/a', origin: 'read_page' },
      origin: 'read_page',
    });

    expect(upgraded?.aliasOrdinal).toBe(registered.aliasOrdinal);
    expect(upgraded?.actionId).toBe(registered.actionId);
    expect(upgraded?.snippet).toBe('读页抓到的全文正文……');
    expect(upgraded?.origin).toBe('read_page');
    expect(registry.upgrades).toHaveLength(1);
    // 后续读取（含 candidateByAlias）拿到的是升级过的那一版
    expect((await registry.candidateByAlias(SESSION_ID, registered.aliasOrdinal))?.snippet)
      .toBe('读页抓到的全文正文……');
  });

  it('升级未登记的 candidateRef 返回 null（调用方据此回落 registerCandidate）', async () => {
    const registry = createInMemoryRegistry();
    const upgraded = await registry.upgradeCandidateSnapshot(SESSION_ID, 'cand_missing', {
      snippet: '全文',
      sourceFacts: {},
      origin: 'read_page',
    });
    expect(upgraded).toBeNull();
  });

  it('snapshot 未给 origin 时写空，不保留旧值（同生产 UPDATE 语义）', async () => {
    const registry = createInMemoryRegistry();
    await registry.registerCandidate({ ...candidate('cand_web'), sourceType: 'web', origin: 'search' });
    const upgraded = await registry.upgradeCandidateSnapshot(SESSION_ID, 'cand_web', {
      snippet: '全文',
      sourceFacts: {},
    });
    expect(upgraded?.origin).toBeUndefined();
  });

  it('candidateByAlias / evidenceByCandidateRef 按会话过滤', async () => {
    const registry = createInMemoryRegistry();
    const registered = await registry.registerCandidate(candidate('cand_a'));
    expect(await registry.candidateByAlias('other-session', registered.aliasOrdinal)).toBeNull();

    await registry.insertEvidenceV2({
      id: 'ev2_a',
      researchSessionId: SESSION_ID,
      conversationId: 'conv',
      sourceType: 'book',
      candidateRef: 'cand_a',
      payload: { quote: '原文片段', sourceFacts: {}, aliasOrdinal: 1 },
    });
    expect(await registry.evidenceByCandidateRef(SESSION_ID, 'cand_a'))
      .toMatchObject({ id: 'ev2_a' });
    expect(await registry.evidenceByCandidateRef('other-session', 'cand_a')).toBeNull();
  });
});
