/**
 * canvas/changePlanRisk.ts — 风险重算（大纲 2.0 · 阶段 2b，规则见 PRD 4.4 / 12.6）
 *
 * 系统**不信任 Agent 自报的风险**（协议里根本不设该字段），一律按操作类型、影响对象和当前
 * 数据库状态重算。输入只有两样：规范化后的计划 + 大纲现状快照（含 `user_edited` /
 * `node_source` / `detail.origin` 这些现成的用户痕迹信号）。纯函数、零 IO。
 *
 * 规则落地：
 *   恒低风险  新建章节 / 观点 / 问题 / 材料、新增语义关系与轻量引用、调整章节顺序
 *   恒高风险  删除既有内容、融合既有材料、改写既有陈述、观点与问题转换
 *   条件判定  改章节标题（用户手改过的标题 → 高）、移动与调序（跨章节 → 高；
 *             同章节内且本次结构影响面 ≤2 个既有节点 → 低，≥3 → 高）
 *   影响面    移动父节点时其全部后代计入（4.4 末句）
 *
 * 任一条高风险 → 整份计划转待确认（PRD 八章：一次任务只做一次整批确认，不逐个弹窗）。
 */

import { OP_LABEL_CN, type CanvasChangePlan, type CanvasChangePlanOperation } from './changePlan';
import type { OutlineSnapshot } from './changeSetStore';
import { descendantClusterIds, type ChangeRefKind } from './changePlanValidate';
import type { CanvasChangeRisk, CanvasCluster } from './types';

/** 单条操作的风险裁定。 */
export interface OpRiskVerdict {
  seq: number;
  risk: CanvasChangeRisk;
  /** 中文判定依据（预览卡的「风险说明」直接用这句）。 */
  note: string;
}

export interface PlanRiskVerdict {
  /** 与 plan.operations 一一对应、同序。 */
  ops: OpRiskVerdict[];
  /** 任一 high 即 high —— 整份计划的去向由它决定。 */
  overall: CanvasChangeRisk;
  /** 本次被结构性改动的既有节点（含被移动父节点的全部后代）。 */
  impactedNodeIds: string[];
}

/** 「一次改变三个及以上既有观点或问题的结构」的门槛（PRD 4.4）。 */
const STRUCTURE_IMPACT_LIMIT = 2;

/** 结构类操作：动的是既有节点的位置、归属或存在与否。 */
const STRUCTURAL_OPS = new Set(['move_node', 'move_to_inbox', 'reorder_node', 'delete_node']);

/** 一个簇所属的章（子簇随父簇所属岛，故沿 parent 链找到顶层簇再取 island_id）。 */
function chapterOfCluster(clusters: Map<string, CanvasCluster>, clusterId: string): string | null {
  let cur = clusters.get(clusterId);
  const seen = new Set<string>();
  while (cur && cur.parentClusterId && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = clusters.get(cur.parentClusterId);
    if (!parent) break;
    cur = parent;
  }
  return cur?.islandId ?? null;
}

/**
 * 重算一份计划的逐条风险。
 * @param refKinds 校验器产出的「ref → 新建对象类型」，用来分辨挂载点是不是本次新建的章节。
 */
export function recomputePlanRisk(
  plan: CanvasChangePlan,
  snapshot: OutlineSnapshot,
  refKinds: Map<string, ChangeRefKind>,
): PlanRiskVerdict {
  const clusterById = new Map(snapshot.clusters.map(c => [c.id, c]));
  const islandById = new Map(snapshot.islands.map(i => [i.id, i]));

  // 1) 先摊影响面：结构类操作的既有目标 + 被移动父节点的全部后代
  const impacted = new Set<string>();
  for (const operation of plan.operations) {
    if (!STRUCTURAL_OPS.has(operation.op) || !operation.targetId) continue;
    if (!clusterById.has(operation.targetId)) continue;
    impacted.add(operation.targetId);
    for (const id of descendantClusterIds(snapshot.clusters, operation.targetId)) impacted.add(id);
  }
  const overLimit = impacted.size > STRUCTURE_IMPACT_LIMIT;

  const ops = plan.operations.map((operation, seq): OpRiskVerdict => {
    const verdict = riskOf(operation, { clusterById, islandById, snapshot, refKinds, overLimit, impacted });
    return { seq, ...verdict };
  });

  return {
    ops,
    overall: ops.some(o => o.risk === 'high') ? 'high' : 'low',
    impactedNodeIds: [...impacted],
  };
}

interface RiskContext {
  clusterById: Map<string, CanvasCluster>;
  islandById: Map<string, OutlineSnapshot['islands'][number]>;
  snapshot: OutlineSnapshot;
  refKinds: Map<string, ChangeRefKind>;
  overLimit: boolean;
  impacted: Set<string>;
}

function riskOf(
  operation: CanvasChangePlanOperation, ctx: RiskContext,
): { risk: CanvasChangeRisk; note: string } {
  const label = OP_LABEL_CN[operation.op] ?? operation.op;
  const structureNote = `本次结构改动涉及 ${ctx.impacted.size} 个既有节点（含被移动节点的后代），超过 ${STRUCTURE_IMPACT_LIMIT} 个`;

  switch (operation.op) {
    // ── 恒低：新增内容与本次新生成内容的组织（4.4 默认直接执行）────────────────
    case 'create_chapter':
    case 'create_claim':
    case 'create_question':
    case 'append_material':
    case 'create_relationship':
    case 'create_reference':
      return { risk: 'low', note: `${label}只新增内容，不改动既有观点与问题。` };
    case 'reorder_chapter':
      return { risk: 'low', note: '调整章节顺序不改变章节内容与归属。' };

    // ── 恒高：删除 / 合并 / 语义改写 / 形态转换（4.4 必须事前确认）─────────────
    case 'delete_node':
      return { risk: 'high', note: '删除既有内容必须先确认。' };
    case 'merge_materials':
      return { risk: 'high', note: '融合既有材料会改写用户已有内容，必须先确认。' };
    case 'rewrite_node':
      return { risk: 'high', note: '改写既有观点 / 问题的陈述会改变它的核心语义，必须先确认。' };
    case 'convert_node_kind':
      return { risk: 'high', note: '在观点与问题之间转换会改变节点性质，必须先确认。' };

    // ── 条件：动材料看这条材料是不是用户的（8/16 规则第十一步）─────────────────
    // 跨节点融合同判据，只是要看**全部**被融合的材料：其中任何一条带用户痕迹就得先确认。
    // 不跟 merge_materials 那条恒高走——融合是提炼纪律要求的常规动作，一条就把整份计划
    // 卡成待确认，等于让「按纪律融合」比「偷懒新增一条」代价更大。
    case 'fuse_materials': {
      const ids = operation.content?.materialIds ?? [];
      const involved = ctx.snapshot.materials.filter(m => ids.includes(m.id));
      const hasUserTrace = involved.some(m => m.origin === 'user' || m.origin === 'user-edited');
      return hasUserTrace
        ? { risk: 'high', note: '要融合的材料里有用户自己写过的，改写它必须先确认。' }
        : { risk: 'low', note: '融合的都是 AI 生成、用户没改过的材料。' };
    }
    case 'move_material':
    case 'rewrite_material': {
      const material = operation.targetId
        ? ctx.snapshot.materials.find(m => m.id === operation.targetId)
        : undefined;
      const origin = material?.origin ?? 'ai';
      if (origin === 'user' || origin === 'user-edited') {
        return {
          risk: 'high',
          note: operation.op === 'move_material'
            ? '这条材料是用户自己写过的，搬动它必须先确认。'
            : '这条材料是用户自己写过的，改写它必须先确认。',
        };
      }
      return {
        risk: 'low',
        note: operation.op === 'move_material'
          ? '搬动的是 AI 生成、用户没改过的材料，内容一个字不变。'
          : '改写的是 AI 生成、用户没改过的材料。',
      };
    }

    // ── 条件：改章题看有没有用户痕迹 ─────────────────────────────────────────
    case 'rename_chapter': {
      const island = operation.targetId ? ctx.islandById.get(operation.targetId) : undefined;
      return island?.titleLocked
        ? { risk: 'high', note: '这个章节标题是用户自己改过的，覆盖前必须先确认。' }
        : { risk: 'low', note: '章节标题是自动命名，改名不触碰用户改动。' };
    }

    // ── 条件：移动 / 调序看跨不跨章、影响面几个 ──────────────────────────────
    case 'move_to_inbox':
    case 'move_node': {
      const from = operation.targetId ? chapterOfCluster(ctx.clusterById, operation.targetId) : null;
      const to = destinationChapter(operation.parentRef, ctx);
      if (to.isNew || (to.islandId !== null && to.islandId !== from)) {
        return { risk: 'high', note: '跨章节移动既有节点必须先确认。' };
      }
      if (ctx.overLimit) return { risk: 'high', note: `${structureNote}，必须先确认。` };
      return { risk: 'low', note: '同一章节内的局部整理，影响面在两个既有节点以内。' };
    }
    case 'reorder_node':
      if (ctx.overLimit) return { risk: 'high', note: `${structureNote}，必须先确认。` };
      return { risk: 'low', note: '同一章节内调整顺序，影响面在两个既有节点以内。' };

    default:
      // 未知类型走不到这里（校验器已整批驳回），保守按高风险兜底
      return { risk: 'high', note: '未知操作类型，保守按需确认处理。' };
  }
}

/** 目标章：parentRef 指岛就是那个岛；指既有簇就取它的章；指计划内新建对象一律算「新章」。 */
function destinationChapter(
  parentRef: string | undefined, ctx: RiskContext,
): { islandId: string | null; isNew: boolean } {
  if (!parentRef) {
    // move_to_inbox 不带 parentRef → 目标是待整理区哨兵岛
    const inbox = ctx.snapshot.islands.find(i => i.kind === 'inbox');
    return { islandId: inbox?.id ?? null, isNew: false };
  }
  if (ctx.refKinds.has(parentRef)) return { islandId: null, isNew: true };
  if (ctx.islandById.has(parentRef)) return { islandId: parentRef, isNew: false };
  return { islandId: chapterOfCluster(ctx.clusterById, parentRef), isNew: false };
}
