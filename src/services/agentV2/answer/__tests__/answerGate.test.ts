/**
 * answer/__tests__/answerGate.test.ts — Code Answer Gate + Risk Gate（BEV-376）
 *
 * 纯代码单测：registry 依赖用内存 Map 桩替身（AnswerGateRegistryDeps 本身就是一份
 * 窄接口，不需要真实 SQLite 就能覆盖机械校验 + Risk Gate 的全部分支）。
 */
import { describe, expect, it } from 'vitest';
import {
  runAnswerGate,
  type AnswerGateInput,
  type AnswerGateRegistryDeps,
} from '../answerGate';
import { normalizeCitationMarkers, parseCitationMarkers } from '../citations';
import { ANSWER_GATE_LOW_RISK_MAX_ANSWER_LENGTH } from '../limits';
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
    stats: {
      turnCount: 1, rejectedCallCount: 0, submissionOrigin: 'legacy_researcher', packageTrigger: 'gate_sufficient',
    },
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

  it('partial 无 limitations → mechanical_fail: missing_limitations', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'missing_limitations')).toBe(true);
    }
  });

  it('complete 带 limitations → mechanical_fail: unexpected_limitations', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。', limitations: ['不该有'] },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'unexpected_limitations')).toBe(true);
    }
  });

  it('证据边界收口修复：complete + submissionOrigin=system_fallback + 无 limitations → 机械校验通过（不再机械否决）', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。' },
      stats: {
        turnCount: 1, rejectedCallCount: 0, submissionOrigin: 'system_fallback', packageTrigger: 'guard_limit',
      },
    }), deps);
    // 机械层不再因 submissionOrigin=system_fallback 否决 complete；Risk Gate 的
    // noRejectedNoForced 仍会因 system_fallback 判假，故落 needs_review 而非 low_risk，
    // 但两者都不是 mechanical_fail。
    expect(outcome.verdict).not.toBe('mechanical_fail');
    expect(['low_risk', 'needs_review']).toContain(outcome.verdict);
  });

  it('P0-4b：complete + submissionOrigin=legacy_researcher（预算耗尽收口但由模型正常提交）→ 不机械否决', async () => {
    // budget_closure（Guard 已判定预算耗尽）不等于必须 partial——只要最后是模型
    // 正常提交，complete 走既有证据校验（本用例证据齐全），不再一律否决。
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。' },
      stats: {
        turnCount: 5, rejectedCallCount: 0, submissionOrigin: 'legacy_researcher', packageTrigger: 'guard_limit',
      },
    }), deps);
    expect(outcome.verdict).not.toBe('mechanical_fail');
    expect(['low_risk', 'needs_review']).toContain(outcome.verdict);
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

  it('其他结构性失败（partial 无 limitations）同样短路，不触发 Evidence 晋升', async () => {
    const { deps, insertCallCount } = makeDepsWithInsertSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'missing_limitations')).toBe(true);
    }
    expect(insertCallCount()).toBe(0);
  });

  it('未知别名 → mechanical_fail: unknown_alias（引用合法性校验，不晋升证据）', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_9]]。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'unknown_alias')).toBe(true);
    }
  });

  it('BEV-377 P1-3：missing_limitations + 未知别名同时存在 → 一次 mechanical_fail 合并两类 code，且不写 Evidence（dryRun）', async () => {
    const { deps, insertCallCount } = makeDepsWithInsertSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_9]]。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'missing_limitations')).toBe(true);
      expect(outcome.issues.some(i => i.code === 'unknown_alias')).toBe(true);
    }
    // dryRun：引用校验跑了但没有真实写库
    expect(insertCallCount()).toBe(0);
  });

  it('BEV-377 P1-3：missing_limitations + 合法引用零条 → 合并出 no_citations，且不写 Evidence（dryRun）', async () => {
    const { deps, insertCallCount } = makeDepsWithInsertSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答，没有引用。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'missing_limitations')).toBe(true);
      expect(outcome.issues.some(i => i.code === 'no_citations')).toBe(true);
    }
    expect(insertCallCount()).toBe(0);
  });
});

describe('answerGate — 最少引用 + low_risk 快速通道', () => {
  it('1 条合法引用、单一书籍来源、complete、≤2 轮 → low_risk', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput(), deps);
    expect(outcome.verdict).toBe('low_risk');
    if (outcome.verdict === 'low_risk') {
      expect(outcome.promotion.citations).toHaveLength(1);
    }
  });

  it('BEV-380：1 条合法引用、单一网页来源、complete、≤2 轮 → low_risk（web 摘要逐字落库+机械校验兜底后不再一票否决）', async () => {
    const candidates = [webCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '这是回答 [[cite:src_1]]。' },
    }, candidates), deps);
    expect(outcome.verdict).toBe('low_risk');
    if (outcome.verdict === 'low_risk') {
      expect(outcome.promotion.citations).toHaveLength(1);
    }
  });
});

describe('answerGate — web_required 约束', () => {
  it('web_required 且无 web 引用 → mechanical_fail: web_required_missing', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      session: makeSession({ sourceConstraint: { mode: 'web_required' } }),
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'web_required_missing')).toBe(true);
    }
  });

  it('BEV-380：web_required 且有单一 web 引用、其余条件满足 → low_risk（单一来源类型即可，不再要求必须是 book）', async () => {
    const candidates = [webCandidate(1)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      session: makeSession({ sourceConstraint: { mode: 'web_required' } }),
    }, candidates), deps);
    expect(outcome.verdict).toBe('low_risk');
  });

  it('BEV-377 P1-3 残留：结构性 issue + 缺网页引用 → 同一次 mechanical_fail 同时含两类 code', async () => {
    // sourceTypesOf 改读候选真值后，web_required 检查不再依赖"本轮真实晋升过 Evidence"，
    // dryRun 下同样成立——repair 一次就能看到「limitations 缺失」和「缺网页引用」两个问题，
    // 不必先修完一个、下一轮才暴露另一个（那时 repairCount 往往已耗尽）。
    const { deps, insertCallCount } = makeDepsWithInsertSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      session: makeSession({ sourceConstraint: { mode: 'web_required' } }),
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);
    expect(outcome.verdict).toBe('mechanical_fail');
    if (outcome.verdict === 'mechanical_fail') {
      expect(outcome.issues.some(i => i.code === 'missing_limitations')).toBe(true);
      expect(outcome.issues.some(i => i.code === 'web_required_missing')).toBe(true);
    }
    expect(insertCallCount()).toBe(0);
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

  it('forceDryRun 下 needs_review 判定不变，同样零写库', async () => {
    const candidates = [bookCandidate(1)];
    const { deps, insertCallCount } = makeDepsWithEvidenceSpy(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。', limitations: ['缺材料'] },
    }, candidates), deps, { forceDryRun: true });
    expect(outcome.verdict).toBe('needs_review');
    expect(insertCallCount()).toBe(0);
  });
});

describe('answerGate — Risk Gate 触发条件', () => {
  it('BEV-380：混合来源（书+网）→ needs_review（来源类型不单一，仍走复核）', async () => {
    const candidates = [bookCandidate(1), webCandidate(2)];
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1,src_2]]。' },
    }, candidates), deps);
    expect(outcome.verdict).toBe('needs_review');
  });

  it('partial coverage → needs_review', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。', limitations: ['缺材料'] },
    }), deps);
    expect(outcome.verdict).toBe('needs_review');
  });

  it('引用数超过 3 → needs_review', async () => {
    const candidates = [1, 2, 3, 4].map(n => bookCandidate(n));
    const deps = makeDeps(candidates);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1,src_2,src_3,src_4]]。' },
    }, candidates), deps);
    expect(outcome.verdict).toBe('needs_review');
  });

  it('正文过长 → needs_review', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const longDraft = `${'长'.repeat(ANSWER_GATE_LOW_RISK_MAX_ANSWER_LENGTH + 1)} [[cite:src_1]]`;
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: longDraft },
    }), deps);
    expect(outcome.verdict).toBe('needs_review');
  });

  it('rejectedCallCount > 0 → needs_review', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      stats: {
        turnCount: 1, rejectedCallCount: 1, submissionOrigin: 'legacy_researcher', packageTrigger: 'gate_sufficient',
      },
    }), deps);
    expect(outcome.verdict).toBe('needs_review');
  });

  it('turnCount > 2 → needs_review', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      stats: {
        turnCount: 3, rejectedCallCount: 0, submissionOrigin: 'legacy_researcher', packageTrigger: 'gate_sufficient',
      },
    }), deps);
    expect(outcome.verdict).toBe('needs_review');
  });
});

/**
 * WP-12（§3.8）：submissionOrigin × packageTrigger 的正交路由——两者不能混成一个风险信号。
 * 规则表见 answer/answerGate.ts noRejectedNoForcedOf 的头注释。
 */
describe('answerGate — Risk Gate：submissionOrigin × packageTrigger 组合', () => {
  async function verdictOf(
    submissionOrigin: AnswerGateInput['stats']['submissionOrigin'],
    packageTrigger: AnswerGateInput['stats']['packageTrigger'],
  ) {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。' },
      stats: { turnCount: 1, rejectedCallCount: 0, submissionOrigin, packageTrigger },
    }), deps);
    return outcome.verdict;
  }

  it('evidence_agent + gate_sufficient 是常规路径 → low_risk（不因新出口加码复核）', async () => {
    expect(await verdictOf('evidence_agent', 'gate_sufficient')).toBe('low_risk');
  });

  it('evidence_agent + guard_limit → low_risk（guard 收口本身不是产物风险，partial 会另行被 coverage 信号拦下）', async () => {
    expect(await verdictOf('evidence_agent', 'guard_limit')).toBe('low_risk');
  });

  it('evidence_agent + protocol_fallback → needs_review（协议失败兜底是风险信号）', async () => {
    expect(await verdictOf('evidence_agent', 'protocol_fallback')).toBe('needs_review');
  });

  it('legacy_researcher 维持现状待遇：gate_sufficient / guard_limit 均 low_risk', async () => {
    expect(await verdictOf('legacy_researcher', 'gate_sufficient')).toBe('low_risk');
    expect(await verdictOf('legacy_researcher', 'guard_limit')).toBe('low_risk');
  });

  it('system_fallback 维持现状风险处理：无论 trigger 一律 needs_review', async () => {
    expect(await verdictOf('system_fallback', 'guard_limit')).toBe('needs_review');
    expect(await verdictOf('system_fallback', 'protocol_fallback')).toBe('needs_review');
  });
});

// BEV-360：repair 总额度 1→2，特殊出口在 repairCount ≥ 2 时才触发
describe('answerGate — repairCount ≥ 2 的特殊出口', () => {
  it('修满两次仍机械失败，但会话已有可摘 Evidence → fallback', async () => {
    const deps = makeDeps([bookCandidate(1), bookCandidate(2)]);
    // 先用一次合法提交把 candidate 1 的 Evidence 晋升好（模拟"此前已有证据"）
    await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '回答 [[cite:src_1]]。' },
    }), deps);

    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有引用了。' },
      repairCount: 2,
    }), deps);
    expect(outcome.verdict).toBe('fallback');
  });

  it('修满两次仍机械失败，且完全没有 Evidence、也没有 citable 候选 → no_evidence_blocked', async () => {
    const deps = makeDeps([]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有引用。' },
      repairCount: 2,
    }), deps);
    expect(outcome.verdict).toBe('no_evidence_blocked');
  });

  it('BEV-368 E3：Evidence 表空，但会话里有 citable 候选（如零合法引用从未晋升）→ fallback，不误报 no_evidence_blocked', async () => {
    const deps = makeDeps([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'complete', answerDraft: '没有合法引用。' },
      repairCount: 2,
    }), deps);
    expect(outcome.verdict).toBe('fallback');
  });

  it('code review 修复 3：partial 缺 limitations（structuralIssues 非空）叠加 repairCount=2 → dryRun 路径不写 Evidence', async () => {
    const { deps, insertCallCount, lookupCallCount } = makeDepsWithEvidenceSpy([bookCandidate(1)]);
    const outcome = await runAnswerGate(baseInput({
      submission: { coverage: 'partial', answerDraft: '回答 [[cite:src_1]]。' },
      repairCount: 2,
    }), deps);
    // 会话里已有 citable 候选（bookCandidate(1)），故走 fallback 而非 no_evidence_blocked
    expect(['fallback', 'no_evidence_blocked']).toContain(outcome.verdict);
    expect(insertCallCount()).toBe(0);
    expect(lookupCallCount()).toBe(0);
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
    expect(outcome.verdict).not.toBe('mechanical_fail');
    expect(['low_risk', 'needs_review']).toContain(outcome.verdict);
    if (outcome.verdict === 'low_risk' || outcome.verdict === 'needs_review') {
      expect(outcome.promotion.citations).toHaveLength(1);
      expect(outcome.promotion.citations[0].alias).toBe('src_1');
    }
  });
});
