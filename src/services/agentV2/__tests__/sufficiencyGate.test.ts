import { describe, expect, it, vi } from 'vitest';

// P2-5：defaultCompletion（createSufficiencyGateService 未注入 complete 时的生产路径）经
// chatComplete('evidenceSufficiencyJudge', …) 调用——mock 掉 llmClient 而不是整个 Gate 服务，
// 才能验证「Gate 的生产配置确实开了 thinking」而不是只验证 judge() 自身的解析逻辑
// （手法同 answerPipelineV2.test.ts 对 answerComposer 的验证）。
const llmHolder = vi.hoisted(() => ({
  calls: [] as Array<{ task: string; opts: Record<string, unknown> }>,
  nextContent: '' as string,
  nextReasoningContent: undefined as string | undefined,
}));

vi.mock('../../llm/llmClient', async (orig) => {
  const actual = await orig<typeof import('../../llm/llmClient')>();
  return {
    ...actual,
    chatComplete: async (task: string, _messages: unknown, opts: Record<string, unknown>) => {
      llmHolder.calls.push({ task, opts });
      return {
        content: llmHolder.nextContent,
        reasoningContent: llmHolder.nextReasoningContent,
        finishReason: 'stop' as const,
      };
    },
  };
});

import {
  EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT,
  createSufficiencyGateService,
  parseSufficiencyGateResult,
  renderCandidates,
  type SufficiencyGateCompletion,
  type SufficiencyGateInput,
} from '../research/sufficiencyGate';
import {
  acquisitionCallsFor,
  acquisitionCallsFromGate,
  buildSufficientAssessment,
  type SufficiencyCheckpoint,
} from '../research/sufficiencyCheckpoint';
import type { EvidenceCandidate } from '../research/evidenceRevision';
import { acquisitionActionKey } from '../research/actionId';
import { formatCurrentDateLine } from '../currentDate';

/** 阶段 2：Gate 输入的候选是结构化记录，展示文本由 renderCandidates 单向渲染 */
function candidate(alias: string, excerpt: string): EvidenceCandidate {
  return {
    alias, sourceType: 'book', excerpt, sourceRef: 'book:b1', producer: 'search_books', contentKind: 'body',
  };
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
    expect(result.nextQueries[0]).toMatchObject({ gapId: 'problem' });
  });

  it.each([
    ['未知 alias', { ...sufficient, dimensions: [{ ...sufficient.dimensions[0], supportingAliases: ['src_9'] }] }],
    ['遗漏 checklist id', { ...sufficient, dimensions: [] }],
  ])('拒绝%s', (_label, output) => {
    expect(() => parseSufficiencyGateResult(output, s03)).toThrow();
  });

  // P2-4：sufficient 本要求 nextQueries 为空，但杂质 nextQueries 是可机械修复的格式瑕疵——
  // 裁剪并放行，不再把整份合法的语义判断（verdict/dimensions）一起拒绝掉。
  it('sufficient 却带杂质 nextQueries：裁剪放行，不拒绝整份输出', () => {
    const dirty = {
      ...sufficient,
      nextQueries: [{ gapId: 'mechanism', query: 'other', queryLanguage: 'en', rationale: 'x' }],
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = parseSufficiencyGateResult(dirty, s03);
    expect(result).toEqual(sufficient);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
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
    expect(() => parseSufficiencyGateResult(missing, s03)).toThrow(/新 query 与旧 query 实质相同/);
    expect(() => parseSufficiencyGateResult({
      ...missing,
      nextQueries: [{ gapId: 'mechanism', query: '皮质醇如何影响体重', queryLanguage: 'en', rationale: '重试。' }],
    }, s03)).toThrow(/query 文本语言不符/);
  });

  /**
   * 方案 4b：这道校验此前是 fingerprintQuery 全等比对，只归一空白与大小写——调换词序、
   * 补个虚词就能绕过（Busy Brain 案例里模型连发 3 条近似 query 全部溜过）。改用与 toolGate
   * 第 7 道闸同源的 Dice 相似度后，「实质相同」才真的拦得住；而实质换了检索角度的仍放行，
   * 否则会把特斯拉那次「加 historical data 就命中」的救命改写也一并拒死。
   */
  it('措辞微调/词序调换的 next query 判实质相同被拒，实质换角度的放行', () => {
    const withQuery = (query: string) => ({
      verdict: 'insufficient',
      decisionReason: '缺失。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
      nextQueries: [{ gapId: 'mechanism', query, queryLanguage: 'en', rationale: '重试。' }],
    });

    // 词序调换 + 大小写差异：全等比对绕得过，相似度尺子拦得住
    expect(() => parseSufficiencyGateResult(withQuery('Cortisol Weight Gain Mechanism'), s03))
      .toThrow(/新 query 与旧 query 实质相同/);

    // 实质换了检索角度（特斯拉那次救命改写的同型）：必须放行
    const rephrased = parseSufficiencyGateResult(
      withQuery('cortisol weight gain historical clinical trial data'), s03,
    );
    expect(rephrased.nextQueries).toHaveLength(1);
  });

  it('拒绝伪造的 queryLanguage 格式，以及 insufficient 却不给下一条 query', () => {
    expect(() => parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '缺失。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
      nextQueries: [{ gapId: 'mechanism', query: 'new query', queryLanguage: 'english', rationale: 'x' }],
    }, s03)).toThrow(/queryLanguage 不合法/);
    expect(() => parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '缺失。',
      dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
      nextQueries: [],
    }, s03)).toThrow(/insufficient 时必须提供下一条 query/);
  });

  it('拒绝指向已 supported 项的 next query', () => {
    // 两个 checklist 项：一个 missing（满足 verdict=insufficient 的语义自洽），一个 supported——
    // next query 误指向已 supported 的那项时单独触发路由层校验，不与语义层的
    // "insufficient 需要至少一个 missing" 检查混在一起。
    const input: SufficiencyGateInput = {
      ...s03,
      checklist: [
        { id: 'mechanism', label: '机制', necessity: 'required' },
        { id: 'other', label: '其它', necessity: 'required' },
      ],
    };
    expect(() => parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '判官错误地重搜已支持项。',
      dimensions: [
        { id: 'mechanism', status: 'supported', supportingAliases: ['src_1'], analysis: '已覆盖。' },
        { id: 'other', status: 'missing', supportingAliases: [], analysis: '仍缺。' },
      ],
      nextQueries: [{ gapId: 'mechanism', query: 'new query', queryLanguage: 'en', rationale: 'x' }],
    }, input)).toThrow(/next query 指向的不是 missing required/);
  });

  it('模型服务使用用户确认的 system prompt 与 JSON 输入', async () => {
    const complete = vi.fn<SufficiencyGateCompletion>(async () => ({
      content: JSON.stringify(sufficient), finishReason: 'stop',
    }));
    const service = createSufficiencyGateService(complete);
    await expect(service.judge(s03, new AbortController().signal)).resolves.toEqual(sufficient);
    const messages = complete.mock.calls[0][0];
    expect(messages[0].content).toBe(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT);
    // P2-1：system prompt 逐字恢复为用户确认版本——允许合理推断/常识补全，且找回「新 query
    // 不能扩大化用户问题」的约束（对照方案给出的原文关键句）。
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('可以对摘录内容进行合理推断');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('你可以靠常识进行补全');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('query不能扩大化用户的问题');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('nextQueries');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).not.toContain('nextAcquisitions');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).not.toContain('expand_page');
    // 单向渲染：模型只看到候选文本，不看到 Runtime 的幂等记账字段，也看不到
    // expandablePageAliases（P2-1 起从 Gate 契约移除，只有 Action Resolver 还用得到）。
    expect(JSON.parse(messages[1].content ?? '{}')).toEqual({
      question: s03.question,
      currentQuery: s03.currentQuery,
      resourceLanguage: s03.resourceLanguage,
      checklist: s03.checklist,
      // 特斯拉方案 3：日期锚与 Probe 同源（formatCurrentDateLine），判官据此折算"最新"是哪一天。
      currentDate: formatCurrentDateLine(),
      candidates: renderCandidates(s03.candidates),
    });
    expect(renderCandidates(s03.candidates)).toBe(
      '- src_1 [book] Cortisol may make your brain less receptive to leptin and cause you to overeat,'
      + ' blunting your ability to lose weight.',
    );
  });

  // ── P2-3：judge() 原地修正一次（模式同 answer/composeServiceV2.compose）──────
  describe('createSufficiencyGateService 的原地修正重试', () => {
    it('首次输出重复 query（协议校验失败）→ 原地修正一次成功，不丢本轮 dimensions', async () => {
      const insufficientSame = {
        verdict: 'insufficient',
        decisionReason: '仍缺证据。',
        dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
        nextQueries: [{
          gapId: 'mechanism', query: s03.currentQuery, queryLanguage: 'en', rationale: '（错误）与旧 query 相同。',
        }],
      };
      const repaired = {
        verdict: 'insufficient',
        decisionReason: '仍缺证据。',
        dimensions: [{ id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺失。' }],
        nextQueries: [{
          gapId: 'mechanism', query: 'cortisol leptin appetite regulation', queryLanguage: 'en', rationale: '换个角度。',
        }],
      };
      const complete = vi.fn<SufficiencyGateCompletion>()
        .mockResolvedValueOnce({ content: JSON.stringify(insufficientSame), finishReason: 'stop' })
        .mockResolvedValueOnce({ content: JSON.stringify(repaired), finishReason: 'stop' });
      const service = createSufficiencyGateService(complete);
      const result = await service.judge(s03, new AbortController().signal);
      expect(complete).toHaveBeenCalledTimes(2);
      expect(result.nextQueries[0]).toMatchObject({ query: 'cortisol leptin appetite regulation' });
      expect(result.dimensions).toEqual(repaired.dimensions);
      // 重试提示把上一次失败的具体原因回灌，而不是笼统的"重试"
      const retryMessages = complete.mock.calls[1][0];
      const retryMessage = retryMessages[retryMessages.length - 1];
      expect(retryMessage?.content).toContain('新 query 与旧 query 实质相同');
      // P2-4：路由层错误——重试提示逐字回灌语义层结论（verdict/decisionReason/dimensions），
      // 而不是空口让模型"保留不变"（模型看不到自己上一次的输出）。
      expect(retryMessage?.content).toContain('语义判断本身是合法的');
      expect(retryMessage?.content).toContain(insufficientSame.decisionReason);
      expect(retryMessage?.content).toContain(insufficientSame.dimensions[0].analysis);
    });

    it('原地修正仍失败 → 抛出 ProtocolValidationError（不静默吞掉，也不第三次重试）', async () => {
      const invalid = { verdict: 'insufficient', decisionReason: 'x', dimensions: [], nextQueries: [] };
      const complete = vi.fn<SufficiencyGateCompletion>(async () => ({
        content: JSON.stringify(invalid), finishReason: 'stop',
      }));
      const service = createSufficiencyGateService(complete);
      await expect(service.judge(s03, new AbortController().signal)).rejects.toThrow();
      expect(complete).toHaveBeenCalledTimes(2);
    });

    it('语义层本身不合法（非路由层问题）→ 重试提示要求整份重新输出，不引用 .semantic', async () => {
      const semanticInvalid = { verdict: 'sufficient', decisionReason: 'x', dimensions: [], nextQueries: [] };
      const complete = vi.fn<SufficiencyGateCompletion>()
        .mockResolvedValueOnce({ content: JSON.stringify(semanticInvalid), finishReason: 'stop' })
        .mockResolvedValueOnce({ content: JSON.stringify(sufficient), finishReason: 'stop' });
      const service = createSufficiencyGateService(complete);
      const result = await service.judge(s03, new AbortController().signal);
      expect(result).toEqual(sufficient);
      const retryMessages = complete.mock.calls[1][0];
      const retryMessage = retryMessages[retryMessages.length - 1];
      expect(retryMessage?.content).toContain('请重新输出一个完整、合法的 JSON 对象');
      expect(retryMessage?.content).not.toContain('语义判断本身是合法的');
    });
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
      expandablePageAliases: [],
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
      nextQueries: [{ gapId: 'done', query: 'new done query', queryLanguage: 'en', rationale: '重搜。' }],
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
      expandablePageAliases: [],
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
      nextQueries: [{ gapId: 'blocked', query: 'new query', queryLanguage: 'en', rationale: '再搜。' }],
    };
    expect(acquisitionCallsFromGate(base, insufficient, NO_PAGE_BUDGET)).toBeUndefined();
    // 指向 canonical 里根本不存在的维度：同样整批放弃
    expect(acquisitionCallsFromGate(base, {
      ...insufficient,
      nextQueries: [{ ...insufficient.nextQueries[0], gapId: 'ghost' }],
    }, NO_PAGE_BUDGET)).toBeUndefined();
  });

  // ── expand_page → read_page 合成动作（方案 §3.6 第 2 条路径）──────────────
  //
  // P2-1：Gate 契约收窄回纯 search 之后，expand_page 不再由 Gate 触发。P2-3 又删除了
  // 唯一曾经产出它的 Action Resolver——生产路径不再有任何写入点会合成 expand_page 意图，
  // 但共用的映射引擎 acquisitionCallsFor 仍保留（供历史会话/Trace 回放执行 read_page），
  // 这里直接测试该引擎本身，origin 用历史值 'action_resolver' 只是取一个仍在类型里的字面量。
  describe('expand_page → read_page 合成动作（映射引擎本身，历史触发源已删除）', () => {
    const context = {
      openRequiredGapIds: ['mechanism'],
      searchTemplatesByGap: {},
      expandablePageAliases: ['src_2'],
      toolUseIdPrefix: `resolver-1`,
    };
    const expandIntent = (targetAlias: string) => ([{
      kind: 'expand_page' as const, gapId: 'mechanism', targetAlias, rationale: '读正文。',
    }]);

    it('可精读别名 + 预算充足 → 合成 read_page', () => {
      const calls = acquisitionCallsFor(context, expandIntent('src_2'), PAGE_BUDGET, 'action_resolver');
      expect(calls).toHaveLength(1);
      expect(calls?.[0]).toMatchObject({ tool: 'read_page', input: { alias: 'src_2' } });
      expect(calls?.[0].input).toEqual({ alias: 'src_2' });
      expect(calls?.[0].toolUseId).toMatch(/^resolver-1-1-/);
      // WP-10：动作出身与稳定键随调用一起落库，下游（Trace/恢复/评测）不再猜 toolUseId 前缀
      expect(calls?.[0].acquisition).toEqual({
        origin: 'action_resolver',
        gapId: 'mechanism',
        actionKey: acquisitionActionKey('read_page', { alias: 'src_2' }),
      });
    });

    it('pageReads 预算耗尽 → 不合成动作（整批放弃，回解析路径）', () => {
      expect(acquisitionCallsFor(context, expandIntent('src_2'), NO_PAGE_BUDGET, 'action_resolver')).toBeUndefined();
    });

    it('未把该别名列为可精读（含 book_only 场景）→ 不合成动作', () => {
      const bookOnly = { ...context, expandablePageAliases: [] };
      expect(acquisitionCallsFor(bookOnly, expandIntent('src_2'), PAGE_BUDGET, 'action_resolver')).toBeUndefined();
    });

    it('该动作已消费 → 不重放（同一份建议被复用时不会一轮一轮重发同一条）', () => {
      expect(acquisitionCallsFor(context, expandIntent('src_2'), {
        ...PAGE_BUDGET,
        consumedActionKeys: [acquisitionActionKey('read_page', { alias: 'src_2' })],
      }, 'action_resolver')).toBeUndefined();
    });
  });

  it('一批里只剔除已消费的那条，未消费的照常执行（恢复时不跳过未消费 action）', () => {
    const checkpoint: SufficiencyCheckpoint = {
      evidenceRevisionId: REVISION_ID,
      input: { ...s03 },
      expandablePageAliases: ['src_2'],
      openRequiredGapIds: ['mechanism', 'source'],
      canonicalProgress: {
        answerDimensions: [
          { id: 'mechanism', label: '机制', necessity: 'required', status: 'missing', supportingAliases: [], attempts: 1, lastUpdatedTurn: 1 },
          { id: 'source', label: '出处', necessity: 'required', status: 'missing', supportingAliases: [], attempts: 1, lastUpdatedTurn: 1 },
        ],
      },
      currentQueriesByGap: { mechanism: 'old mechanism query', source: 'old source query' },
      searchTemplatesByGap: {
        mechanism: { tool: 'search_books', input: { query: 'old mechanism query', targetRefs: ['book:b1'], gapId: 'mechanism' } },
        source: { tool: 'search_books', input: { query: 'old source query', targetRefs: ['book:b1'], gapId: 'source' } },
      },
    };
    const mechanismInput = {
      gapId: 'mechanism', query: 'new mechanism query', queryLanguage: 'en', targetRefs: ['book:b1'],
    };
    const sourceInput = {
      gapId: 'source', query: 'new source query', queryLanguage: 'en', targetRefs: ['book:b1'],
    };
    const calls = acquisitionCallsFromGate(checkpoint, {
      verdict: 'insufficient',
      decisionReason: '两项都缺。',
      dimensions: [
        { id: 'mechanism', status: 'missing', supportingAliases: [], analysis: '缺机制。' },
        { id: 'source', status: 'missing', supportingAliases: [], analysis: '缺出处。' },
      ],
      nextQueries: [
        { gapId: 'mechanism', query: 'new mechanism query', queryLanguage: 'en', rationale: '补查机制。' },
        { gapId: 'source', query: 'new source query', queryLanguage: 'en', rationale: '补查。' },
      ],
    }, {
      ...PAGE_BUDGET,
      consumedActionKeys: [acquisitionActionKey('search_books', mechanismInput)],
    });

    expect(calls).toHaveLength(1);
    expect(calls?.[0]).toMatchObject({
      tool: 'search_books',
      input: sourceInput,
      acquisition: { origin: 'gate_policy', gapId: 'source' },
    });
  });

  // WP-13：判足出口不再给模型发 handoff 文本（buildSufficientGateMessage 已删——判足免问
  // Researcher），但同一份合并后的 assessment 仍是 evidence_agent 出口 submit_answer 的参数，
  // 断言收窄到它本身。
  it('sufficient assessment 固定 complete/sufficient_complete，并合并 canonical 与 Gate aliases', () => {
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
      expandablePageAliases: [],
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
  });

  // ── P2-6 item 8：deepseek-v4-flash Gate 调用确认 thinking=true，最终输出仍为纯 JSON ──
  describe('P2-5：defaultCompletion（生产路径）开启 thinking', () => {
    it('createSufficiencyGateService() 未注入 complete 时，调用 evidenceSufficiencyJudge 且 thinking=true/maxTokens 提到 4000', async () => {
      llmHolder.calls.length = 0;
      llmHolder.nextContent = JSON.stringify(sufficient);
      llmHolder.nextReasoningContent = undefined;
      const service = createSufficiencyGateService();
      const result = await service.judge(s03, new AbortController().signal);
      expect(result).toEqual(sufficient);
      expect(llmHolder.calls).toHaveLength(1);
      expect(llmHolder.calls[0].task).toBe('evidenceSufficiencyJudge');
      expect(llmHolder.calls[0].opts).toMatchObject({
        thinking: true,
        responseFormat: 'json',
        temperature: 0,
        maxTokens: 4000,
      });
    });
  });

  // ── P2-6 item 9：thinking 输出较长时不得污染 Gate JSON、transcript 或最终答案 ──
  describe('P2-5：thinking 的 reasoning 内容不进入业务结果', () => {
    it('ChatResult 携带较长 reasoningContent 时，解析结果只取 content 里的 JSON，不含任何思考文本', async () => {
      const longReasoning = '思考过程：'.repeat(500) + '（这段文本绝不能出现在 verdict/decisionReason/analysis 里）';
      const complete = vi.fn<SufficiencyGateCompletion>(async () => ({
        content: JSON.stringify(sufficient),
        reasoningContent: longReasoning,
        finishReason: 'stop',
      }));
      const service = createSufficiencyGateService(complete);
      const result = await service.judge(s03, new AbortController().signal);
      expect(result).toEqual(sufficient);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('思考过程');
      expect(serialized).not.toContain(longReasoning);
    });

    it('生产 defaultCompletion 路径同样只读 content：reasoningContent 不影响、不污染解析结果', async () => {
      llmHolder.calls.length = 0;
      llmHolder.nextContent = JSON.stringify(sufficient);
      llmHolder.nextReasoningContent = '思考过程：'.repeat(500);
      const service = createSufficiencyGateService();
      const result = await service.judge(s03, new AbortController().signal);
      expect(result).toEqual(sufficient);
      expect(JSON.stringify(result)).not.toContain('思考过程');
    });
  });
});

// ── 特斯拉方案 3：证据日期 vs 需求日期的硬对比（复放 trace turn 2 的英文 latest closing price）──
//
// 判定本身是模型的活，单测能钉死的是「让它判得了」的那套输入：候选行必须带证据自身的日期
// （缺省显式 [日期未知]）、payload 必须带 currentDate、system prompt 必须写明二者怎么比。
// 此前三样一样都没有，同一批 8/7 的收盘价证据在"最新收盘价"提问下被判 sufficient，成文以
// 「最新」名义输出了三个月前的价格。
describe('Evidence Sufficiency Gate · 日期锚（特斯拉方案 3）', () => {
  function webCandidate(alias: string, excerpt: string, publishedAt?: string): EvidenceCandidate {
    return {
      alias,
      sourceType: 'web',
      excerpt,
      sourceRef: 'https://example.com/tsla',
      producer: 'search_web',
      contentKind: 'body',
      ...(publishedAt ? { publishedAt } : {}),
    };
  }

  const staleClosingPrice: SufficiencyGateInput = {
    question: 'What is the latest closing price of TSLA?',
    currentQuery: 'TSLA latest closing price',
    resourceLanguage: 'en',
    checklist: [{ id: 'latest_close', label: '最新收盘价及其日期', necessity: 'required' }],
    candidates: [
      webCandidate('src_1', 'TSLA closed at $328.58 on Thursday.', '2026-08-07'),
      webCandidate('src_2', 'Tesla shares ended the session at $328.58.'),
    ],
    evidenceRevisionId: REVISION_ID,
    taskContractHash: CONTRACT_HASH,
  };

  it('web 候选渲染带发布日期，缺省显式渲染 [日期未知]', () => {
    expect(renderCandidates(staleClosingPrice.candidates)).toBe(
      '- src_1 [web] [日期: 2026-08-07] TSLA closed at $328.58 on Thursday.'
      + '\n\n- src_2 [web] [日期未知] Tesla shares ended the session at $328.58.',
    );
  });

  it('book 候选不带日期标记，渲染与改动前逐字一致', () => {
    expect(renderCandidates(s03.candidates)).not.toContain('日期');
  });

  it('payload 注入 currentDate，system prompt 写明时效性硬对比规则', async () => {
    const insufficientStale = {
      verdict: 'insufficient',
      decisionReason: '现有证据只到 8/7，未找到当日收盘价。',
      dimensions: [{
        id: 'latest_close',
        status: 'missing',
        supportingAliases: [],
        analysis: 'src_1 是 8/7 的收盘价，src_2 日期未知，都不能当作"最新"。',
      }],
      nextQueries: [{
        gapId: 'latest_close',
        query: 'TSLA closing price historical data table',
        queryLanguage: 'en',
        rationale: '换成日表检索，拿到问题要求当天的收盘价。',
      }],
    };
    const complete = vi.fn<SufficiencyGateCompletion>(async () => ({
      content: JSON.stringify(insufficientStale), finishReason: 'stop',
    }));
    const service = createSufficiencyGateService(complete);
    const result = await service.judge(staleClosingPrice, new AbortController().signal);
    expect(result.verdict).toBe('insufficient');

    const payload = JSON.parse(complete.mock.calls[0][0][1].content ?? '{}');
    expect(payload.currentDate).toBe(formatCurrentDateLine());
    expect(payload.candidates).toContain('[日期: 2026-08-07]');
    expect(payload.candidates).toContain('[日期未知]');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('currentDate');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('[日期未知]');
    expect(EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT).toContain('不得单独');
  });

  it('过时/日期未知的候选支撑 sufficient 的输出形状仍能被解析——拦截靠 prompt 规则，不靠协议层硬判', () => {
    // 协议层不知道"哪一天算最新"，这条钉住职责边界：日期判断留在判官侧，
    // 解析层不额外发明一套日期校验（发明了会把合法的非时效性判定一起判死）。
    const staleSufficient = {
      verdict: 'sufficient',
      decisionReason: '（模型误判：拿 8/7 当最新）',
      dimensions: [{
        id: 'latest_close', status: 'supported', supportingAliases: ['src_1'], analysis: '收盘价 328.58。',
      }],
      nextQueries: [],
    };
    expect(parseSufficiencyGateResult(staleSufficient, staleClosingPrice)).toEqual(staleSufficient);
  });
});

/**
 * 主线 B · confirmed_absent 三态（docs/agent-v2-检索取证与收口修复主线-20260811.md §主线 B）
 *
 * 回归的是 Busy Brain trace（844bb273）的形状：摘录只说明「测试有 20 道题、去
 * www.BusyBrainCure.com 免费做」，题目本体不在书内。第 1 轮判官其实已经诊断到位，但两态
 * schema 下这条结论只能写进 analysis 自由文本——required 维度只要不是 supported 就必须继续
 * 产 query，于是同一缺口连发 3 条近似 query 烧完预算，forced_closure。
 */
describe('Evidence Sufficiency Gate · confirmed_absent（主线 B）', () => {
  const busyBrain: SufficiencyGateInput = {
    question: '书中的忙碌脑自测一共 20 道题，请把这 20 道题逐条列出来。',
    currentQuery: 'Busy Brain Test twenty questions',
    resourceLanguage: 'en',
    checklist: [{ id: 'questions', label: '忙碌脑自测的 20 道题内容', necessity: 'required' }],
    candidates: [
      candidate('src_27', 'Go to the website www.BusyBrainCure.com and take the Busy Brain test for free. Here you will answer twenty simple questions and obtain your Busy Brain score.'),
    ],
    evidenceRevisionId: REVISION_ID,
    taskContractHash: CONTRACT_HASH,
  };

  const confirmedAbsent = {
    verdict: 'sufficient',
    decisionReason: '题目本体不在书内，书把读者引导到官网自测。',
    dimensions: [{
      id: 'questions',
      status: 'confirmed_absent',
      supportingAliases: ['src_27'],
      analysis: '书只说明有二十道题并给出网址，未列出题目文字。',
    }],
    nextQueries: [],
  };

  it('唯一 required 维度判 confirmed_absent + 空 nextQueries → 判足收口，不再产书内 query', () => {
    const result = parseSufficiencyGateResult(confirmedAbsent, busyBrain);
    expect(result.verdict).toBe('sufficient');
    expect(result.dimensions[0].status).toBe('confirmed_absent');
    // 关键：缺席证明摘录被保留下来，后续 composeAllowlistOf 靠它让答案天然带引用
    expect(result.dimensions[0].supportingAliases).toEqual(['src_27']);
    expect(result.nextQueries).toEqual([]);
  });

  it('confirmed_absent 必须带缺席证明 alias——空 supportingAliases 判非法', () => {
    expect(() => parseSufficiencyGateResult({
      ...confirmedAbsent,
      dimensions: [{ ...confirmedAbsent.dimensions[0], supportingAliases: [] }],
    }, busyBrain)).toThrow(/confirmed_absent 但没有给出缺席证明的 alias/);
  });

  it('confirmed_absent 维度不再是开放缺口：nextQueries 不得指向它', () => {
    expect(() => parseSufficiencyGateResult({
      ...confirmedAbsent,
      verdict: 'insufficient',
      nextQueries: [{
        gapId: 'questions', query: 'Busy Brain Test question list', queryLanguage: 'en', rationale: '再搜一次。',
      }],
    }, busyBrain)).toThrow(/insufficient 时必须有 required missing/);
  });

  it('仍为 missing 时行为不变：必须继续产 query（confirmed_absent 不是万能逃生口）', () => {
    const stillMissing = {
      verdict: 'insufficient',
      decisionReason: '还没搜到题目。',
      dimensions: [{
        id: 'questions', status: 'missing', supportingAliases: [], analysis: '未见题目文字。',
      }],
      nextQueries: [{
        gapId: 'questions', query: 'Busy Brain self assessment item list', queryLanguage: 'en', rationale: '换角度找题目清单。',
      }],
    };
    expect(parseSufficiencyGateResult(stillMissing, busyBrain).nextQueries).toHaveLength(1);
  });
});
