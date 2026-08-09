import { describe, expect, it, vi } from 'vitest';
import {
  EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT,
  createSufficiencyGateService,
  parseSufficiencyGateResult,
  renderCandidates,
  type SufficiencyGateCompletion,
  type SufficiencyGateInput,
} from '../research/sufficiencyGate';
import {
  buildSufficientAssessment,
  buildSufficientGateMessage,
  searchCallsFromNextQueries,
  type SufficiencyCheckpoint,
} from '../research/sufficiencyCheckpoint';
import type { EvidenceCandidate } from '../research/evidenceRevision';

/** 阶段 2：Gate 输入的候选是结构化记录，展示文本由 renderCandidates 单向渲染 */
function candidate(alias: string, excerpt: string): EvidenceCandidate {
  return { alias, sourceType: 'book', excerpt, sourceRef: 'book:b1', contentKind: 'body' };
}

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
  nextQueries: [],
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
      nextQueries: [{
        gapId: 'problem',
        query: 'stimulant-sedative cycle physiological root cause caffeine alcohol',
        queryLanguage: 'en',
        rationale: '补查根源。',
      }],
    }, input, { problem: 'coffee alcohol pattern name' });
    expect(result.nextQueries[0].gapId).toBe('problem');
  });

  it.each([
    ['未知 alias', { ...sufficient, dimensions: [{ ...sufficient.dimensions[0], supportingAliases: ['src_9'] }] }],
    ['遗漏 checklist id', { ...sufficient, dimensions: [] }],
    ['sufficient 却给 query', { ...sufficient, nextQueries: [{ gapId: 'mechanism', query: 'other', queryLanguage: 'en', rationale: 'x' }] }],
  ])('拒绝%s', (_label, output) => {
    expect(() => parseSufficiencyGateResult(output, s03)).toThrow();
  });

  it('拒绝与该 gap 旧 query 相同或语言错误的 next query', () => {
    const missing = {
      verdict: 'insufficient',
      decisionReason: '缺失。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
      nextQueries: [{
        gapId: 'mechanism', query: s03.currentQuery, queryLanguage: 'en', rationale: '重试。',
      }],
    };
    expect(() => parseSufficiencyGateResult(missing, s03)).toThrow(/新 query 与旧 query 相同/);
    expect(() => parseSufficiencyGateResult({
      ...missing,
      nextQueries: [{ gapId: 'mechanism', query: '皮质醇如何影响体重', queryLanguage: 'en', rationale: '重试。' }],
    }, s03)).toThrow(/query 文本语言不符/);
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
    expect(renderCandidates(s03.candidates)).toBe(
      '- src_1 [book] Cortisol may make your brain less receptive to leptin and cause you to overeat,'
      + ' blunting your ability to lose weight.',
    );
  });

  it('insufficient 的 next query 指向 canonical 已 supported gap 时不生成自动搜索', () => {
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
    expect(searchCallsFromNextQueries(checkpoint, {
      verdict: 'insufficient',
      decisionReason: '判官错误地重搜已支持项。',
      dimensions: [
        { id: 'done', status: 'missing', supportingAliases: [], analysis: '误判。' },
        { id: 'open', status: 'supported', supportingAliases: ['src_1'], analysis: '已找到。' },
      ],
      nextQueries: [{
        gapId: 'done', query: 'new done query', queryLanguage: 'en', rationale: '重搜。',
      }],
    })).toBeUndefined();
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
      nextQueries: [],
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
