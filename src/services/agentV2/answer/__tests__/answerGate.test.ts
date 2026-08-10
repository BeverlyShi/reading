/**
 * answer/__tests__/answerGate.test.ts — Code Answer Gate（BEV-376；P0-1 裁剪：语义 Review
 * 一环与 Risk Gate 已删除，verdict 收敛为三分 pass/mechanical_fail/fallback，另有
 * no_evidence_blocked 短路）
 *
 * 纯代码单测：registry 依赖用内存 Map 桩替身（AnswerGateRegistryDeps 本身就是一份
 * 窄接口，不需要真实 SQLite 就能覆盖机械校验的全部分支）。
 */
import { describe, expect, it } from 'vitest';
import {
  runAnswerGate,
  type AnswerGateInput,
  type AnswerGateRegistryDeps,
} from '../answerGate';
import { normalizeCitationMarkers, parseCitationMarkers } from '../citations';
import {
  AGENT_V2_SCHEMA_VERSION,
  type CitationQuote,
  type EvidenceV2Record,
  type ResearchSessionV2,
  type SearchCandidateRecord,
  type SourceConstraint,
} from '../../protocol';

const SESSION_ID = 'research:task-1';

function makeSession(overrides: {
  status?: ResearchSessionV2['status'];
  sourceConstraint?: SourceConstraint;
} = {}): ResearchSessionV2 {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: SESSION_ID,
    taskId: 'task-1',
    conversationId: 'conv-1',
    status: overrides.status ?? 'answer_pending',
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: overrides.sourceConstraint ?? { mode: 'none' },
      answerRequirements: [],
    },
    budgetLimits: { searchCalls: 8, pageReads: 4 },
    elapsedMs: 0,
  };
}

function bookCandidate(ordinal: number, overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: `cand_book_${ordinal}`,
    actionId: 'action-1',
    researchSessionId: SESSION_ID,
    sourceType: 'book',
    citable: true,
    snippet: `snippet-${ordinal}·这是书内候选材料的正文片段，用于逐字引文验真`,
    sourceFacts: { bookRef: 'book:b1', bookTitle: '活着', cfiStart: 'epubcfi(/6/4)' },
    aliasOrdinal: ordinal,
    ...overrides,
  };
}

function webCandidate(ordinal: number, overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: `cand_web_${ordinal}`,
    actionId: 'action-2',
    researchSessionId: SESSION_ID,
    sourceType: 'web',
    citable: true,
    snippet: `web-snippet-${ordinal}·这是网页候选材料的正文片段，用于逐字引文验真`,
    sourceFacts: { url: 'https://example.com/a', title: 'Example' },
    aliasOrdinal: ordinal,
    ...overrides,
  };
}

function makeDeps(candidates: SearchCandidateRecord[]): AnswerGateRegistryDeps {
  const byAlias = new Map<string, SearchCandidateRecord>();
  candidates.forEach(c => byAlias.set(`${c.researchSessionId}:${c.aliasOrdinal}`, c));
  const evidenceByRef = new Map<string, EvidenceV2Record>();

  return {
    candidateByAlias: async (researchSessionId, aliasOrdinal) =>
      byAlias.get(`${researchSessionId}:${aliasOrdinal}`) ?? null,
    // 与生产 ON CONFLICT(id) DO UPDATE 同口径：重复晋升覆盖 payload、不新增行，无返回值
    insertEvidenceV2: async input => {
      evidenceByRef.set(input.candidateRef, {
        id: input.id,
        researchSessionId: input.researchSessionId,
        conversationId: input.conversationId,
        sourceType: input.sourceType,
        candidateRef: input.candidateRef,
        payload: input.payload,
      });
    },
    // B2-a：桩也按 research_session_id 过滤，与真实实现同口径
    evidenceByCandidateRef: async (researchSessionId, candidateRef) => {
      const record = evidenceByRef.get(candidateRef);
      return record && record.researchSessionId === researchSessionId ? record : null;
    },
    candidateByRef: async (researchSessionId, candidateRef) =>
      candidates.find(
        c => c.researchSessionId === researchSessionId && c.candidateRef === candidateRef,
      ) ?? null,
    evidenceForSession: async researchSessionId =>
      [...evidenceByRef.values()].filter(e => e.researchSessionId === researchSessionId),
    citableCandidatesForSession: async researchSessionId =>
      candidates.filter(c => c.researchSessionId === researchSessionId && c.citable)
        .sort((a, b) => a.aliasOrdinal - b.aliasOrdinal),
  };
}

/** 包一层 insertEvidenceV2 调用计数，用来断言"结构性校验失败时绝不写 Evidence" */
function makeDepsWithInsertSpy(candidates: SearchCandidateRecord[]): {
  deps: AnswerGateRegistryDeps;
  insertCallCount: () => number;
} {
  const inner = makeDeps(candidates);
  let calls = 0;
  return {
    deps: {
      ...inner,
      insertEvidenceV2: async input => {
        calls += 1;
        return inner.insertEvidenceV2(input);
      },
    },
    insertCallCount: () => calls,
  };
}

/**
 * 同时包 insertEvidenceV2 与 evidenceByCandidateRef 的调用计数——dryRun 下
 * validateAndPromoteCitations 应完全跳过这两步副作用（见 citationPromotion.ts
 * options.dryRun 分支），只监控 insertCallCount 不足以证明"查询也没跑"。
 */
function makeDepsWithEvidenceSpy(candidates: SearchCandidateRecord[]): {
  deps: AnswerGateRegistryDeps;
  insertCallCount: () => number;
  lookupCallCount: () => number;
} {
  const inner = makeDeps(candidates);
  let inserts = 0;
  let lookups = 0;
  return {
    deps: {
      ...inner,
      insertEvidenceV2: async input => {
        inserts += 1;
        return inner.insertEvidenceV2(input);
      },
      evidenceByCandidateRef: async (researchSessionId, candidateRef) => {
        lookups += 1;
        return inner.evidenceByCandidateRef(researchSessionId, candidateRef);
      },
    },
    insertCallCount: () => inserts,
    lookupCallCount: () => lookups,
  };
}

/**
 * BEV-378 P0：按正文里出现的别名，逐字取对应候选的 snippet 当引文依据——模拟模型「从材料里
 * 原样复制一段」的正常行为。别名在候选里找不到时给一段占位文本：那种用例本来就会先在别名
 * 校验阶段失败（unknown_alias），走不到验真。
 */
function quotesFromDraft(draft: string, candidates: SearchCandidateRecord[]): CitationQuote[] {
  const byAlias = new Map(candidates.map(c => [`src_${c.aliasOrdinal}`, c]));
  const aliases = [...new Set(parseCitationMarkers(draft).flatMap(m => m.aliases))];
  return aliases.map(alias => ({
    alias,
    quote: byAlias.get(alias)?.snippet ?? '未登记的引文，长度需过最小长度闸才能走到验真',
  }));
}

/**
 * candidates 只用于自动补 citationQuotes，应与同一用例传给 makeDeps 的候选保持一致；
 * submission.citationQuotes 显式给了就不覆盖（验真失败类用例据此构造）。
 */
function baseInput(
  overrides: Partial<AnswerGateInput> = {},
  candidates: SearchCandidateRecord[] = [bookCandidate(1)],
): AnswerGateInput {
  const merged: AnswerGateInput = {
    session: makeSession(),
    submission: { coverage: 'complete', answerDraft: '这是回答 [[cite:src_1]]。' },
    repairCount: 0,
    ...overrides,
  };
  if (merged.submission.citationQuotes !== undefined) return merged;
  return {
    ...merged,
    submission: {
      ...merged.submission,
      citationQuotes: quotesFromDraft(merged.submission.answerDraft, candidates),
    },
  };
}

describe('answerGate — 机械层', () => {
  it('零引用（complete）→ mechanical_fail: no_citations', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '这是回答，没有引用。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'no_citations')).toBe(true);
    }
  });

  it('零引用（partial，且带 limitations）→ mechanical_fail: no_citations', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '没有引用。', limitations: ['缺材料'] },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'no_citations')).toBe(true);
    }
  });

  it('P0-1：partial 无 limitations 不再机械否决，机械层全过 → pass', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);
    expect(outcome.verdict).toBe('pass');
  });

  it('P0-1：complete 带 limitations 不再机械否决，机械层全过 → pass', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。', limitations: ['不该有'] },
    }), deps);
    expect(outcome.verdict).toBe('pass');
  });

  it('证据边界收口修复：complete + submissionOrigin=system_fallback 场景（旧字段已随 Risk Gate 删除）+ 无 limitations → 机械校验通过', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);
    // 机械层不再因提交来源否决 complete；Gate 三分收敛后机械层全过统一判 pass。
    expect(outcome.verdict).toBe('pass');
  });

  it('session 非 answer_pending → mechanical_fail: invalid_session_state，且绝不写入 Evidence', async () => {
    const { deps, insertCallCount } = makeDepsWithInsertSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      session: makeSession({ status: 'blocked' }),
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'invalid_session_state')).toBe(true);
    }
    // 结构性校验失败必须先于 Evidence 晋升短路——即使引用本身合法，也不该真实写库
    expect(insertCallCount()).toBe(0);
  });

  it('P0-4：纯 unknown_alias（不在四类可修复码内）→ fallback，不进 LLM Repair', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_9]]。' },
    }), deps);
    // unknown_alias 不在 LLM_REPAIRABLE_ISSUE_CODES 里——repair 在 allowlist 约束下本就
    // 没有对应材料可换，即使 repairCount 尚未耗尽也直接判 fallback，不烧一次修复额度。
    expect(outcome.verdict).toBe('fallback');
    if (outcome.verdict === 'fallback') {
      expect(outcome.reason).toContain('repair_not_applicable');
    }
  });
});

describe('answerGate — 最少引用 + 机械层全过', () => {
  it('1 条合法引用、单一书籍来源、complete → pass', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput(), deps);
    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict === 'pass') {
      expect(outcome.promotion.citations).toHaveLength(1);
    }
  });

  it('BEV-380：1 条合法引用、单一网页来源、complete → pass（web 摘要逐字落库+机械校验兜底后不再一票否决）', async () => {
    const candidates = [webCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '这是回答 [[cite:src_1]]。' },
    }, candidates), deps);
    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict === 'pass') {
      expect(outcome.promotion.citations).toHaveLength(1);
    }
  });

  it('P0-1：混合来源（书+网）不再触发语义复核，机械层全过 → pass', async () => {
    const candidates = [bookCandidate(1), webCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1,src_2]]。' },
    }, candidates), deps);
    expect(outcome.verdict).toBe('pass');
  });

  it('P0-1：引用数超过 3 条不再触发语义复核，机械层全过 → pass', async () => {
    const candidates = [1, 2, 3, 4].map(n => bookCandidate(n));
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1,src_2,src_3,src_4]]。' },
    }, candidates), deps);
    expect(outcome.verdict).toBe('pass');
  });
});

describe('answerGate — web_required 约束', () => {
  it('P0-4：web_required 且无 web 引用（web_required_missing 不在四类可修复码内）→ fallback', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      session: makeSession({ sourceConstraint: { mode: 'web_required' } }),
    }), deps);
    // web_required_missing 不在 LLM_REPAIRABLE_ISSUE_CODES 里——研究没检索到网页来源，
    // repair 在 allowlist 约束下变不出网页引用，直接判 fallback。
    expect(outcome.verdict).toBe('fallback');
  });

  it('BEV-380：web_required 且有单一 web 引用、其余条件满足 → pass', async () => {
    const candidates = [webCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      session: makeSession({ sourceConstraint: { mode: 'web_required' } }),
    }, candidates), deps);
    expect(outcome.verdict).toBe('pass');
  });
});

describe('answerGate — forceDryRun', () => {
  it('forceDryRun 下 verdict 与非 dry 一致，但不写 Evidence、不查 Evidence', async () => {
    const candidates = [bookCandidate(1)];
    const dry = makeDepsWithEvidenceSpy(candidates);
    const wet = makeDepsWithEvidenceSpy(candidates);
    const input = baseInput({}, candidates);

    const dryOutcome = await runAnswerGate(input, dry.deps, { forceDryRun: true });
    const wetOutcome = await runAnswerGate(input, wet.deps);

    expect(dryOutcome.verdict).toBe(wetOutcome.verdict);
    expect(dryOutcome).toEqual(wetOutcome);
    expect(dry.insertCallCount()).toBe(0);
    expect(dry.lookupCallCount()).toBe(0);
    // 对照：不带 forceDryRun 的同一份输入照常真实晋升
    expect(wet.insertCallCount()).toBe(1);
  });

  it('forceDryRun 下 pass 判定不变，同样零写库', async () => {
    const candidates = [bookCandidate(1)];
    const { deps, insertCallCount } = makeDepsWithEvidenceSpy(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。', limitations: ['缺材料'] },
    }, candidates), deps, { forceDryRun: true });
    expect(outcome.verdict).toBe('pass');
    expect(insertCallCount()).toBe(0);
  });
});

// P0-4：repair 总额度 2→1（MAX_ANSWER_REPAIRS），特殊出口在 repairCount ≥ 1 时才触发
describe('answerGate — repairCount ≥ 1 的特殊出口', () => {
  it('修满一次仍机械失败，但会话已有可摘 Evidence → fallback', async () => {
    const deps = makeDeps([bookCandidate(1), bookCandidate(2)]);
    // 先用一次合法提交把 candidate 1 的 Evidence 晋升好（模拟"此前已有证据"）
    await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);

    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有引用了。' },
      repairCount: 1,
    }), deps);
    expect(outcome.verdict).toBe('fallback');
  });

  it('修满一次仍机械失败，且完全没有 Evidence、也没有 citable 候选 → no_evidence_blocked', async () => {
    const deps = makeDeps([]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有引用。' },
      repairCount: 1,
    }), deps);
    expect(outcome.verdict).toBe('no_evidence_blocked');
  });

  it('BEV-368 E3：Evidence 表空，但会话里有 citable 候选（如零合法引用从未晋升）→ fallback，不误报 no_evidence_blocked', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有合法引用。' },
      repairCount: 1,
    }), deps);
    expect(outcome.verdict).toBe('fallback');
  });

  it('未知别名叠加 repairCount=1 → fallback（citable 候选仍在），且不写 Evidence', async () => {
    const { deps, insertCallCount, lookupCallCount } = makeDepsWithEvidenceSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_9]]。' },
      repairCount: 1,
    }), deps);
    expect(outcome.verdict).toBe('fallback');
    expect(insertCallCount()).toBe(0);
    expect(lookupCallCount()).toBe(0);
  });
});

describe('answerGate — P0-4 四类码准入（LLM_REPAIRABLE_ISSUE_CODES）', () => {
  it('含 quote_unverified 的混合形状（四类码 + 其他码并存）→ 仍 mechanical_fail，issues 携带全部', async () => {
    const candidates = [bookCandidate(1), bookCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        // 正文引用 src_1（引文太短，quote_too_short，不在四类码内）与 src_2（引文验真失败，
        // quote_unverified，在四类码内）——unknown_alias 等别名类问题码会在校验更早的阶段
        // 短路，无法与逐字验真类问题码同框，故用「同为验真阶段产出」的两个码构造混合形状。
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        citationQuotes: [
          { alias: 'src_1', quote: '太短' },
          { alias: 'src_2', quote: '这段引文与候选原文完全不匹配，纯属编造用于验真失败测试' },
        ],
      },
      repairCount: 0,
    }, deps);

    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict !== 'mechanical_fail') return;
    expect(outcome.issues.some(i => i.code === 'quote_too_short')).toBe(true);
    expect(outcome.issues.some(i => i.code === 'quote_unverified')).toBe(true);
  });

  it('repairCount 已达额度上限时，即使 issues 含可修复码也不再 mechanical_fail', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有引用。' },
      repairCount: 1,
    }), deps);
    // no_citations 在四类可修复码内，但额度（MAX_ANSWER_REPAIRS=1）已耗尽，仍判 fallback。
    expect(outcome.verdict).toBe('fallback');
    if (outcome.verdict === 'fallback') {
      expect(outcome.reason).not.toContain('repair_not_applicable');
    }
  });
});

describe('answerGate — P0-3 Gate 内代码自动修正（零 LLM）', () => {
  it('正文只引用 src_1，citationQuotes 多给了 src_2 → 过滤后 pass，晋升只剩 src_1', async () => {
    const candidates = [bookCandidate(1), bookCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: [
          { alias: 'src_1', quote: candidates[0].snippet },
          { alias: 'src_2', quote: candidates[1].snippet },
        ],
      },
      repairCount: 0,
    }, deps);

    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict !== 'pass') return;
    expect(outcome.promotion.citations).toHaveLength(1);
    expect(outcome.promotion.citations[0].alias).toBe('src_1');
    expect(outcome.autoFixes).toEqual(['quote_orphan_filtered']);
    expect(outcome.fixedSubmission?.citationQuotes).toEqual([
      { alias: 'src_1', quote: candidates[0].snippet },
    ]);
  });

  it('正文零引用但 citationQuotes 非空 → 过滤后仍是 no_citations，不被本层吞掉', async () => {
    const candidates = [bookCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '这是回答，没有引用。',
        citationQuotes: [{ alias: 'src_1', quote: candidates[0].snippet }],
      },
      repairCount: 0,
    }, deps);

    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict !== 'mechanical_fail') return;
    expect(outcome.issues.some(i => i.code === 'no_citations')).toBe(true);
    expect(outcome.issues.some(i => i.code === 'quote_orphan')).toBe(false);
  });

  it('quote_orphan 与其他 quote 问题码混在一起 → 不自动修正，仍整体 mechanical_fail（P0-4：另一码须在四类可修复码内才落 mechanical_fail，否则会被准入门槛转 fallback）', async () => {
    const candidates = [bookCandidate(1), bookCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        // 正文只引用 src_1，但没给它的引文依据（quote_missing），src_2 的引文是多余的（quote_orphan）
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: [
          { alias: 'src_2', quote: candidates[1].snippet },
        ],
      },
      repairCount: 0,
    }, deps);

    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict !== 'mechanical_fail') return;
    expect(outcome.issues.some(i => i.code === 'quote_missing')).toBe(true);
  });

  it('complete 且 limitations 非空 → 归一化为 partial，Gate 通过，不触发修复', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。', limitations: ['不该有'] },
    }), deps);

    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict !== 'pass') return;
    expect(outcome.fixedSubmission?.coverage).toBe('partial');
    expect(outcome.fixedSubmission?.limitations).toEqual(['不该有']);
    expect(outcome.autoFixes).toEqual(['coverage_downgraded_to_partial']);
  });

  it('过滤/归一化叠加发生时仍能正确通过：complete+limitations 且 citationQuotes 带多余条目', async () => {
    const candidates = [bookCandidate(1), bookCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        limitations: ['有个缺口'],
        citationQuotes: [
          { alias: 'src_1', quote: candidates[0].snippet },
          { alias: 'src_2', quote: candidates[1].snippet },
        ],
      },
      repairCount: 0,
    }, deps);

    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict !== 'pass') return;
    expect(outcome.autoFixes).toEqual(
      expect.arrayContaining(['coverage_downgraded_to_partial', 'quote_orphan_filtered']),
    );
    expect(outcome.fixedSubmission?.coverage).toBe('partial');
    expect(outcome.fixedSubmission?.citationQuotes).toEqual([
      { alias: 'src_1', quote: candidates[0].snippet },
    ]);
  });

  it('未发生任何自动修正时不带 fixedSubmission/autoFixes', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput(), deps);
    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict !== 'pass') return;
    expect(outcome.fixedSubmission).toBeUndefined();
    expect(outcome.autoFixes).toBeUndefined();
  });

  it('过滤/归一化后其余机械校验（逐字验真、web_required）仍正常执行', async () => {
    const candidates = [webCandidate(1), bookCandidate(2)];
    const deps = makeDeps(candidates);
    // 正文只引用网页别名 src_1，citationQuotes 多给了未被引用的 src_2（orphan）；
    // web_required 约束仍需靠过滤后真实晋升出的 citations 判断，不能被短路掉。
    const outcome = await runAnswerGate({
      session: makeSession({ sourceConstraint: { mode: 'web_required' } }),
      submission: {
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: [
          { alias: 'src_1', quote: candidates[0].snippet },
          { alias: 'src_2', quote: candidates[1].snippet },
        ],
      },
      repairCount: 0,
    }, deps);
    expect(outcome.verdict).toBe('pass');
  });
});

describe('answerGate — P0-5 代码级降级发布（第三层，先于证据罗列 fallback）', () => {
  it('两条引用，一条验真失败（额度耗尽）→ 删句降级 + partial + limitation，其余引用照常 pass', async () => {
    const candidates = [bookCandidate(1), bookCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '第一句可信 [[cite:src_1]]。第二句引文核对不了 [[cite:src_2]]。',
        citationQuotes: [
          { alias: 'src_1', quote: candidates[0].snippet },
          { alias: 'src_2', quote: '这段引文与候选原文完全不匹配，纯属编造用于验真失败测试' },
        ],
      },
      repairCount: 1, // 额度（MAX_ANSWER_REPAIRS=1）已耗尽，再次机械失败直接走第三层
    }, deps);

    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict !== 'pass') return;
    expect(outcome.autoFixes).toContain('degraded_publish');
    expect(outcome.fixedSubmission?.coverage).toBe('partial');
    expect(outcome.fixedSubmission?.answerDraft).toContain('第一句可信');
    expect(outcome.fixedSubmission?.answerDraft).not.toContain('第二句引文核对不了');
    expect(outcome.fixedSubmission?.limitations).toEqual(
      expect.arrayContaining(['部分论断因引文无法逐字核对已被移除']),
    );
    expect(outcome.promotion.citations).toHaveLength(1);
    expect(outcome.promotion.citations[0].alias).toBe('src_1');
  });

  it('唯一一条引用验真失败（额度耗尽）→ 删句后一条引用都不剩，回落证据罗列 fallback', async () => {
    const candidates = [bookCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '唯一一句结论 [[cite:src_1]]。',
        citationQuotes: [{ alias: 'src_1', quote: '这段引文与候选原文完全不匹配，纯属编造用于验真失败测试' }],
      },
      repairCount: 1,
    }, deps);

    expect(outcome.verdict).toBe('fallback');
    if (outcome.verdict !== 'fallback') return;
    expect(outcome.reason).toContain('degrade_no_citation_left');
  });

  it('repair_not_applicable 入口（unknown_alias）也能删句降级发布，而不是直接证据罗列', async () => {
    const candidates = [bookCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '这句引用了不存在的别名 [[cite:src_9]]。这句引用真实存在的材料 [[cite:src_1]]。',
        citationQuotes: [
          { alias: 'src_9', quote: '编造的引文，指向不存在的别名，且需要足够长度以越过最小长度闸' },
          { alias: 'src_1', quote: candidates[0].snippet },
        ],
      },
      repairCount: 0, // 额度未耗尽，但 unknown_alias 不在四类可修复码内，走 repair_not_applicable
    }, deps);

    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict !== 'pass') return;
    expect(outcome.autoFixes).toContain('degraded_publish');
    expect(outcome.promotion.citations.map(c => c.alias)).toEqual(['src_1']);
  });

  it('no_citations（正文零引用）没有可删的句子 → 直接 fallback，不进入降级层', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '这是回答，没有引用。' },
      repairCount: 1,
    }), deps);
    expect(outcome.verdict).toBe('fallback');
    if (outcome.verdict !== 'fallback') return;
    expect(outcome.reason).not.toContain('degrade_');
  });

  it('降级稿重新晋升真实写库（非 dryRun），保证 pass 判定与落库结果一致', async () => {
    const candidates = [bookCandidate(1), bookCandidate(2)];
    const { deps, insertCallCount } = makeDepsWithInsertSpy(candidates);
    const outcome = await runAnswerGate({
      session: makeSession(),
      submission: {
        coverage: 'complete',
        answerDraft: '可信的一句 [[cite:src_1]]。验真失败的一句 [[cite:src_2]]。',
        citationQuotes: [
          { alias: 'src_1', quote: candidates[0].snippet },
          { alias: 'src_2', quote: '这段引文与候选原文完全不匹配，纯属编造用于验真失败测试' },
        ],
      },
      repairCount: 1,
    }, deps);
    expect(outcome.verdict).toBe('pass');
    expect(insertCallCount()).toBe(1);
  });
});

describe('BEV-368 端到端事故 fixture：单括号 [cite:src_1] 两处，归一化后一轮过闸', () => {
  it('normalizeCitationMarkers（submissionFrom 的实际归一步骤）处理后，runAnswerGate 一轮通过，不再判 mechanical_fail', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    // 事故现场原文：模型两处都写成单方括号，闸门此前只认 [[cite:src_N]]，判 no_citations
    const incidentDraft = '第一个结论。[cite:src_1] 第二个结论，引用同一处材料。[cite:src_1]';
    const normalizedDraft = normalizeCitationMarkers(incidentDraft);
    expect(normalizedDraft).toBe(
      '第一个结论。[[cite:src_1]] 第二个结论，引用同一处材料。[[cite:src_1]]',
    );

    const outcome = await runAnswerGate(baseInput({ submission: { coverage: 'complete', answerDraft: normalizedDraft } }), deps);
    expect(outcome.verdict).toBe('pass');
    if (outcome.verdict === 'pass') {
      expect(outcome.promotion.citations).toHaveLength(1);
      expect(outcome.promotion.citations[0].alias).toBe('src_1');
    }
  });
});
