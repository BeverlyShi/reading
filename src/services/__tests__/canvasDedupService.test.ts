/**
 * canvasDedupService.test.ts — 节点去重引擎（BEV-200 / 去重② BEV-203-A）验收
 *
 * 两部分：
 *  1. 纯函数：normalizeLabel（规范化，不剥括号）/ recallKeywordCandidates（关键词召回）/ decideGate（闸门三档→动作）。
 *  2. 引擎编排 runDedupForNodes（DB 用 node:sqlite 真跑，judge 打桩免网络）：
 *     - 同名 + 判真重复 → 静默合并（调 202 mergeNodes）+ 写 auto_merged 建议；
 *     - 同名异义（判 different）→ 不静默错合；
 *     - 名字不全等但判重复（别名）→ 待确认建议、不合并；
 *     - 同一实体不同侧面（判 facet）→ 标记建议；
 *     - 无候选 → 不调模型、不产建议。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import { getDb } from '../db';
import { insertCluster, type CanvasCluster, type CanvasNode } from '../canvasService';
import {
  normalizeLabel, recallKeywordCandidates, decideGate, runDedupForNodes, runDedupForExistingProject,
  cosine, recallEmbedCandidates,
  type JudgeResult,
} from '../canvasDedupService';

// ── 纯函数 ─────────────────────────────────────────────────────────────────────

describe('normalizeLabel', () => {
  it('去首尾空格与标点', () => {
    expect(normalizeLabel('  多巴胺。 ')).toBe('多巴胺');
    expect(normalizeLabel('“多巴胺”，')).toBe('多巴胺');
  });
  it('英文大小写归一', () => {
    expect(normalizeLabel('Dopamine')).toBe(normalizeLabel('dopamine'));
  });
  it('全角转半角', () => {
    expect(normalizeLabel('ＤＡ')).toBe('da');
  });
  it('不剥括号注释：「多巴胺（神经递质）」≠「多巴胺」', () => {
    expect(normalizeLabel('多巴胺（神经递质）')).not.toBe(normalizeLabel('多巴胺'));
  });
});

const pnode = (id: string, label: string, batch: string, nodeType: 'concept' | 'content' = 'concept'): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId: batch, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, nodeType, birthBatchId: batch, mergeGroupId: null, mergeIsPrimary: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});

describe('recallKeywordCandidates', () => {
  const target = pnode('new1', '多巴胺', 'batchB');
  const pool = [
    pnode('a1', '多巴胺', 'batchA'),         // 同名 → 命中
    pnode('a2', '多巴胺与成瘾', 'batchA'),   // 包含 → 命中
    pnode('a3', '血清素', 'batchA'),         // 无关 → 不中
    pnode('b1', '多巴胺', 'batchB'),         // 同批 → 排除
    pnode('c1', '多巴胺', 'batchC', 'content'), // 内容节点 → 排除
    target,                                  // 自己 → 排除
  ];
  it('命中同名与包含、排除同批/内容/自己/无关', () => {
    const got = recallKeywordCandidates(target, pool).map(n => n.id).sort();
    expect(got).toEqual(['a1', 'a2']);
  });
});

describe('decideGate', () => {
  it('different → none；facet → mark', () => {
    expect(decideGate('different', '多巴胺', '血清素')).toBe('none');
    expect(decideGate('facet', '多巴胺', '多巴胺与动机')).toBe('mark');
  });
  it('duplicate 且规范化全等 → silent_merge', () => {
    expect(decideGate('duplicate', '多巴胺', '多巴胺。')).toBe('silent_merge');
  });
  it('duplicate 但名字不同（别名）→ confirm_merge', () => {
    expect(decideGate('duplicate', '多巴胺', '多巴胺（神经递质）')).toBe('confirm_merge');
  });
});

// ── 引擎编排 ────────────────────────────────────────────────────────────────────

const BOOK = 'book-dedup-1';
let seq = 0;
const mkCluster = (id: string): CanvasCluster => ({
  id, bookId: BOOK, projectId: null, sourceBookId: BOOK, sourceMessageId: `msg-${id}`, sourceQuote: null,
  title: null, clusterSource: 'ai', parentClusterId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});
const mkNode = (id: string, clusterId: string, label: string): CanvasNode => ({
  id, bookId: BOOK, projectId: null, clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});

/** 一批一卡的便捷 seed（cluster.id = 出生批次） */
async function seedBatch(clusterId: string, nodeId: string, label: string) {
  await insertCluster(mkCluster(clusterId), [mkNode(nodeId, clusterId, label)], []);
}

// ── 项目锚（主题镜头 BEV-207）seed：簇/节点锚 project，源书各异（模拟跨成员书提炼）────────────
const PROJ = 'proj-dedup-1';
const mkProjectCluster = (id: string, sourceBookId: string): CanvasCluster => ({
  id, bookId: null, projectId: PROJ, sourceBookId, sourceMessageId: `msg-${id}`, sourceQuote: null,
  title: null, clusterSource: 'ai', parentClusterId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});
const mkProjectNode = (id: string, clusterId: string, label: string): CanvasNode => ({
  id, bookId: null, projectId: PROJ, clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});
/** 一批一卡的项目锚 seed（sourceBookId 默认随 clusterId 变，便于演「跨来源书」）。 */
async function seedProjectBatch(clusterId: string, nodeId: string, label: string, sourceBookId = `book-${clusterId}`) {
  await insertCluster(mkProjectCluster(clusterId, sourceBookId), [mkProjectNode(nodeId, clusterId, label)], []);
}

async function rawNode(id: string) {
  const db = await getDb();
  const [row] = await db.select<Array<{ id: string; merge_group_id: string | null; merge_is_primary: number }>>(
    'SELECT id, merge_group_id, merge_is_primary FROM canvas_nodes WHERE id = ?', [id],
  );
  return row;
}
async function suggestions() {
  const db = await getDb();
  return db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_merge_suggestions ORDER BY created_at');
}

const judgeAs = (verdict: JudgeResult['verdict'], dupBlocks: number[] = []) =>
  async (): Promise<JudgeResult> => ({ verdict, dupBlocks });

beforeEach(async () => {
  const db = await getDb();
  await db.execute('DELETE FROM canvas_merge_suggestions');
  await db.execute('DELETE FROM canvas_edges');
  await db.execute('DELETE FROM canvas_nodes');
  await db.execute('DELETE FROM canvas_clusters');
});

describe('runDedupForNodes', () => {
  it('同名 + 判真重复 → 静默合并 + 写 auto_merged 建议', async () => {
    await seedBatch('cA', 'old', '多巴胺');
    await seedBatch('cB', 'new', '多巴胺');
    const out = await runDedupForNodes(['new'], { judge: judgeAs('duplicate', [0]) });

    expect(out).toMatchObject({ silentMerged: 1, pending: 0 });
    expect(out.autoMerges).toHaveLength(1);
    expect(out.autoMerges[0].label).toBe('多巴胺'); // 供撤销提示用
    const [oldN, newN] = [await rawNode('old'), await rawNode('new')];
    expect(oldN.merge_group_id).toBeTruthy();
    expect(newN.merge_group_id).toBe(oldN.merge_group_id); // 同组
    expect(oldN.merge_is_primary).toBe(1);                 // 主 = 先到的老卡
    expect(newN.merge_is_primary).toBe(0);

    const [s] = await suggestions();
    expect(s).toMatchObject({
      existing_node_id: 'old', new_node_id: 'new',
      verdict: 'duplicate', action: 'auto_merged', status: 'applied',
    });
    expect(s.merge_group_id).toBe(oldN.merge_group_id);
  });

  it('同名异义（判 different）→ 不静默错合、不产建议', async () => {
    await seedBatch('cA', 'old', '心智模型');
    await seedBatch('cB', 'new', '心智模型');
    const out = await runDedupForNodes(['new'], { judge: judgeAs('different') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 0 });
    expect((await rawNode('new')).merge_group_id).toBe(null);
    expect((await rawNode('old')).merge_group_id).toBe(null);
    expect(await suggestions()).toHaveLength(0);
  });

  it('名字不全等但判重复（别名）→ 待确认建议、不合并', async () => {
    await seedBatch('cA', 'old', '多巴胺');
    await seedBatch('cB', 'new', '多巴胺（神经递质）'); // 召回命中（包含），规范化不等 → 确认
    const out = await runDedupForNodes(['new'], { judge: judgeAs('duplicate') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 1 });
    expect((await rawNode('new')).merge_group_id).toBe(null); // 未合并
    const [s] = await suggestions();
    expect(s).toMatchObject({ action: 'confirm_merge', status: 'pending', verdict: 'duplicate' });
  });

  it('同一实体不同侧面（判 facet）→ 标记建议', async () => {
    await seedBatch('cA', 'old', '多巴胺');
    await seedBatch('cB', 'new', '多巴胺与动机'); // 召回命中（包含「多巴胺」）
    const out = await runDedupForNodes(['new'], { judge: judgeAs('facet') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 0, marked: 1 });
    expect((await rawNode('new')).merge_group_id).toBe(null);
    const [s] = await suggestions();
    expect(s).toMatchObject({ action: 'mark', status: 'pending', verdict: 'facet' });
  });

  it('无候选 → 不调模型、不产建议', async () => {
    await seedBatch('cA', 'old', '多巴胺');
    await seedBatch('cB', 'new', '血清素');
    const judge = vi.fn(judgeAs('duplicate'));
    const out = await runDedupForNodes(['new'], { judge });

    expect(judge).not.toHaveBeenCalled();
    expect(out).toMatchObject({ silentMerged: 0, pending: 0 });
    expect(await suggestions()).toHaveLength(0);
  });
});

describe('runDedupForNodes · 项目锚（主题镜头 BEV-207）', () => {
  it('项目锚同名 + 判 duplicate → 静默合并（引擎不再跳过 project 锚）', async () => {
    await seedProjectBatch('cA', 'old', 'SpaceX供应链', 'book-spacex');
    await seedProjectBatch('cB', 'new', 'SpaceX供应链', 'book-spacex');
    const out = await runDedupForNodes(['new'], { judge: judgeAs('duplicate', [0]) });

    expect(out).toMatchObject({ silentMerged: 1, pending: 0 });
    const [oldN, newN] = [await rawNode('old'), await rawNode('new')];
    expect(oldN.merge_group_id).toBeTruthy();
    expect(newN.merge_group_id).toBe(oldN.merge_group_id); // 同组
    expect(oldN.merge_is_primary).toBe(1);                 // 主 = 先到的老卡
    const [s] = await suggestions();
    expect(s).toMatchObject({
      existing_node_id: 'old', new_node_id: 'new', action: 'auto_merged', status: 'applied',
      project_id: PROJ, book_id: null, // 建议行落项目锚（满足 suggestions CHECK 约束）
    });
  });

  it('跨来源书、同项目：分属不同源书的同名卡能合（BEV-207 真实诉求）', async () => {
    await seedProjectBatch('cA', 'old', '可复用火箭', 'book-A'); // 来自 A 书
    await seedProjectBatch('cB', 'new', '可复用火箭', 'book-B'); // 来自 B 书
    const out = await runDedupForNodes(['new'], { judge: judgeAs('duplicate') });

    expect(out.silentMerged).toBe(1);
    expect((await rawNode('new')).merge_group_id).toBe((await rawNode('old')).merge_group_id);
  });

  it('项目锚同名异义（different）→ 不误合、不产建议', async () => {
    await seedProjectBatch('cA', 'old', '模型');
    await seedProjectBatch('cB', 'new', '模型');
    const out = await runDedupForNodes(['new'], { judge: judgeAs('different') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 0 });
    expect((await rawNode('new')).merge_group_id).toBe(null);
    expect(await suggestions()).toHaveLength(0);
  });

  it('项目锚别名（duplicate 但名字不全等）→ 待确认、不合并', async () => {
    await seedProjectBatch('cA', 'old', '多巴胺');
    await seedProjectBatch('cB', 'new', '多巴胺（神经递质）');
    const out = await runDedupForNodes(['new'], { judge: judgeAs('duplicate') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 1 });
    expect((await rawNode('new')).merge_group_id).toBe(null);
    const [s] = await suggestions();
    expect(s).toMatchObject({ action: 'confirm_merge', status: 'pending', verdict: 'duplicate', project_id: PROJ });
  });

  it('项目锚 facet（同实体不同侧面）→ 标记建议', async () => {
    await seedProjectBatch('cA', 'old', '多巴胺');
    await seedProjectBatch('cB', 'new', '多巴胺与动机');
    const out = await runDedupForNodes(['new'], { judge: judgeAs('facet') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 0, marked: 1 });
    const [s] = await suggestions();
    expect(s).toMatchObject({ action: 'mark', status: 'pending', verdict: 'facet', project_id: PROJ });
  });

  it('混批不串池：book 锚卡与 project 锚卡各自在本容器内合，绝不跨锚串', async () => {
    // 书容器与项目容器各有一张同名老卡「张量」
    await seedBatch('cBook', 'bookOld', '张量');                  // book 锚（BOOK）
    await seedProjectBatch('cProj', 'projOld', '张量', 'book-z'); // project 锚（PROJ）
    // 一次提炼同时产出 book 锚新卡 + project 锚新卡
    await insertCluster(mkCluster('cBookNew'), [mkNode('bookNew', 'cBookNew', '张量')], []);
    await insertCluster(mkProjectCluster('cProjNew', 'book-z'), [mkProjectNode('projNew', 'cProjNew', '张量')], []);

    const out = await runDedupForNodes(['bookNew', 'projNew'], { judge: judgeAs('duplicate') });

    expect(out.silentMerged).toBe(2);
    const [bn, bo, pn, po] = [
      await rawNode('bookNew'), await rawNode('bookOld'), await rawNode('projNew'), await rawNode('projOld'),
    ];
    expect(bn.merge_group_id).toBe(bo.merge_group_id);     // 书新卡 ↔ 书老卡
    expect(pn.merge_group_id).toBe(po.merge_group_id);     // 项目新卡 ↔ 项目老卡
    expect(bo.merge_group_id).not.toBe(po.merge_group_id); // 两容器各成一组，召回池不交叉
  });
});

// ── 向量召回（BEV-203-B 轻量版）──────────────────────────────────────────────────

describe('cosine', () => {
  it('同向=1、正交=0、维度不符=0', () => {
    expect(cosine([1, 2, 3], [1, 2, 3])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([1, 2], [1, 2, 3])).toBe(0);
  });
});

describe('recallEmbedCandidates', () => {
  it('召回相似、排除同批/内容/无向量/低于阈值', () => {
    const target = pnode('t', '多巴胺', 'bT');
    const pool = [
      pnode('hi', 'dopamine', 'bA'),                 // 相似 → 命中
      pnode('lo', '血清素', 'bA'),                    // 不相似 → 不中
      pnode('batch', '多巴胺', 'bT'),                 // 同批 → 排除
      pnode('content', 'dopamine', 'bC', 'content'),  // 内容 → 排除
      pnode('novec', 'dopamine', 'bA'),               // 无向量 → 排除
    ];
    const vecById = new Map<string, number[]>([
      ['t', [1, 0]], ['hi', [1, 0]], ['lo', [0, 1]], ['batch', [1, 0]], ['content', [1, 0]],
    ]);
    expect(recallEmbedCandidates(target, pool, vecById).map(n => n.id)).toEqual(['hi']);
  });
});

// 别名向量打桩：含「多巴胺/dopamine」→ 同向量；其余 → 正交
const embedAlias = async (texts: string[]): Promise<number[][]> =>
  texts.map(t => (/多巴胺|dopamine/i.test(t) ? [1, 0] : [0, 1]));

describe('runDedupForNodes · 向量召回', () => {
  it('抓到关键词漏掉的别名（dopamine ↔ 多巴胺）→ 待确认', async () => {
    await seedBatch('cA', 'old', '多巴胺');
    await seedBatch('cB', 'new', 'dopamine'); // 字面不沾边，关键词召回为空
    const out = await runDedupForNodes(['new'], { embed: embedAlias, judge: judgeAs('duplicate') });

    expect(out).toMatchObject({ silentMerged: 0, pending: 1 });
    const [s] = await suggestions();
    expect(s).toMatchObject({ existing_node_id: 'old', new_node_id: 'new', action: 'confirm_merge', verdict: 'duplicate' });
  });

  it('无向量（降级关键词）时别名漏网、不误报', async () => {
    await seedBatch('cA', 'old', '多巴胺');
    await seedBatch('cB', 'new', 'dopamine');
    const judge = vi.fn(judgeAs('duplicate'));
    const out = await runDedupForNodes(['new'], { embed: async () => [], judge });

    expect(judge).not.toHaveBeenCalled(); // 无候选 → 不调模型
    expect(out).toMatchObject({ silentMerged: 0, pending: 0 });
    expect(await suggestions()).toHaveLength(0);
  });
});

// ── 整理重复·存量回扫（BEV-222）──────────────────────────────────────────────────
const noEmbed = async (): Promise<number[][]> => []; // 关键词模式，避免向量噪声

describe('runDedupForExistingProject', () => {
  it('合并存量重复：3 张同名卡 → 合 2 处、同组、最早者为主', async () => {
    await seedProjectBatch('cA', 'nA', 'SpaceX供应链'); // 最早 → 主
    await seedProjectBatch('cB', 'nB', 'SpaceX供应链');
    await seedProjectBatch('cC', 'nC', 'SpaceX供应链'); // 最新
    const out = await runDedupForExistingProject(PROJ, { judge: judgeAs('duplicate'), embed: noEmbed });

    expect(out).toMatchObject({ silentMerged: 2, pending: 0 });
    const [a, b, c] = [await rawNode('nA'), await rawNode('nB'), await rawNode('nC')];
    expect(a.merge_is_primary).toBe(1);                 // 最早 nA 为主
    expect(a.merge_group_id).toBeTruthy();
    expect(b.merge_group_id).toBe(a.merge_group_id);
    expect(c.merge_group_id).toBe(a.merge_group_id);
  });

  it('幂等：连跑两次，第二次零合并、零建议、组不变', async () => {
    await seedProjectBatch('cA', 'nA', '可复用火箭');
    await seedProjectBatch('cB', 'nB', '可复用火箭');
    await runDedupForExistingProject(PROJ, { judge: judgeAs('duplicate'), embed: noEmbed });
    const g1 = (await rawNode('nA')).merge_group_id;

    const out2 = await runDedupForExistingProject(PROJ, { judge: judgeAs('duplicate'), embed: noEmbed });
    expect(out2).toMatchObject({ silentMerged: 0, pending: 0 });
    expect((await rawNode('nA')).merge_group_id).toBe(g1); // 组不变
  });

  it('混合：重复合并、无关卡不动', async () => {
    await seedProjectBatch('cA', 'nA', '多巴胺');
    await seedProjectBatch('cB', 'nB', '多巴胺');
    await seedProjectBatch('cZ', 'nZ', '血清素'); // 无重复
    const out = await runDedupForExistingProject(PROJ, { judge: judgeAs('duplicate'), embed: noEmbed });

    expect(out.silentMerged).toBe(1);
    expect((await rawNode('nB')).merge_group_id).toBe((await rawNode('nA')).merge_group_id);
    expect((await rawNode('nZ')).merge_group_id).toBe(null); // 无关卡不动
  });

  it('别名（名字不全等）→ 待确认，不静默合', async () => {
    await seedProjectBatch('cA', 'nA', '多巴胺');
    await seedProjectBatch('cB', 'nB', '多巴胺（神经递质）');
    const out = await runDedupForExistingProject(PROJ, { judge: judgeAs('duplicate'), embed: noEmbed });

    expect(out).toMatchObject({ silentMerged: 0, pending: 1 });
    expect((await rawNode('nB')).merge_group_id).toBe(null);
    const [s] = await suggestions();
    expect(s).toMatchObject({ action: 'confirm_merge', status: 'pending', project_id: PROJ });
  });

  it('不足两张 → 不调模型、全 0', async () => {
    await seedProjectBatch('cA', 'nA', '多巴胺');
    const judge = vi.fn(judgeAs('duplicate'));
    const out = await runDedupForExistingProject(PROJ, { judge, embed: noEmbed });

    expect(judge).not.toHaveBeenCalled();
    expect(out).toMatchObject({ silentMerged: 0, pending: 0 });
  });
});
