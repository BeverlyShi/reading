import { describe, expect, it, vi } from 'vitest';
import {
  EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT,
  createSufficiencyGateService,
  parseSufficiencyGateResult,
  renderCandidates,
  type SufficiencyGateCompletion,
  type SufficiencyGateInput,
  type SufficiencyGateResult,
} from '../research/sufficiencyGate';
import {
  acquisitionCallsFromGate,
  buildSufficientAssessment,
  buildSufficientGateMessage,
  type SufficiencyCheckpoint,
} from '../research/sufficiencyCheckpoint';
import type { EvidenceCandidate } from '../research/evidenceRevision';
import { acquisitionActionKey } from '../research/actionId';

/** 阶段 2：Gate 输入的候选是结构化记录，展示文本由 renderCandidates 单向渲染 */
function candidate(alias: string, excerpt: string): EvidenceCandidate {
  return {
    alias, sourceType: 'book', excerpt, sourceRef: 'book:b1', producer: 'search_books', contentKind: 'body',
  };
}

/** WP-9：expand_page 的合法目标——web 检索摘要（producer='search_web'），页面尚未读过 */
function webCandidate(alias: string, url: string, excerpt = 'web snippet'): EvidenceCandidate {
  return { alias, sourceType: 'web', excerpt, sourceRef: url, producer: 'search_web', contentKind: 'body' };
}

/** WP-9：已经是读页产物的候选——不可再精读 */
function pageCandidate(alias: string, url: string): EvidenceCandidate {
  return { alias, sourceType: 'web', excerpt: 'page passage', sourceRef: url, producer: 'read_page', contentKind: 'body' };
}

const NO_PAGE_BUDGET = { pageReadsRemaining: 0 };
const PAGE_BUDGET = { pageReadsRemaining: 2 };

const REVISION_ID = 'rev_test1';
const CONTRACT_HASH = 'hash_test1';

const s03: SufficiencyGateInput = {
  question: '皮质醇如何影响体重？',
  currentQuery: 'cortisol mechanism weight gain',
  resourceLanguage: 'en',
  checklist: [{ id: 'mechanism', label: '皮质醇影响体重的因果链', necessity: 'required' }],
  candidates: [candidate('src_1', 'Cortisol may make your brain less receptive to leptin and cause you to overeat, blunting your ability to lose weight.')],
  evidenceRevisionId: REVISION_ID,
  taskContractHash: CONTRACT_HASH,
};

const sufficient = {
  verdict: 'sufficient',
  decisionReason: '因果链完整。',
  dimensions: [{
    id: 'mechanism', status: 'supported', supportingAliases: ['src_1'], analysis: '覆盖瘦素、进食与减重。',
  }],
  nextAcquisitions: [],
};

describe('Evidence Sufficiency Gate', () => {
  it('接受 S03/S09 这类已有完整证据的 sufficient 判定', () => {
    expect(parseSufficiencyGateResult(sufficient, s03)).toEqual(sufficient);
    const s09 = {
      ...s03,
      question: 'SHIFT 是哪些词？',
      checklist: [{ id: 'shift', label: '五个单词', necessity: 'required' as const }],
      candidates: [candidate('src_2', 'sleep, hormones, inflammation, food, and technology')],
    };
    expect(parseSufficiencyGateResult({
      ...sufficient,
      dimensions: [{ id: 'shift', status: 'supported', supportingAliases: ['src_2'], analysis: '五项齐全。' }],
    }, s09).verdict).toBe('sufficient');
  });

  it('接受 S05 精确缺口及不同的新英文 query', () => {
    const input: SufficiencyGateInput = {
      ...s03,
      currentQuery: 'coffee alcohol pattern name',
      checklist: [
        { id: 'pattern', label: '模式名称', necessity: 'required' },
        { id: 'problem', label: '问题根源', necessity: 'required' },
      ],
      candidates: [candidate('src_3', 'We end up on a stimulant-sedative cycle.')],
    };
    const result = parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '只有名称。',
      dimensions: [
        { id: 'pattern', status: 'supported', supportingAliases: ['src_3'], analysis: '给出名称。' },
        { id: 'problem', status: 'missing', supportingAliases: [], analysis: '缺少生理根源。' },
      ],
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'problem',
        query: 'stimulant-sedative cycle physiological root cause caffeine alcohol',
        queryLanguage: 'en',
        rationale: '补查根源。',
      }],
    }, input, { problem: 'coffee alcohol pattern name' });
    expect(result.nextAcquisitions[0]).toMatchObject({ kind: 'search', gapId: 'problem' });
  });

  it.each([
    ['未知 alias', { ...sufficient, dimensions: [{ ...sufficient.dimensions[0], supportingAliases: ['src_9'] }] }],
    ['遗漏 checklist id', { ...sufficient, dimensions: [] }],
    ['sufficient 却给取证意图', { ...sufficient, nextAcquisitions: [{ kind: 'search', gapId: 'mechanism', query: 'other', queryLanguage: 'en', rationale: 'x' }] }],
  ])('拒绝%s', (_label, output) => {
    expect(() => parseSufficiencyGateResult(output, s03)).toThrow();
  });

  it('拒绝与该 gap 旧 query 相同或语言错误的 next query', () => {
    const missing = {
      verdict: 'insufficient',
      decisionReason: '缺失。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
      nextAcquisitions: [{
        kind: 'search', gapId: 'mechanism', query: s03.currentQuery, queryLanguage: 'en', rationale: '重试。',
      }],
    };
    expect(() => parseSufficiencyGateResult(missing, s03)).toThrow(/新 query 与旧 query 相同/);
    expect(() => parseSufficiencyGateResult({
      ...missing,
      nextAcquisitions: [{ kind: 'search', gapId: 'mechanism', query: '皮质醇如何影响体重', queryLanguage: 'en', rationale: '重试。' }],
    }, s03)).toThrow(/query 文本语言不符/);
  });

  // ── WP-9：expand_page 意图的契约校验（方案 §3.4）────────────────────────
  describe('expand_page 取证意图', () => {
    /** 一条书内候选（不可精读）+ 两条 web 候选：src_2 未读、src_3 是 src_2 同页的读页产物 */
    const withWeb: SufficiencyGateInput = {
      ...s03,
      candidates: [
        candidate('src_1', 'book excerpt'),
        webCandidate('src_2', 'https://example.com/a'),
        webCandidate('src_4', 'https://example.com/b'),
        pageCandidate('src_3', 'https://example.com/b'),
      ],
      expandablePageAliases: ['src_2'],
    };
    const insufficientExpand = (targetAlias: string) => ({
      verdict: 'insufficient',
      decisionReason: '摘要不足，需读正文。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺机制。' }],
      nextAcquisitions: [{ kind: 'expand_page', gapId: 'mechanism', targetAlias, rationale: '正文可能给出机制。' }],
    });

    it('接受指向可精读 web 摘要的 expand_page', () => {
      const result = parseSufficiencyGateResult(insufficientExpand('src_2'), withWeb);
      expect(result.nextAcquisitions).toEqual([{
        kind: 'expand_page', gapId: 'mechanism', targetAlias: 'src_2', rationale: '正文可能给出机制。',
      }]);
    });

    it.each([
      ['伪造 alias', 'src_99', /expand_page 指向未知 alias/],
      ['非 web 来源', 'src_1', /expand_page 只能指向 web 来源/],
      ['已是读页产物', 'src_3', /已是读页产物/],
      ['同页已成功读取', 'src_4', /不可精读/],
    ])('拒绝%s的 expand_page', (_label, alias, pattern) => {
      expect(() => parseSufficiencyGateResult(insufficientExpand(alias), withWeb)).toThrow(pattern);
    });

    it('拒绝指向已 supported 项的 expand_page，以及 sufficient 时的非空 nextAcquisitions', () => {
      expect(() => parseSufficiencyGateResult({
        ...insufficientExpand('src_2'),
        dimensions: [{ id: 'mechanism', status: 'supported', supportingAliases: ['src_1'], analysis: '已覆盖。' }],
      }, withWeb)).toThrow(/next acquisition 指向的不是 missing required/);
      // sufficient 时任何取证意图都被拒：判足意味着没有开放 required gap，意图先撞上更早的
      // 「必须指向 missing required」那道闸（与 §3.4「sufficient 时必须为空」同向）。
      expect(() => parseSufficiencyGateResult({
        ...sufficient,
        nextAcquisitions: [{ kind: 'expand_page', gapId: 'mechanism', targetAlias: 'src_2', rationale: 'x' }],
      }, withWeb)).toThrow(/next acquisition 指向的不是 missing required/);
    });

    it('拒绝未收录的 kind，以及 insufficient 却不给取证意图', () => {
      expect(() => parseSufficiencyGateResult({
        ...insufficientExpand('src_2'),
        nextAcquisitions: [{ kind: 'crawl_site', gapId: 'mechanism', rationale: 'x' }],
      }, withWeb)).toThrow(/kind 不合法/);
      expect(() => parseSufficiencyGateResult({
        ...insufficientExpand('src_2'),
        nextAcquisitions: [],
      }, withWeb)).toThrow(/insufficient 时必须提供下一步取证动作/);
    });

    it('候选没有可精读别名时（未声明 expandablePageAliases）一律拒绝', () => {
      expect(() => parseSufficiencyGateResult(
        insufficientExpand('src_2'),
        { ...withWeb, expandablePageAliases: undefined },
      )).toThrow(/不可精读/);
    });
  });

  it('模型服务使用用户确认的 system prompt 与 JSON 输入', async () => {
    const complete = vi.fn<SufficiencyGateCompletion>(async () => ({
      content: JSON.stringify(sufficient), finishReason: 'stop',
    }));
    const service = createSufficiencyGateService(complete);
    await expect(service.judge(s03, new AbortController().signal)).resolves.toEqual(sufficient);
    const messages = complete.mock.calls[0][0];
    expect(messages[0].content).toBe(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT);
    // 单向渲染：模型只看到候选文本，不看到 Runtime 的幂等记账字段
    expect(JSON.parse(messages[1].content ?? '{}')).toEqual({
      question: s03.question,
      currentQuery: s03.currentQuery,
      resourceLanguage: s03.resourceLanguage,
      checklist: s03.checklist,
      candidates: renderCandidates(s03.candidates),
    });
    // WP-9：可精读别名是判官的输入之一（它只能在这个集合里挑 expand_page 目标）
    const withExpandable = { ...s03, expandablePageAliases: ['src_2'] };
    await service.judge(withExpandable, new AbortController().signal);
    expect(JSON.parse(complete.mock.calls[1][0][1].content ?? '{}'))
      .toMatchObject({ expandablePageAliases: ['src_2'] });
    expect(renderCandidates(s03.candidates)).toBe(
      '- src_1 [book] Cortisol may make your brain less receptive to leptin and cause you to overeat,'
      + ' blunting your ability to lose weight.',
    );
  });

  it('insufficient 的取证意图指向 canonical 已 supported gap 时不生成自动动作', () => {
    const checkpoint: SufficiencyCheckpoint = {
      evidenceRevisionId: REVISION_ID,
      input: {
        ...s03,
        checklist: [
          { id: 'done', label: '已支持', necessity: 'required' },
          { id: 'open', label: '仍开放', necessity: 'required' },
        ],
      },
      openRequiredGapIds: ['open'],
      canonicalProgress: {
        answerDimensions: [
          { id: 'done', label: '已支持', necessity: 'required', status: 'supported', supportingAliases: ['src_1'], attempts: 1, lastUpdatedTurn: 1 },
          { id: 'open', label: '仍开放', necessity: 'required', status: 'missing', supportingAliases: [], attempts: 1, lastUpdatedTurn: 1 },
        ],
      },
      currentQueriesByGap: { done: 'old done query', open: 'old open query' },
      searchTemplatesByGap: {
        done: { tool: 'search_books', input: { query: 'old done query', targetRefs: ['book:b1'], gapId: 'done' } },
        open: { tool: 'search_books', input: { query: 'old open query', targetRefs: ['book:b1'], gapId: 'open' } },
      },
    };
    expect(acquisitionCallsFromGate(checkpoint, {
      verdict: 'insufficient',
      decisionReason: '判官错误地重搜已支持项。',
      dimensions: [
        { id: 'done', status: 'missing', supportingAliases: [], analysis: '误判。' },
        { id: 'open', status: 'supported', supportingAliases: ['src_1'], analysis: '已找到。' },
      ],
      nextAcquisitions: [{
        kind: 'search', gapId: 'done', query: 'new done query', queryLanguage: 'en', rationale: '重搜。',
      }],
    }, NO_PAGE_BUDGET)).toBeUndefined();
  });

  // 阶段 3（§五-阶段3 第 6 项）：canonical 已把缺口判死（blocked）或判定指向根本不存在的
  // 缺口时，同样不生成自动动作——openRequiredGapIds 只收「仍可取证」的 required gap，
  // 映射不出安全动作就整批放弃，本轮降级为 Researcher 自主取证（阶段 4 交给 Action Resolver）。
  it('取证意图指向已 blocked / 不存在的 gap 时不生成自动动作，fail-safe 回解析路径', () => {
    const base: SufficiencyCheckpoint = {
      evidenceRevisionId: REVISION_ID,
      input: {
        ...s03,
        checklist: [{ id: 'blocked', label: '取不到', necessity: 'required' }],
      },
      // canonical 判定该缺口已 blocked（来源耗尽/尝试上限），因此不在开放集合里
      openRequiredGapIds: [],
      canonicalProgress: {
        answerDimensions: [
          { id: 'blocked', label: '取不到', necessity: 'required', status: 'blocked', supportingAliases: [], attempts: 3, lastUpdatedTurn: 3 },
        ],
      },
      currentQueriesByGap: { blocked: 'old blocked query' },
      searchTemplatesByGap: {
        blocked: { tool: 'search_books', input: { query: 'old blocked query', targetRefs: ['book:b1'], gapId: 'blocked' } },
      },
    };
    const insufficient = {
      verdict: 'insufficient' as const,
      decisionReason: '仍缺证据。',
      dimensions: [{ id: 'blocked', status: 'missing' as const, supportingAliases: [], analysis: '仍缺。' }],
      nextAcquisitions: [{
        kind: 'search' as const, gapId: 'blocked', query: 'new query', queryLanguage: 'en' as const, rationale: '再搜。',
      }],
    };
    expect(acquisitionCallsFromGate(base, insufficient, NO_PAGE_BUDGET)).toBeUndefined();
    // 指向 canonical 里根本不存在的维度：同样整批放弃
    expect(acquisitionCallsFromGate(base, {
      ...insufficient,
      nextAcquisitions: [{ ...insufficient.nextAcquisitions[0], gapId: 'ghost' }],
    }, NO_PAGE_BUDGET)).toBeUndefined();
  });

  // ── WP-9：精读快速路径的映射（方案 §3.6 第 2 条路径）──────────────────────
  describe('expand_page → read_page 合成动作', () => {
    const checkpoint: SufficiencyCheckpoint = {
      evidenceRevisionId: REVISION_ID,
      input: {
        ...s03,
        candidates: [webCandidate('src_2', 'https://example.com/a')],
        expandablePageAliases: ['src_2'],
      },
      openRequiredGapIds: ['mechanism'],
      canonicalProgress: {
        answerDimensions: [{
          id: 'mechanism', label: '机制', necessity: 'required', status: 'missing',
          supportingAliases: [], attempts: 1, lastUpdatedTurn: 1,
        }],
      },
      currentQueriesByGap: { mechanism: 'old query' },
      searchTemplatesByGap: {},
    };
    const expandResult = (targetAlias: string): SufficiencyGateResult => ({
      verdict: 'insufficient',
      decisionReason: '摘要不足。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺机制。' }],
      nextAcquisitions: [{ kind: 'expand_page', gapId: 'mechanism', targetAlias, rationale: '读正文。' }],
    });

    it('可精读别名 + 预算充足 → 合成 read_page，toolUseId 仍随 revision 确定', () => {
      const calls = acquisitionCallsFromGate(checkpoint, expandResult('src_2'), PAGE_BUDGET);
      expect(calls).toHaveLength(1);
      expect(calls?.[0]).toMatchObject({ tool: 'read_page', input: { alias: 'src_2' } });
      expect(calls?.[0].input).toEqual({ alias: 'src_2' });
      expect(calls?.[0].toolUseId).toMatch(new RegExp(`^sufficiency-${REVISION_ID}-1-`));
      // WP-10：动作出身与稳定键随调用一起落库，下游（Trace/恢复/评测）不再猜 toolUseId 前缀
      expect(calls?.[0].acquisition).toEqual({
        origin: 'gate_policy',
        gapId: 'mechanism',
        actionKey: acquisitionActionKey('read_page', { alias: 'src_2' }),
      });
    });

    it('pageReads 预算耗尽 → 不合成动作（整批放弃，回 Researcher）', () => {
      expect(acquisitionCallsFromGate(checkpoint, expandResult('src_2'), NO_PAGE_BUDGET)).toBeUndefined();
    });

    it('checkpoint 未把该别名列为可精读（含 book_only 场景）→ 不合成动作', () => {
      const bookOnly: SufficiencyCheckpoint = {
        ...checkpoint,
        input: { ...checkpoint.input, expandablePageAliases: [] },
      };
      expect(acquisitionCallsFromGate(bookOnly, expandResult('src_2'), PAGE_BUDGET)).toBeUndefined();
    });

    it('该动作已消费 → 不重放（同 revision 的判定被复用时不会一轮一轮重发同一条）', () => {
      expect(acquisitionCallsFromGate(checkpoint, expandResult('src_2'), {
        ...PAGE_BUDGET,
        consumedActionKeys: [acquisitionActionKey('read_page', { alias: 'src_2' })],
      })).toBeUndefined();
    });
  });

  it('一批里只剔除已消费的那条，未消费的照常执行（恢复时不跳过未消费 action）', () => {
    const checkpoint: SufficiencyCheckpoint = {
      evidenceRevisionId: REVISION_ID,
      input: { ...s03, candidates: [webCandidate('src_2', 'https://example.com/a')], expandablePageAliases: ['src_2'] },
      openRequiredGapIds: ['mechanism', 'source'],
      canonicalProgress: {
        answerDimensions: [
          { id: 'mechanism', label: '机制', necessity: 'required', status: 'missing', supportingAliases: [], attempts: 1, lastUpdatedTurn: 1 },
          { id: 'source', label: '出处', necessity: 'required', status: 'missing', supportingAliases: [], attempts: 1, lastUpdatedTurn: 1 },
        ],
      },
      currentQueriesByGap: { source: 'old source query' },
      searchTemplatesByGap: {
        source: { tool: 'search_books', input: { query: 'old source query', targetRefs: ['book:b1'], gapId: 'source' } },
      },
    };
    const searchInput = {
      gapId: 'source', query: 'new source query', queryLanguage: 'en', targetRefs: ['book:b1'],
    };
    const calls = acquisitionCallsFromGate(checkpoint, {
      verdict: 'insufficient',
      decisionReason: '两项都缺。',
      dimensions: [
        { id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺机制。' },
        { id: 'source', status: 'missing', supportingAliases: [], analysis: '缺出处。' },
      ],
      nextAcquisitions: [
        { kind: 'expand_page', gapId: 'mechanism', targetAlias: 'src_2', rationale: '读正文。' },
        { kind: 'search', gapId: 'source', query: 'new source query', queryLanguage: 'en', rationale: '补查。' },
      ],
    }, {
      ...PAGE_BUDGET,
      consumedActionKeys: [acquisitionActionKey('read_page', { alias: 'src_2' })],
    });

    expect(calls).toHaveLength(1);
    expect(calls?.[0]).toMatchObject({
      tool: 'search_books',
      input: searchInput,
      acquisition: { origin: 'gate_policy', gapId: 'source' },
    });
  });

  it('sufficient handoff 固定 complete/sufficient_complete，并合并 canonical 与 Gate aliases', () => {
    const checkpoint: SufficiencyCheckpoint = {
      evidenceRevisionId: REVISION_ID,
      input: {
        ...s03,
        checklist: [
          { id: 'd1', label: '维度一', necessity: 'required' },
          { id: 'd2', label: '维度二', necessity: 'required' },
        ],
        candidates: [
          candidate('src_1', 'a'), candidate('src_2', 'b'), candidate('src_3', 'c'), candidate('src_4', 'd'),
        ],
      },
      openRequiredGapIds: ['d2'],
      canonicalProgress: {
        answerDimensions: [
          { id: 'd1', label: '维度一', necessity: 'required', status: 'supported', supportingAliases: ['src_1'], attempts: 1, lastUpdatedTurn: 1 },
          { id: 'd2', label: '维度二', necessity: 'required', status: 'missing', supportingAliases: ['src_2'], attempts: 1, lastUpdatedTurn: 1 },
        ],
      },
      currentQueriesByGap: { d2: 'old query' },
      searchTemplatesByGap: {
        d2: { tool: 'search_books', input: { query: 'old query', targetRefs: ['book:b1'], gapId: 'd2' } },
      },
    };
    const result = {
      verdict: 'sufficient' as const,
      decisionReason: '充分。',
      dimensions: [
        { id: 'd1', status: 'supported' as const, supportingAliases: ['src_3'], analysis: '支持。' },
        { id: 'd2', status: 'supported' as const, supportingAliases: ['src_4'], analysis: '支持。' },
      ],
      nextAcquisitions: [],
    };
    const assessment = buildSufficientAssessment(checkpoint, result);
    expect(assessment).toEqual({
      verdict: 'sufficient_complete',
      answerDimensions: [
        { id: 'd1', label: '维度一', necessity: 'required', status: 'supported', supportingAliases: ['src_1', 'src_3'] },
        { id: 'd2', label: '维度二', necessity: 'required', status: 'supported', supportingAliases: ['src_2', 'src_4'] },
      ],
    });
    const message = buildSufficientGateMessage(checkpoint, result);
    expect(message).toContain('submit_answer.coverage 必须为 complete');
    expect(message).toContain('submit_answer.assessment.verdict 必须为 sufficient_complete');
    expect(message).toContain(JSON.stringify(assessment));
  });
});
