/**
 * stage0Baseline.gate.test.ts — 四类题型的 Gate 判定基线（方案 §五-阶段0 第 2 项）
 *
 * 判定规则见方案 §2.5、输入输出契约见 §3.4。Gate 的语义判断本身由模型给出，这里一律打桩
 * （构造候选 + checklist + 模型输出），冻结的是**运行时对该输出的契约校验与路由结论**：
 * 枚举题必须逐项齐全、因果题必须方向链完整、术语题首轮命中即可 sufficient、跨语言时下一条
 * query 必须落在 resourceLanguage。阶段 1-6 若要放宽某条判定，按用例名定位对应断言。
 *
 * WP-9 起契约字段是 §3.4 的 `nextAcquisitions`（search | expand_page 判别 union），语言字段
 * 为 search 意图的 queryLanguage + 顶层 input.resourceLanguage。本文件冻结的判定语义一条没改，
 * 只是把 `nextQueries` 的外形换成新契约。
 */
import { describe, expect, it } from 'vitest';
import {
  parseSufficiencyGateResult,
  type SufficiencyGateInput,
} from '../research/sufficiencyGate';
import type { EvidenceCandidate } from '../research/evidenceRevision';

/**
 * 阶段 2 起 Gate 输入的候选是结构化 EvidenceCandidate（方案 §3.3 末条：不再从展示文本反解
 * alias），本文件冻结的判定语义一个字没改，只是夹具从渲染文本换成它的真值来源。
 */
function candidates(...items: Array<[alias: string, excerpt: string]>): EvidenceCandidate[] {
  return items.map(([alias, excerpt]) => ({
    alias, sourceType: 'book', excerpt, sourceRef: 'book:b1', producer: 'search_books', contentKind: 'body',
  }));
}

const REVISION = { evidenceRevisionId: 'rev_stage0', taskContractHash: 'hash_stage0' };

/** 枚举题：brainSHIFT 五个组成项各自成为一条 required checklist 项 */
const enumerationInput: SufficiencyGateInput = {
  question: 'What are the five components of brainSHIFT?',
  currentQuery: 'brainSHIFT five components',
  resourceLanguage: 'en',
  checklist: [
    { id: 'sleep', label: 'sleep', necessity: 'required' },
    { id: 'hormones', label: 'hormones', necessity: 'required' },
    { id: 'inflammation', label: 'inflammation', necessity: 'required' },
    { id: 'food', label: 'food', necessity: 'required' },
    { id: 'technology', label: 'technology', necessity: 'required' },
  ],
  candidates: candidates(['src_1', 'The brainSHIFT plan covers sleep, hormones, inflammation, food, and technology.']),
  ...REVISION,
};

function enumerationDimension(id: string, supported: boolean) {
  return supported
    ? { id, status: 'supported', supportingAliases: ['src_1'], analysis: `候选直接列出 ${id}。` }
    : { id, status: 'missing', supportingAliases: [], analysis: `候选未出现 ${id}。` };
}

describe('阶段0 基线 · 枚举题（方案 §五-阶段0 第 2 项 / §2.5「有限枚举题必须确认所有要求项均出现」）', () => {
  it('所有要求项均出现 → sufficient，且不产出下一条 query', () => {
    const result = parseSufficiencyGateResult({
      verdict: 'sufficient',
      decisionReason: '五项组成全部出现在同一条候选中。',
      dimensions: enumerationInput.checklist.map(item => enumerationDimension(item.id, true)),
      nextAcquisitions: [],
    }, enumerationInput);

    expect(result.verdict).toBe('sufficient');
    expect(result.nextAcquisitions).toEqual([]);
    expect(result.dimensions.every(dimension => dimension.status === 'supported')).toBe(true);
  });

  it('缺一项（technology）→ insufficient，且 gap 精确指向缺的那一项', () => {
    const partialInput: SufficiencyGateInput = {
      ...enumerationInput,
      candidates: candidates(['src_1', 'The brainSHIFT plan covers sleep, hormones, inflammation and food.']),
    };
    const result = parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '第五项 technology 未出现。',
      dimensions: partialInput.checklist.map(item => enumerationDimension(item.id, item.id !== 'technology')),
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'technology',
        query: 'brainSHIFT technology component screen time',
        queryLanguage: 'en',
        rationale: '补查第五项 technology。',
      }],
    }, partialInput);

    expect(result.verdict).toBe('insufficient');
    expect(result.nextAcquisitions.map(next => next.gapId)).toEqual(['technology']);
    expect(result.dimensions.find(dimension => dimension.id === 'technology')?.status).toBe('missing');
  });

  it('缺项却把 gap 指向已 supported 的枚举项 → 拒绝（不允许重搜已满足项）', () => {
    const partialInput: SufficiencyGateInput = {
      ...enumerationInput,
      candidates: candidates(['src_1', 'The brainSHIFT plan covers sleep, hormones, inflammation and food.']),
    };
    expect(() => parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '第五项 technology 未出现。',
      dimensions: partialInput.checklist.map(item => enumerationDimension(item.id, item.id !== 'technology')),
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'sleep',
        query: 'brainSHIFT sleep component',
        queryLanguage: 'en',
        rationale: '重搜已满足项。',
      }],
    }, partialInput)).toThrow(/next acquisition 指向的不是 missing required/);
  });
});

// ── 因果题（S03）─────────────────────────────────────────────────────────

const causalInput: SufficiencyGateInput = {
  question: '皮质醇如何影响体重？',
  currentQuery: 'cortisol mechanism weight gain',
  resourceLanguage: 'en',
  checklist: [{ id: 'mechanism', label: '皮质醇 → 体重的完整方向链', necessity: 'required' }],
  candidates: candidates(['src_1', 'Cortisol may make your brain less receptive to leptin and cause you to overeat, blunting your ability to lose weight.']),
  ...REVISION,
};

describe('阶段0 基线 · 因果题（方案 §五-阶段0 第 2 项 / §2.5「因果题必须确认问题所要求的方向链完整」）', () => {
  it('方向链完整（皮质醇 → 瘦素 → 进食 → 体重）→ sufficient', () => {
    const result = parseSufficiencyGateResult({
      verdict: 'sufficient',
      decisionReason: '候选给出从皮质醇到体重的完整方向链。',
      dimensions: [{
        id: 'mechanism',
        status: 'supported',
        supportingAliases: ['src_1'],
        analysis: '覆盖瘦素敏感性、过度进食与减重受阻。',
      }],
      nextAcquisitions: [],
    }, causalInput);

    expect(result.verdict).toBe('sufficient');
    expect(result.dimensions[0].supportingAliases).toEqual(['src_1']);
  });

  it('只有反向链（体重 → 皮质醇）→ insufficient，并针对该 gap 给出新 query', () => {
    const reversedInput: SufficiencyGateInput = {
      ...causalInput,
      candidates: candidates(['src_1', 'Carrying extra weight can itself raise baseline cortisol levels.']),
    };
    const result = parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '候选只说明体重反过来抬高皮质醇，缺问题所要求的正向链。',
      dimensions: [{
        id: 'mechanism',
        status: 'missing',
        supportingAliases: [],
        analysis: '方向相反，未说明皮质醇如何导致体重变化。',
      }],
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'mechanism',
        query: 'how cortisol causes weight gain appetite leptin',
        queryLanguage: 'en',
        rationale: '补查皮质醇指向体重的正向机制。',
      }],
    }, reversedInput);

    expect(result.verdict).toBe('insufficient');
    expect(result.nextAcquisitions[0].gapId).toBe('mechanism');
  });

  it('部分链（只到食欲、未接到体重）判 missing 时，不得同时声明 sufficient', () => {
    const partialChainInput: SufficiencyGateInput = {
      ...causalInput,
      candidates: candidates(['src_1', 'Cortisol makes the brain less receptive to leptin.']),
    };
    expect(() => parseSufficiencyGateResult({
      verdict: 'sufficient',
      decisionReason: '自相矛盾：required 仍 missing 却判充分。',
      dimensions: [{
        id: 'mechanism',
        status: 'missing',
        supportingAliases: [],
        analysis: '链条断在食欲，未接到体重。',
      }],
      nextAcquisitions: [],
    }, partialChainInput)).toThrow(/sufficient 时仍有 required missing/);
  });
});

// ── 术语定义题 ───────────────────────────────────────────────────────────

describe('阶段0 基线 · 术语定义题（方案 §五-阶段0 第 2 项 / §一「术语题已在首次书内检索中出现定义」）', () => {
  it('首次书内检索的候选即含定义 → sufficient，不再产出下一条 query', () => {
    const definitionInput: SufficiencyGateInput = {
      question: 'What is a "busy brain"?',
      currentQuery: 'busy brain definition',
      resourceLanguage: 'en',
      checklist: [{ id: 'definition', label: '术语的核心定义', necessity: 'required' }],
      candidates: candidates(['src_1', 'A busy brain is a state of chronic mental overstimulation in which you feel wired and tired at the same time.']),
      ...REVISION,
    };
    const result = parseSufficiencyGateResult({
      verdict: 'sufficient',
      decisionReason: '首轮书内候选已直接给出定义。',
      dimensions: [{
        id: 'definition',
        status: 'supported',
        supportingAliases: ['src_1'],
        analysis: '候选逐字给出定义句。',
      }],
      nextAcquisitions: [],
    }, definitionInput);

    expect(result.verdict).toBe('sufficient');
    expect(result.nextAcquisitions).toHaveLength(0);
  });

  it('supported 必须挂上真实候选 alias，不能凭常识声称已定义', () => {
    const definitionInput: SufficiencyGateInput = {
      question: 'What is a "busy brain"?',
      currentQuery: 'busy brain definition',
      resourceLanguage: 'en',
      checklist: [{ id: 'definition', label: '术语的核心定义', necessity: 'required' }],
      candidates: candidates(['src_1', 'The busy brain chapter opens with a patient story.']),
      ...REVISION,
    };
    expect(() => parseSufficiencyGateResult({
      verdict: 'sufficient',
      decisionReason: '常识补全。',
      dimensions: [{
        id: 'definition',
        status: 'supported',
        supportingAliases: [],
        analysis: '按常识补出定义。',
      }],
      nextAcquisitions: [],
    }, definitionInput)).toThrow(/supported 但没有真实 alias/);
  });
});

// ── 跨语言 ───────────────────────────────────────────────────────────────

describe('阶段0 基线 · 跨语言取证（方案 §五-阶段0 第 2 项 / §2.5「query 使用 resourceLanguage」）', () => {
  const crossLanguageInput: SufficiencyGateInput = {
    // 提问语言（中文）≠ 资料语言（英文）
    question: '作者说的“stimulant-sedative cycle”指什么？根源是什么？',
    currentQuery: 'stimulant sedative cycle',
    resourceLanguage: 'en',
    checklist: [
      { id: 'pattern', label: '模式名称', necessity: 'required' },
      { id: 'problem', label: '问题根源', necessity: 'required' },
    ],
    candidates: candidates(['src_1', 'We end up on a stimulant-sedative cycle.']),
    ...REVISION,
  };
  const dimensions = [
    { id: 'pattern', status: 'supported', supportingAliases: ['src_1'], analysis: '名称已出现。' },
    { id: 'problem', status: 'missing', supportingAliases: [], analysis: '未说明生理根源。' },
  ];

  it('insufficient 的下一条 query 使用 resourceLanguage（英文），而不是提问语言', () => {
    const result = parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '缺少问题根源。',
      dimensions,
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'problem',
        query: 'stimulant-sedative cycle physiological root cause caffeine alcohol',
        queryLanguage: 'en',
        rationale: '补查根源，沿用资料语言。',
      }],
    }, crossLanguageInput);

    const next = result.nextAcquisitions[0];
    if (next.kind !== 'search') throw new Error('期望 search 意图');
    expect(next.queryLanguage).toBe(crossLanguageInput.resourceLanguage);
    expect(next.query).not.toMatch(/\p{Script=Han}/u);
  });

  it('queryLanguage 声明为提问语言（zh）→ 拒绝：与 resourceLanguage 不一致', () => {
    expect(() => parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '缺少问题根源。',
      dimensions,
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'problem',
        query: '兴奋剂镇静剂循环的生理根源',
        queryLanguage: 'zh',
        rationale: '按提问语言改写。',
      }],
    }, crossLanguageInput)).toThrow(/queryLanguage 与 resourceLanguage 不一致/);
  });

  it('queryLanguage 声明 en 但 query 文本仍是中文 → 拒绝：机械语言校验兜住声明与文本的不一致', () => {
    expect(() => parseSufficiencyGateResult({
      verdict: 'insufficient',
      decisionReason: '缺少问题根源。',
      dimensions,
      nextAcquisitions: [{
        kind: 'search',
        gapId: 'problem',
        query: '兴奋剂镇静剂循环的生理根源',
        queryLanguage: 'en',
        rationale: '声明与文本不一致。',
      }],
    }, crossLanguageInput)).toThrow(/query 文本语言不符/);
  });
});
