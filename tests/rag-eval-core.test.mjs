// BEV-378：RAG 检索层评测核心的纯逻辑单测（题集归一化 / schema 校验 / 锚点匹配 /
// 检索评测（注入假 embed/rerank，离线可跑）/ 切片汇总）。
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  norm, detectSchema, normalizeSet, baselineEligible, validateRagSetV2,
  anchorInCorpus, checkAnchors, runRetrievalEval, computeSlices, nonRecallDimensionKeys, loadCorpusFingerprint,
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

  it('BEV-378 B1/B2：维度 metricLayer 为可选字段——省略/合法数组通过，非法值拒绝', () => {
    const noLayer = base();
    expect(() => validateRagSetV2(noLayer)).not.toThrow();

    const validLayer = base();
    validLayer.dimensions[0].metricLayer = ['recall', 'e2e'];
    expect(() => validateRagSetV2(validLayer)).not.toThrow();

    const badValue = base();
    badValue.dimensions[0].metricLayer = ['foo'];
    expect(() => validateRagSetV2(badValue)).toThrow(/metricLayer/);

    const badShape = base();
    badShape.dimensions[0].metricLayer = 'e2e';
    expect(() => validateRagSetV2(badShape)).toThrow(/metricLayer/);

    const empty = base();
    empty.dimensions[0].metricLayer = [];
    expect(() => validateRagSetV2(empty)).toThrow(/metricLayer/);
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

  it('BEV-378 B1/B2：excludeDimensions 仅影响 all 汇总，不影响按 dimension 切片', () => {
    const exclude = new Set(['D2']);
    const byDim = computeSlices(results, 'dimension', { excludeDimensions: exclude });
    expect(byDim.D2).toEqual({ n: 1, hit5: 0, hit20: 0, cos5: 0, cos20: 0 }); // 分维度行仍保留供参考
    const total = computeSlices(results, 'all', { excludeDimensions: exclude })['总计'];
    expect(total).toEqual({ n: 2, hit5: 1, hit20: 2, cos5: 1, cos20: 2 }); // 摘除 D2 的 1 个锚点
    const baselineTotal = computeSlices(results, 'all', { baselineOnly: true, excludeDimensions: exclude })['总计'];
    expect(baselineTotal).toEqual({ n: 2, hit5: 1, hit20: 2, cos5: 1, cos20: 2 }); // Q2（D2）本就不计入基线
  });

  it('BEV-378 B1/B2：excludeDimensions 缺省时行为与改动前完全一致（向后兼容）', () => {
    expect(computeSlices(results, 'all')['总计'].n).toBe(3);
    expect(computeSlices(results, 'dimension')).toEqual({
      D1: { n: 2, hit5: 1, hit20: 2, cos5: 1, cos20: 2 },
      D2: { n: 1, hit5: 0, hit20: 0, cos5: 0, cos20: 0 },
    });
  });
});

describe('nonRecallDimensionKeys（BEV-378 B1/B2）', () => {
  it('无 metricLayer 声明的维度不计入（向后兼容：旧题集/未标注维度行为不变）', () => {
    expect(nonRecallDimensionKeys([{ key: 'D1', name: 'x', grading: 'y' }])).toEqual(new Set());
    expect(nonRecallDimensionKeys(null)).toEqual(new Set());
    expect(nonRecallDimensionKeys(undefined)).toEqual(new Set());
  });

  it('metricLayer 含 recall（含与 e2e 混合）不退出；仅声明纯 e2e 才退出', () => {
    const dims = [
      { key: 'D1', name: 'a', grading: 'g', metricLayer: ['recall'] },
      { key: 'D3', name: 'b', grading: 'g', metricLayer: ['recall', 'e2e'] },
      { key: 'D6', name: 'c', grading: 'g', metricLayer: ['e2e'] },
    ];
    expect(nonRecallDimensionKeys(dims)).toEqual(new Set(['D6']));
  });

  it('busybrain 现存题集：D6「全书综合」、D7「陷阱题」声明为纯 e2e，退出检索层总计', () => {
    const set = normalizeSet(busybrain);
    expect(nonRecallDimensionKeys(set.dimensions)).toEqual(new Set(['D6', 'D7']));
  });
});

describe('检索层总计口径（BEV-378 B1/B2：busybrain 52→38）', () => {
  it('D6(8 锚点)+D7(6 锚点)=14 个属于 e2e-only 维度，检索层总计从 52 摘除为 38', () => {
    const set = normalizeSet(busybrain);
    const nonRecall = nonRecallDimensionKeys(set.dimensions);
    const fakeResults = set.questions
      .filter((q) => q.anchors.length > 0)
      .map((q) => ({ dimension: q.dimension, perAnchor: q.anchors.map(() => ({ finalRank: null, cosRank: null })) }));
    const allAnchors = fakeResults.reduce((n, r) => n + r.perAnchor.length, 0);
    expect(allAnchors).toBe(52);
    const retrievalTotal = computeSlices(fakeResults, 'all', { excludeDimensions: nonRecall })['总计'].n;
    expect(retrievalTotal).toBe(38);
    expect(allAnchors - retrievalTotal).toBe(14); // D6 8 + D7 6
  });
});

// BEV-378 A3 方案 4：语料指纹。用临时 sqlite 文件造最小语料（表结构对齐产品库），
// 验证按主题聚合的 model/条数/最大写入时间，以及主题不存在时显式抛错。
describe('loadCorpusFingerprint', () => {
  async function makeDb(dir) {
    const sqliteSpecifier = 'node:sqlite';
    const { DatabaseSync } = await import(/* @vite-ignore */ sqliteSpecifier);
    const dbPath = join(dir, 'fingerprint.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE topics (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE books (id TEXT PRIMARY KEY, topic_id TEXT NOT NULL, title TEXT);
      CREATE TABLE paragraph_chunks (id TEXT PRIMARY KEY, book_id TEXT NOT NULL);
      CREATE TABLE chunk_embeddings (
        chunk_id TEXT PRIMARY KEY, book_id TEXT NOT NULL, embedding BLOB,
        dim INTEGER, model TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO topics VALUES ('t1', '投资'), ('t2', '其他');
      INSERT INTO books VALUES ('b1', 't1', '书一'), ('b2', 't1', '书二'), ('b9', 't2', '别的主题的书');
      INSERT INTO paragraph_chunks VALUES ('c1', 'b1'), ('c2', 'b1'), ('c3', 'b2'), ('c9', 'b9');
      INSERT INTO chunk_embeddings (chunk_id, book_id, model, created_at) VALUES
        ('c1', 'b1', 'BAAI/bge-m3', 1783240545854),
        ('c2', 'b1', 'BAAI/bge-m3@ctx1', 1785503892841),
        ('c9', 'b9', 'other-model', 1799999999999);
    `);
    db.close();
    return dbPath;
  }

  it('按主题聚合 model / embedding 条数 / chunk 条数 / 最大写入时间（不串到别的主题）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-fp-'));
    try {
      const fp = await loadCorpusFingerprint(await makeDb(dir), '投资');
      expect(fp).toEqual({
        embeddingModels: ['BAAI/bge-m3', 'BAAI/bge-m3@ctx1'],
        embeddingCount: 2,
        chunkCount: 3,
        maxWriteTime: new Date(1785503892841).toISOString(),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('主题下无 embedding 时条数为 0、maxWriteTime 为 null；主题不存在抛错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-fp-'));
    try {
      const dbPath = await makeDb(dir);
      const sqliteSpecifier = 'node:sqlite';
      const { DatabaseSync } = await import(/* @vite-ignore */ sqliteSpecifier);
      const db = new DatabaseSync(dbPath);
      db.exec("DELETE FROM chunk_embeddings WHERE book_id IN ('b1', 'b2')");
      db.close();
      const fp = await loadCorpusFingerprint(dbPath, '投资');
      expect(fp).toEqual({ embeddingModels: [], embeddingCount: 0, chunkCount: 3, maxWriteTime: null });
      await expect(loadCorpusFingerprint(dbPath, '不存在的主题')).rejects.toThrow('找不到主题');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
