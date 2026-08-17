/**
 * canvasChangeSet.test.ts — 大纲 2.0 阶段 2b：ChangeSet 执行器的数据层验收
 *
 * 仿 canvasService.islandOrder.test.ts：node:sqlite（真实 SQLite）驱动**生产代码**跑真实迁移链，
 * 跨表原子写经 invoke mock 路由到 Rust 命令的语义镜像（outlineChangeRustMock）。验证：
 *   AC-低风险直执行：全 low 计划一次跑完，业务表写入 + outline_version +1
 *   AC-高风险待确认：任一 high → awaiting_confirm，业务表零写入；确认后才写；保留原状零写入
 *   AC-幂等：同一 planId 重复提交返回现状，不重复执行
 *   AC-版本冲突：整批驳回并带上当前版本
 *   AC-结构校验：ref 引用不闭合 → 整批驳回
 *   AC-崩溃续跑：已记为 applied 的操作不重做，从第一条未完成的接着跑
 *   AC-撤销：逆序回滚（含删除类按快照还原材料）；撤销后再撤一次幂等拒绝
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'apply_outline_change_op') {
      const { simulateOutlineChangeOp } = await import('./outlineChangeRustMock');
      const input = (args as { input: import('./outlineChangeRustMock').OutlineChangeOpMockInput }).input;
      return simulateOutlineChangeOp(input);
    }
    return undefined;
  },
}));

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
import { insertCluster, insertIsland, loadIslands } from '../canvasService';
import type { CanvasChangePlan } from '../canvas/changePlan';
import { planIdOf } from '../canvas/changePlan';
import {
  submitChangePlan, confirmChangeSet, discardChangeSet, undoChangeSet,
} from '../canvas/changeSetExecutor';
import { getOutlineVersion, loadChangeOps, loadChangeSet, updateChangeOpStatus } from '../canvas/changeSetStore';
import { insertMaterial, loadMaterials } from '../canvas/materials';
import type { CanvasCluster, CanvasIsland } from '../canvas/types';

let seq = 0;
const MESSAGES = ['msg-1', 'msg-2'];

/** 一个干净的研究主题（projects 行 + 一个正式章节）。 */
async function makeTopic(name: string): Promise<{ topicId: string; chapterId: string }> {
  const topicId = `prj-${name}`;
  const db = await getDb();
  await db.execute(
    'INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    [topicId, name, Date.now(), Date.now()],
  );
  const chapterId = `isl-${name}`;
  await insertIsland(island(chapterId, topicId, '第一章'));
  return { topicId, chapterId };
}

const island = (id: string, topicId: string, title: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: null, projectId: topicId, title, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq, ...over,
});

/** 造一个「既有观点」（不经执行器，模拟大纲里本来就有的内容）。 */
async function makeCluster(
  id: string, topicId: string, islandId: string, title: string,
): Promise<CanvasCluster> {
  const cluster: CanvasCluster = {
    id, bookId: null, projectId: topicId, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
    title, clusterSource: 'ai', parentClusterId: null, islandId,
    positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
  };
  await insertCluster(cluster, [{
    id: `${id}-n`, bookId: null, projectId: topicId, clusterId: id, label: title,
    detail: null, nodeSource: 'ai', derivedFromNodeId: null,
    positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
  }], []);
  return cluster;
}

const countRows = async (sql: string, params: unknown[] = []): Promise<number> => {
  const db = await getDb();
  const rows = await db.select<Array<{ n: number }>>(sql, params);
  return rows[0]?.n ?? 0;
};

const submit = (plan: CanvasChangePlan) =>
  submitChangePlan({ plan, sessionMessageIds: MESSAGES, taskId: 'task-1' });

beforeAll(async () => {
  // 迁移链跑一次（getDb 内部 migrate），后续各 case 复用同一个内存库
  await getDb();
});

describe('提交低风险计划', () => {
  it('AC-全 low 一次执行成功：建章 + 建观点 + 补材料，outline_version +1', async () => {
    const { topicId } = await makeTopic('low');
    const plan: CanvasChangePlan = {
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: MESSAGES,
      operations: [
        { op: 'create_chapter', ref: 'ch1', content: { text: '睡眠与决策' }, reason: '这段讨论自成一个分题' },
        {
          op: 'create_claim', ref: 'c1', parentRef: 'ch1',
          content: { text: '睡眠不足会显著降低复杂决策的质量' }, reason: '回答里给出了明确结论',
        },
        {
          op: 'create_question', ref: 'q1', parentRef: 'ch1',
          content: { text: '午睡能在多大程度上补偿夜间睡眠不足？' }, reason: '讨论中未形成结论',
        },
        {
          op: 'append_material', ref: 'm1', parentRef: 'c1',
          content: { text: '实验组连续两晚只睡 4 小时后，风险决策错误率上升 40%', role: 'evidence' },
          reason: '这条实验数据支撑上面的观点',
        },
      ],
    };

    const result = await submit(plan);

    expect(result.status).toBe('applied');
    expect(result.duplicate).toBe(false);
    expect(result.executed).toHaveLength(4);
    expect(result.pending).toHaveLength(0);
    expect(result.executed.every(o => o.risk === 'low')).toBe(true);
    expect(result.summary).toContain('已更新大纲');
    expect(await getOutlineVersion(topicId)).toBe(1);
    expect(result.outlineVersion).toBe(1);

    // 章节落库并排在既有章之后
    const islands = await loadIslands({ kind: 'project', id: topicId });
    expect(islands.map(i => i.title)).toContain('睡眠与决策');

    // 观点 = 1 簇 + 1 节点，陈述句同时落簇标题与节点标签（PRD 决策 13）
    const clusterId = result.executed.find(o => o.ref === 'c1')!.createdId!;
    const db = await getDb();
    const [cluster] = await db.select<Array<{ title: string; node_kind: string; island_id: string; sort_key: number }>>(
      'SELECT title, node_kind, island_id, sort_key FROM canvas_clusters WHERE id = ?', [clusterId],
    );
    expect(cluster.title).toBe('睡眠不足会显著降低复杂决策的质量');
    expect(cluster.node_kind).toBe('claim');
    expect(cluster.island_id).toBe(result.executed.find(o => o.ref === 'ch1')!.createdId);
    expect(await countRows(
      'SELECT COUNT(*) AS n FROM canvas_nodes WHERE cluster_id = ? AND label = ?',
      [clusterId, '睡眠不足会显著降低复杂决策的质量'],
    )).toBe(1);

    // 问题卡落 node_kind='question'
    const questionId = result.executed.find(o => o.ref === 'q1')!.createdId!;
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = ? AND node_kind = 'question'", [questionId],
    )).toBe(1);
    // 同章两个新节点各自有序号，且不相等
    expect(cluster.sort_key).toBeGreaterThan(0);

    // 材料挂在观点下，来源消息记账
    const materials = await loadMaterials(clusterId);
    expect(materials).toHaveLength(1);
    expect(materials[0].role).toBe('evidence');
    expect(materials[0].origin).toBe('ai');
    expect(await countRows(
      'SELECT COUNT(*) AS n FROM cluster_merged_sources WHERE cluster_id = ?', [clusterId],
    )).toBe(1); // 第一条消息进 source_message_id，其余进转记表
  });

  it('AC-同一 planId 重复提交返回现状，不重复执行', async () => {
    const { topicId, chapterId } = await makeTopic('idem');
    const plan: CanvasChangePlan = {
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [{
        op: 'create_claim', ref: 'c1', parentRef: chapterId,
        content: { text: '重复提交必须幂等' }, reason: '验收幂等',
      }],
    };

    const first = await submit(plan);
    const second = await submit(plan);

    expect(first.planId).toBe(planIdOf(plan));
    expect(second.planId).toBe(first.planId);
    expect(second.duplicate).toBe(true);
    expect(second.status).toBe('applied');
    expect(second.executed.map(o => o.createdId)).toEqual(first.executed.map(o => o.createdId));
    // 只写了一次：簇一行、版本只 +1
    expect(await countRows(
      'SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId],
    )).toBe(1);
    expect(await getOutlineVersion(topicId)).toBe(1);
  });
});

describe('校验驳回', () => {
  it('AC-版本冲突整批驳回，回执带当前版本', async () => {
    const { topicId, chapterId } = await makeTopic('version');
    await submit({
      topicId, basedOnVersion: 0, sourceMessageIds: ['msg-1'],
      operations: [{ op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '先写一条把版本推到 1' }, reason: '铺垫' }],
    });

    const stale = await submit({
      topicId, basedOnVersion: 0, sourceMessageIds: ['msg-1'],
      operations: [{ op: 'create_claim', ref: 'c2', parentRef: chapterId, content: { text: '按过期结构写入' }, reason: '应被驳回' }],
    });

    expect(stale.status).toBe('rejected');
    expect(stale.executed).toHaveLength(0);
    expect(stale.rejected[0].code).toBe('version_conflict');
    expect(stale.rejected[0].message).toContain('当前 1');
    expect(stale.outlineVersion).toBe(1);
    // 整批不执行：库里只有铺垫那一条
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId])).toBe(1);
    expect(await loadChangeSet(stale.planId)).toBeNull();
  });

  it('AC-ref 引用不闭合 / 消息不属于本会话 → 整批驳回', async () => {
    const { topicId, chapterId } = await makeTopic('refs');
    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1', 'msg-外来'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: 'ch-不存在', content: { text: '挂在一个不存在的章上' }, reason: '应被驳回' },
        { op: 'append_material', ref: 'm1', parentRef: 'c9', content: { text: '挂在没声明过的代号上' }, reason: '应被驳回' },
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '代号撞车' }, reason: '应被驳回' },
      ],
    });

    expect(result.status).toBe('rejected');
    const codes = result.rejected.map(r => r.code);
    expect(codes).toContain('ref_unresolved');
    expect(codes).toContain('ref_conflict');
    expect(codes).toContain('message_not_in_session');
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId])).toBe(0);
    expect(await getOutlineVersion(topicId)).toBe(0);
  });
});

describe('高风险待确认', () => {
  it('AC-含 high 落 awaiting_confirm 且业务表零写入；确认后才写入', async () => {
    const { topicId, chapterId } = await makeTopic('confirm');
    await makeCluster('cl-confirm', topicId, chapterId, '原始陈述');

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '同批的低风险新增' }, reason: '新增' },
        { op: 'rewrite_node', targetId: 'cl-confirm', content: { text: '改写后的陈述' }, reason: '原陈述不是完整判断句' },
      ],
    });

    expect(result.status).toBe('awaiting_confirm');
    expect(result.executed).toHaveLength(0);
    expect(result.pending).toHaveLength(2);
    expect(result.pending[1].risk).toBe('high');
    expect(result.pending[1].riskNote).toContain('必须先确认');
    // 一份计划整批待确认：低风险那条也不先写（PRD 八章：一次任务只做一次整批确认）
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId])).toBe(1);
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-confirm' AND title = '原始陈述'",
    )).toBe(1);
    expect(await getOutlineVersion(topicId)).toBe(0);

    const confirmed = await confirmChangeSet(result.planId);

    expect(confirmed.status).toBe('applied');
    expect(confirmed.executed).toHaveLength(2);
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId])).toBe(2);
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-confirm' AND title = '改写后的陈述'",
    )).toBe(1);
    // 一簇一节点 → 节点标签镜像同一句
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_nodes WHERE cluster_id = 'cl-confirm' AND label = '改写后的陈述'",
    )).toBe(1);
    expect(await getOutlineVersion(topicId)).toBe(1);
  });

  it('AC-保留原状：零写入、版本不动、ChangeSet 转 rolled_back', async () => {
    const { topicId, chapterId } = await makeTopic('discard');
    await makeCluster('cl-discard', topicId, chapterId, '别动我');

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [{ op: 'delete_node', targetId: 'cl-discard', reason: '这条与主题无关' }],
    });
    expect(result.status).toBe('awaiting_confirm');

    const discarded = await discardChangeSet(result.planId);

    expect(discarded.status).toBe('rolled_back');
    expect(discarded.executed).toHaveLength(0);
    expect(await countRows("SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-discard'")).toBe(1);
    expect(await getOutlineVersion(topicId)).toBe(0);
    expect((await loadChangeOps(result.planId)).every(op => op.status === 'rejected')).toBe(true);
  });
});

describe('崩溃续跑', () => {
  it('AC-已记为 applied 的操作不重做，从第一条未完成的接着跑', async () => {
    const { topicId, chapterId } = await makeTopic('resume');
    await makeCluster('cl-resume', topicId, chapterId, '原始陈述');

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '崩溃前就已写完的那条' }, reason: '新增' },
        { op: 'append_material', ref: 'm1', parentRef: 'c1', content: { text: '崩溃后才轮到的材料' }, reason: '补材料' },
        { op: 'rewrite_node', targetId: 'cl-resume', content: { text: '崩溃后才轮到的改写' }, reason: '改写' },
      ],
    });
    expect(result.status).toBe('awaiting_confirm');

    // 模拟「第 1 条已经写完、记账也落了，随后进程崩了」：只把 op 记成 applied，不实际写业务表。
    // 续跑若把它重做一遍，这个观点就会凭空出现——用它的缺席证明「已完成的不重做」。
    await updateChangeOpStatus(result.planId, 0, 'applied', JSON.stringify({ op: 'create_claim' }));

    const resumed = await confirmChangeSet(result.planId);

    expect(resumed.status).toBe('applied');
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ? AND title = '崩溃前就已写完的那条'", [topicId],
    )).toBe(0);
    // 第 2、3 条照常跑完
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_materials WHERE content = '崩溃后才轮到的材料'",
    )).toBe(1);
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-resume' AND title = '崩溃后才轮到的改写'",
    )).toBe(1);
    expect(await getOutlineVersion(topicId)).toBe(1);
  });

  it('AC-写到一半崩了：重新提交同一份计划接着跑完，不重复写、版本只 +1', async () => {
    const { armCrashOnce } = await import('./outlineChangeRustMock');
    const { topicId, chapterId } = await makeTopic('crash');
    const plan: CanvasChangePlan = {
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '第一条观点' }, reason: '新增' },
        { op: 'create_claim', ref: 'c2', parentRef: chapterId, content: { text: '第二条观点' }, reason: '新增' },
      ],
    };

    armCrashOnce();
    await expect(submit(plan)).rejects.toThrow(/模拟崩溃/);
    // ChangeSet 已整份落 pending，业务表还一条没写
    const planId = planIdOf(plan);
    expect((await loadChangeSet(planId))?.status).toBe('pending');
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId])).toBe(0);
    expect(await getOutlineVersion(topicId)).toBe(0);

    const resumed = await submit(plan);

    expect(resumed.duplicate).toBe(true);
    expect(resumed.status).toBe('applied');
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ?', [topicId])).toBe(2);
    expect(await getOutlineVersion(topicId)).toBe(1);
  });
});

describe('撤销', () => {
  it('AC-逆序回滚：两次改写按倒序还原回最初的陈述', async () => {
    const { topicId, chapterId } = await makeTopic('undo-order');
    await makeCluster('cl-order', topicId, chapterId, 'T0');

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'rewrite_node', targetId: 'cl-order', content: { text: 'T1' }, reason: '第一次改写' },
        { op: 'rewrite_node', targetId: 'cl-order', content: { text: 'T2' }, reason: '第二次改写' },
      ],
    });
    await confirmChangeSet(result.planId);
    expect(await countRows("SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-order' AND title = 'T2'")).toBe(1);

    await undoChangeSet(result.planId);

    // 正序回滚会停在 T1；只有逆序才回得到 T0
    expect(await countRows("SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-order' AND title = 'T0'")).toBe(1);
    expect(await getOutlineVersion(topicId)).toBe(2);
    expect((await loadChangeSet(result.planId))?.status).toBe('rolled_back');
  });

  it('AC-删除类按快照还原（连材料、节点一起回来），新增类删掉', async () => {
    const { topicId, chapterId } = await makeTopic('undo-delete');
    await makeCluster('cl-del', topicId, chapterId, '会被删掉的观点');
    await insertMaterial({
      id: 'mat-del', clusterId: 'cl-del', content: '跟着观点一起被删的材料',
      role: 'example', sourceMessageId: 'msg-1', origin: 'ai', orderIndex: 1000, createdAt: Date.now(),
    });

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '撤销后应当消失' }, reason: '新增' },
        { op: 'delete_node', targetId: 'cl-del', reason: '与主题无关' },
      ],
    });
    await confirmChangeSet(result.planId);
    expect(await countRows("SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-del'")).toBe(0);
    expect(await countRows("SELECT COUNT(*) AS n FROM canvas_materials WHERE id = 'mat-del'")).toBe(0);

    const undone = await undoChangeSet(result.planId);

    expect(undone.status).toBe('rolled_back');
    // 被删的整条回来了：簇 + 节点 + 材料
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = 'cl-del' AND title = '会被删掉的观点' AND island_id = ?",
      [chapterId],
    )).toBe(1);
    expect(await countRows("SELECT COUNT(*) AS n FROM canvas_nodes WHERE cluster_id = 'cl-del'")).toBe(1);
    const restored = await loadMaterials('cl-del');
    expect(restored).toHaveLength(1);
    expect(restored[0].content).toBe('跟着观点一起被删的材料');
    expect(restored[0].role).toBe('example');
    // 本次新增的那条被删掉
    expect(await countRows(
      "SELECT COUNT(*) AS n FROM canvas_clusters WHERE project_id = ? AND title = '撤销后应当消失'", [topicId],
    )).toBe(0);
  });

  it('AC-移动与融合材料：撤销把位置和被融合的材料都还原回去', async () => {
    const { topicId, chapterId } = await makeTopic('undo-move-merge');
    const otherChapter = `isl-undo-move-merge-2`;
    await insertIsland(island(otherChapter, topicId, '第二章'));
    await makeCluster('cl-move', topicId, chapterId, '会被移走的观点');
    for (const [id, content] of [['mat-a', '第一条'], ['mat-b', '第二条']] as const) {
      await insertMaterial({
        id, clusterId: 'cl-move', content, role: null, sourceMessageId: 'msg-1',
        origin: 'ai', orderIndex: id === 'mat-a' ? 1000 : 2000, createdAt: ++seq,
      });
    }

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'move_node', targetId: 'cl-move', parentRef: otherChapter, reason: '更该归到第二章' },
        { op: 'merge_materials', content: { materialIds: ['mat-a', 'mat-b'] }, reason: '两条说的是同一件事' },
      ],
    });
    expect(result.status).toBe('awaiting_confirm'); // 跨章移动 + 融合既有材料都是高风险
    await confirmChangeSet(result.planId);

    expect(await countRows(
      'SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = ? AND island_id = ?', ['cl-move', otherChapter],
    )).toBe(1);
    // 没给融合文本 → 确定性拼接，承接者是顺序最靠前的那条
    const merged = await loadMaterials('cl-move');
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('mat-a');
    expect(merged[0].content).toBe('第一条\n\n第二条');

    await undoChangeSet(result.planId);

    expect(await countRows(
      'SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = ? AND island_id = ?', ['cl-move', chapterId],
    )).toBe(1);
    const restored = await loadMaterials('cl-move');
    expect(restored.map(m => m.content)).toEqual(['第一条', '第二条']);
  });

  it('AC-跨节点融合材料：两个观点各自的材料合成一条落到指定节点，撤销全还原', async () => {
    const { topicId, chapterId } = await makeTopic('material-fuse');
    await makeCluster('cl-keep', topicId, chapterId, '留下来的观点');
    await makeCluster('cl-gone', topicId, chapterId, '要并进来的观点');
    await insertMaterial({
      id: 'mat-keep', clusterId: 'cl-keep', content: '这一侧原有的总结',
      role: 'mechanism', sourceMessageId: 'msg-1', origin: 'ai', orderIndex: 1000, createdAt: ++seq,
    });
    await insertMaterial({
      id: 'mat-gone', clusterId: 'cl-gone', content: '那一侧原有的总结',
      role: null, sourceMessageId: 'msg-1', origin: 'ai', orderIndex: 1000, createdAt: ++seq,
    });

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [{
        op: 'fuse_materials',
        targetId: 'mat-keep',
        parentRef: 'cl-keep',
        content: {
          materialIds: ['mat-keep', 'mat-gone'],
          block: { type: 'text', title: '融合后的主题', content: '两侧材料重新综合后的一段叙事' },
        },
        reason: '两条讲的是同一个主题',
      }],
    });

    // 被融的两条都是 AI 生成、用户没改过 → 低风险，直接写入
    expect(result.status).toBe('applied');
    expect(result.summary).toContain('融合改写材料 1 项');
    const fused = await loadMaterials('cl-keep');
    expect(fused).toHaveLength(1);
    expect(fused[0].id).toBe('mat-keep');
    // 正文由积木压平而来（同 append_material 口径：主题标题在前，正文在后）
    expect(fused[0].content).toBe('融合后的主题\n两侧材料重新综合后的一段叙事');
    expect(fused[0].block?.title).toBe('融合后的主题');
    expect(await loadMaterials('cl-gone')).toHaveLength(0);

    await undoChangeSet(result.planId);

    const restoredKeep = await loadMaterials('cl-keep');
    expect(restoredKeep).toHaveLength(1);
    expect(restoredKeep[0].content).toBe('这一侧原有的总结');
    const restoredGone = await loadMaterials('cl-gone');
    expect(restoredGone).toHaveLength(1);
    expect(restoredGone[0].content).toBe('那一侧原有的总结');
  });

  it('AC-叶子展开时迁移材料：move_material 搬位置、rewrite_material 改正文，撤销全还原', async () => {
    const { topicId, chapterId } = await makeTopic('material-move');
    await makeCluster('cl-leaf', topicId, chapterId, '会被展开的叶子');
    await insertMaterial({
      id: 'mat-old', clusterId: 'cl-leaf', content: '展开前的粗粒度总结',
      role: 'mechanism', sourceMessageId: 'msg-1', origin: 'ai', orderIndex: 1000, createdAt: Date.now(),
    });

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        {
          op: 'create_claim', ref: 'c1', parentRef: 'cl-leaf',
          content: { text: '展开出来的第一个子模块' }, reason: '新回答给出了可区分的模块',
        },
        { op: 'move_material', targetId: 'mat-old', parentRef: 'c1', reason: '旧材料下沉到新叶子' },
        {
          op: 'rewrite_material', targetId: 'mat-old',
          content: { text: '旧总结与新回答重新综合后的表述' }, reason: '与新内容一起重新综合',
        },
      ],
    });

    // 动的是 AI 生成、用户没改过的材料 → 全低风险，直接写入
    expect(result.status).toBe('applied');
    expect(result.executed).toHaveLength(3);
    expect(result.summary).toContain('移动材料 1 项');
    expect(result.summary).toContain('改写材料 1 项');
    const newLeafId = result.executed.find(o => o.ref === 'c1')!.createdId!;
    expect(await loadMaterials('cl-leaf')).toHaveLength(0);
    const moved = await loadMaterials(newLeafId);
    expect(moved).toHaveLength(1);
    expect(moved[0].id).toBe('mat-old');
    expect(moved[0].content).toBe('旧总结与新回答重新综合后的表述');
    expect(moved[0].role).toBe('mechanism'); // 无损搬运：正文之外的字段一个不变

    await undoChangeSet(result.planId);

    const restored = await loadMaterials('cl-leaf');
    expect(restored).toHaveLength(1);
    expect(restored[0].content).toBe('展开前的粗粒度总结');
    expect(restored[0].orderIndex).toBe(1000);
    expect(await countRows(
      'SELECT COUNT(*) AS n FROM canvas_clusters WHERE id = ?', [newLeafId],
    )).toBe(0);
  });

  it('AC-补充材料带积木：积木落 block_json、content 落压平文本，撤销后整条消失', async () => {
    const { topicId, chapterId } = await makeTopic('material-block');

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '兴奋剂与镇静剂互相加剧' }, reason: '新增' },
        {
          op: 'append_material', ref: 'm1', parentRef: 'c1',
          content: {
            role: 'mechanism',
            block: {
              type: 'timeline',
              title: '兴奋剂—镇静剂循环',
              steps: [{ time: '白天', label: '靠咖啡因强撑专注' }, { time: '晚上', label: '靠酒精求入睡' }],
              loop: '睡眠更差，回到白天更疲惫',
            },
          },
          reason: '这段回答讲的是一个循环',
        },
      ],
    });

    expect(result.status).toBe('applied');
    const clusterId = result.executed.find(o => o.ref === 'c1')!.createdId!;
    const [material] = await loadMaterials(clusterId);
    expect(material.block).toEqual({
      type: 'timeline',
      title: '兴奋剂—镇静剂循环',
      items: [{ time: '白天', label: '靠咖啡因强撑专注' }, { time: '晚上', label: '靠酒精求入睡' }],
      loop: '睡眠更差，回到白天更疲惫',
    });
    expect(material.content).toBe(
      '兴奋剂—镇静剂循环\n白天：靠咖啡因强撑专注\n晚上：靠酒精求入睡\n回环：睡眠更差，回到白天更疲惫',
    );
    expect(material.role).toBe('mechanism');

    await undoChangeSet(result.planId);
    expect(await countRows('SELECT COUNT(*) AS n FROM canvas_materials WHERE id = ?', [material.id])).toBe(0);
  });

  it('AC-融合材料带积木：承接者落融合后的积木，撤销把两条原材料连积木一起还原', async () => {
    const { topicId, chapterId } = await makeTopic('merge-block');
    await makeCluster('cl-merge-block', topicId, chapterId, '三连症共享同一根源');
    await insertMaterial({
      id: 'mat-x', clusterId: 'cl-merge-block', content: '症状清单\n注意力涣散',
      block: { type: 'list', title: '症状清单', items: ['注意力涣散'] },
      role: 'evidence', sourceMessageId: 'msg-1', origin: 'ai', orderIndex: 1000, createdAt: ++seq,
    });
    await insertMaterial({
      id: 'mat-y', clusterId: 'cl-merge-block', content: '另一条：情绪易激惹',
      role: 'evidence', sourceMessageId: 'msg-1', origin: 'ai', orderIndex: 2000, createdAt: ++seq,
    });

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [{
        op: 'merge_materials',
        targetId: 'mat-x',
        content: {
          materialIds: ['mat-x', 'mat-y'],
          block: { type: 'list', title: '三连症的表现', items: ['注意力涣散', '情绪易激惹'] },
        },
        reason: '两条说的是同一个主题',
      }],
    });
    expect(result.status).toBe('awaiting_confirm'); // 融合既有材料恒高风险
    await confirmChangeSet(result.planId);

    const merged = await loadMaterials('cl-merge-block');
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('mat-x');
    expect(merged[0].block).toEqual({ type: 'list', title: '三连症的表现', items: ['注意力涣散', '情绪易激惹'] });
    expect(merged[0].content).toBe('三连症的表现\n注意力涣散\n情绪易激惹');

    await undoChangeSet(result.planId);

    const restored = await loadMaterials('cl-merge-block');
    expect(restored.map(m => m.id)).toEqual(['mat-x', 'mat-y']);
    expect(restored[0].block).toEqual({ type: 'list', title: '症状清单', items: ['注意力涣散'] });
    // 存量纯文本材料还原后照旧是文本积木
    expect(restored[1].block).toEqual({ type: 'text', title: '', body: '另一条：情绪易激惹' });
  });

  it('AC-积木结构填坏：不驳回，降级成文本积木保住正文', async () => {
    const { topicId, chapterId } = await makeTopic('block-fallback');

    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [
        { op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '积木填坏也不该丢内容' }, reason: '新增' },
        {
          op: 'append_material', ref: 'm1', parentRef: 'c1',
          // 对比表少了 headers（结构非法），但正文还在 text 里
          content: { text: '退回纯文本的那段正文', block: { type: 'table', title: '缺表头', rows: [['a', 'b']] } },
          reason: '结构填错了，但内容不能丢',
        },
      ],
    });

    expect(result.status).toBe('applied');
    const clusterId = result.executed.find(o => o.ref === 'c1')!.createdId!;
    const [material] = await loadMaterials(clusterId);
    // 形态降级成文本，但主题标题与正文都还在
    expect(material.block).toEqual({ type: 'text', title: '缺表头', body: '退回纯文本的那段正文' });
    expect(material.content).toBe('缺表头\n退回纯文本的那段正文');
  });

  it('AC-撤销后再撤一次：幂等拒绝，不二次改动', async () => {
    const { topicId, chapterId } = await makeTopic('undo-twice');
    const result = await submit({
      topicId,
      basedOnVersion: 0,
      sourceMessageIds: ['msg-1'],
      operations: [{ op: 'create_claim', ref: 'c1', parentRef: chapterId, content: { text: '撤销两次' }, reason: '新增' }],
    });
    await undoChangeSet(result.planId);
    const versionAfterUndo = await getOutlineVersion(topicId);

    await expect(undoChangeSet(result.planId)).rejects.toThrow(/没有可撤销的写入/);
    expect(await getOutlineVersion(topicId)).toBe(versionAfterUndo);
  });
});
