// BEV-378：RAG 检索层评测核心的纯逻辑单测（题集归一化 / schema 校验 / 锚点匹配 /
// 检索评测（注入假 embed/rerank，离线可跑）/ 切片汇总）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  norm, detectSchema, normalizeSet, baselineEligible, validateRagSetV2,
  anchorInCorpus, checkAnchors, runRetrievalEval, computeSlices,
} from '../scripts/rag-eval-core.mjs';

const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), '../scripts');
const golden = JSON.parse(readFileSync(join(scriptsDir, 'rag-eval-golden.json'), 'utf8'));
const busybrain = JSON.parse(readFileSync(join(scriptsDir, 'rag-eval-busybrain.json'), 'utf8'));

describe('schema 探测与归一化', () => {
  it('golden 为 legacy，busybrain 为 v2', () => {
    expect(detectSchema(golden)).toBe('legacy');
    expect(detectSchema(busybrain)).toBe('v2');
  });

  it('legacy 归一化：字符串锚点视为 verified，answer 映射到 expectedAnswer', () => {
    const set = normalizeSet(golden);
    expect(set.schema).toBe('legacy');
    expect(set.topic).toBe('投资与产业链分析');
    const a1 = set.questions.find(q => q.id === 'A1');
    expect(a1.type).toBe('精确词');
    expect(a1.anchors).toEqual([{ text: '4730万英镑', status: 'verified' }]);
    expect(a1.expectedAnswer).toContain('4730');
  });

  it('v2 归一化：保留 dimension/trap/status，缺省 status 落 unvalidated', () => {
    const set = normalizeSet(busybrain);
    const b05 = set.questions.find(q => q.id === 'B05');
    expect(b05.dimension).toBe('D2');
    expect(set.questions.find(q => q.id === 'B25').trap).toBe('概念假同义');
    // status 的三态用内联固件断言——题集里的锚点全部转正后不再含 tentative
    const mixed = normalizeSet({
      questions: [{ id: 'X', q: 'x', anchors: [{ text: 'a', status: 'tentative' }, { text: 'b' }] }],
    });
    expect(mixed.questions[0].anchors[0]).toEqual({ text: 'a', status: 'tentative' });
    expect(mixed.questions[0].anchors[1].status).toBe('unvalidated');
  });
});

describe('baselineEligible', () => {
  it('全 verified 才计入基线；无锚点不计入', () => {
    expect(baselineEligible({ anchors: [{ text: 'a', status: 'verified' }] })).toBe(true);
    expect(baselineEligible({ anchors: [{ text: 'a', status: 'verified' }, { text: 'b', status: 'tentative' }] })).toBe(false);
    expect(baselineEligible({ anchors: [{ text: 'a', status: 'unvalidated' }] })).toBe(false);
    expect(baselineEligible({ anchors: [] })).toBe(false);
    expect(baselineEligible({ anchors: ['legacy 字符串锚点'] })).toBe(true);
  });
});

describe('validateRagSetV2', () => {
  it('现存 busybrain 题集通过校验', () => {
    expect(() => validateRagSetV2(busybrain)).not.toThrow();
  });

  const base = () => ({
    topic: 'T',
    dimensions: [{ key: 'D1', name: '维度一', grading: '标准' }],
    questions: [{ id: 'Q1', dimension: 'D1', operation: '事实定位', q: '题面', expectedAnswer: '', gradingFocus: '', anchors: [{ text: 'a', status: 'verified' }] }],
  });

  it('拒绝：重复题号 / 未定义维度 / 非法锚点 status / 维度 key 重复', () => {
    const dup = base();
    dup.questions.push({ ...dup.questions[0] });
    expect(() => validateRagSetV2(dup)).toThrow(/重复题号/);

    const badDim = base();
    badDim.questions[0].dimension = 'D9';
    expect(() => validateRagSetV2(badDim)).toThrow(/dimension/);

    const badStatus = base();
    badStatus.questions[0].anchors = [{ text: 'a', status: 'maybe' }];
    expect(() => validateRagSetV2(badStatus)).toThrow(/status 非法/);

    const dupDim = base();
    dupDim.dimensions.push({ key: 'D1', name: '重复', grading: 'x' });
    expect(() => validateRagSetV2(dupDim)).toThrow(/维度 key 重复/);
  });

  it('拒绝：缺 topic / 空 questions / 锚点为裸字符串', () => {
    expect(() => validateRagSetV2({ ...base(), topic: '' })).toThrow(/topic/);
    expect(() => validateRagSetV2({ ...base(), questions: [] })).toThrow(/questions/);
    const strAnchor = base();
    strAnchor.questions[0].anchors = ['裸字符串'];
    expect(() => validateRagSetV2(strAnchor)).toThrow(/anchor/);
  });
});

describe('anchorInCorpus / checkAnchors', () => {
  const normTexts = ['长鑫对DRAM bit产能CAGR的影响大概只有1.5%', 'thedefaultmodenetworkisdisrupted'].map(norm);

  it('空白归一化后子串匹配（跨空格/换行命中）', () => {
    expect(anchorInCorpus(normTexts, '长鑫对DRAM bit产能CAGR的影响大概只有1.5%')).toBe(true);
    expect(anchorInCorpus(normTexts, 'default mode network')).toBe(true);
    expect(anchorInCorpus(normTexts, '不存在的短语')).toBe(false);
    expect(anchorInCorpus(normTexts, '')).toBe(false);
    expect(anchorInCorpus(normTexts, '   ')).toBe(false);
  });

  it('checkAnchors 逐题逐锚点报告存在性与 status', () => {
    const report = checkAnchors([
      { id: 'Q1', anchors: [{ text: 'default mode network', status: 'tentative' }, { text: '缺失锚', status: 'verified' }] },
      { id: 'Q2', anchors: [] },
    ], normTexts);
    expect(report).toEqual([
      { id: 'Q1', anchors: [
        { text: 'default mode network', status: 'tentative', exists: true },
        { text: '缺失锚', status: 'verified', exists: false },
      ] },
      { id: 'Q2', anchors: [] },
    ]);
  });
});

// ── 检索评测（注入假 embed/rerank）────────────────────────────────
function makeCorpus() {
  // 三个 chunk，2 维向量互相正交/相近，便于构造确定性排序。
  return [
    { id: 1, text: 'chunk one about default mode network', normText: norm('chunk one about default mode network'), book: 'B', vec: [1, 0] },
    { id: 2, text: 'chunk two about cortisol levels', normText: norm('chunk two about cortisol levels'), book: 'B', vec: [0.9, 0.1] },
    { id: 3, text: 'chunk three unrelated', normText: norm('chunk three unrelated'), book: 'B', vec: [0, 1] },
  ];
}

const set = {
  schema: 'v2',
  questions: [
    { id: 'Q1', dimension: 'D1', operation: '事实定位', q: 'q1', anchors: [{ text: 'default mode network', status: 'verified' }] },
    { id: 'Q2', dimension: 'D2', operation: '概括归纳', q: 'q2', anchors: [{ text: 'cortisol', status: 'tentative' }] },
    { id: 'Q3', dimension: 'D1', operation: '事实定位', trap: '无答案', q: 'q3', anchors: [] }, // 无锚点：不参与
  ],
};

const embedQueries = async texts => texts.map(() => [1, 0]);

describe('runRetrievalEval', () => {
  it('cosine 排序 + rerank 重排，perAnchor 记录两级排名与基线标记', async () => {
    // rerank 假实现：把候选顺序整体反转（分数与 index 反相关）。
    const rerank = async (query, docs) => docs.map((d, i) => ({ index: i, score: -i }));
    const results = await runRetrievalEval({ set, chunks: makeCorpus(), embedQueries, rerank, config: { candidateN: 2 } });
    expect(results.map(r => r.id)).toEqual(['Q1', 'Q2']); // 无锚点题被跳过
    const q1 = results[0];
    expect(q1.baseline).toBe(true);
    expect(q1.rerankUsed).toBe(true);
    expect(q1.perAnchor[0].cosRank).toBe(1); // cosine 下 chunk1 最相近
    expect(q1.perAnchor[0].finalRank).toBe(1); // score -0 最高，仍第一
    const q2 = results[1];
    expect(q2.baseline).toBe(false); // tentative 锚点 → 不计入基线
    expect(q2.perAnchor[0].cosRank).toBe(2);
    expect(q2.perAnchor[0].finalRank).toBe(2);
  });

  it('candidateN 截断：锚点未进候选时 finalRank 为 null，cosRank 仍有值', async () => {
    const rerank = async (query, docs) => docs.map((d, i) => ({ index: i, score: 0 }));
    const results = await runRetrievalEval({ set, chunks: makeCorpus(), embedQueries, rerank, config: { candidateN: 1 } });
    const q2 = results.find(r => r.id === 'Q2');
    expect(q2.perAnchor[0].cosRank).toBe(2);
    expect(q2.perAnchor[0].finalRank).toBeNull();
  });

  it('rerank 关闭 / rerank 失败时退回 cosine 排序', async () => {
    const off = await runRetrievalEval({ set, chunks: makeCorpus(), embedQueries, rerank: null, config: { rerank: false } });
    expect(off[0].rerankUsed).toBe(false);
    expect(off[0].perAnchor[0].finalRank).toBe(1);

    const failing = async () => { throw new Error('proxy down'); };
    const fb = await runRetrievalEval({ set, chunks: makeCorpus(), embedQueries, rerank: failing, config: {} });
    expect(fb[0].rerankUsed).toBe(false);
    expect(fb[0].rerankError).toBe('proxy down');
    expect(fb[0].perAnchor[0].finalRank).toBe(1);
  });

  it('onProgress 逐题上报', async () => {
    const seen = [];
    await runRetrievalEval({
      set, chunks: makeCorpus(), embedQueries, rerank: null,
      config: { rerank: false }, onProgress: (d, t) => seen.push([d, t]),
    });
    expect(seen).toEqual([[1, 2], [2, 2]]);
  });
});

describe('computeSlices', () => {
  const results = [
    { id: 'Q1', dimension: 'D1', type: null, baseline: true, perAnchor: [
      { anchor: 'a', status: 'verified', cosRank: 1, finalRank: 1 },
      { anchor: 'b', status: 'verified', cosRank: 8, finalRank: 6 },
    ] },
    { id: 'Q2', dimension: 'D2', type: null, baseline: false, perAnchor: [
      { anchor: 'c', status: 'tentative', cosRank: 30, finalRank: null },
    ] },
  ];

  it('按维度切片，统计 hit5/hit20/cos5/cos20', () => {
    const slices = computeSlices(results, 'dimension');
    expect(slices.D1).toEqual({ n: 2, hit5: 1, hit20: 2, cos5: 1, cos20: 2 });
    expect(slices.D2).toEqual({ n: 1, hit5: 0, hit20: 0, cos5: 0, cos20: 0 });
  });

  it('all 汇总 + baselineOnly 排除不计入基线的题', () => {
    expect(computeSlices(results, 'all')['总计'].n).toBe(3);
    const baseline = computeSlices(results, 'all', { baselineOnly: true });
    expect(baseline['总计']).toEqual({ n: 2, hit5: 1, hit20: 2, cos5: 1, cos20: 2 });
    expect(computeSlices(results, 'dimension', { baselineOnly: true }).D2).toBeUndefined();
  });

  it('缺失切片键归入「（未标注）」', () => {
    const slices = computeSlices(results, 'type');
    expect(slices['（未标注）'].n).toBe(3);
  });
});
