/**
 * canvas/changeSetExecutor.ts — ChangeSet 执行器（大纲 2.0 · 阶段 2b）
 *
 * 一份变更计划从提交到落地的全程编排：
 *   指纹 → 重复提交回执 → 校验（整批过 / 整批驳回）→ 风险重算 → 落 pending
 *   → 全低风险直接逐条应用 / 有高风险转待确认 → 版本号 +1 → 摘要
 *
 * 三条纪律（PRD 13.10）：
 *   1. **本栈没有跨语句事务**（前端手动 BEGIN/COMMIT 在连接池上不可靠），所以「先持久化再写入」
 *      落地为可重放补偿：ChangeSet 先整份落库，逐条应用、逐条记账，崩溃后从第一条未完成的续跑。
 *      续跑要求重放同一条操作得到同一个结果，故**新对象的真实 id、顺序号、时间戳全部在落
 *      pending 时就分配好写进 payload**，执行阶段只是照着 payload replay，不再有任何随机与现读现算。
 *   2. **删改类操作先拍快照再动手**：快照写进该条 op 的 payload_json（材料表没有软删列，
 *      撤销全靠它）。已有 before 的不重拍——重拍会把「改完之后的样子」当成原样存下来。
 *   3. **同一 planId 重复提交返回已存在的 ChangeSet**，不重复执行、不重复写库；幂等回执由本层
 *      给出（工具层的去重护栏必须给写工具放行，否则模型看到的是护栏文案而不是这份回执）。
 */

import { operationId } from '../agentV2/operation';
import { getDb } from '../db';
import { isTauri } from '../env';
import {
  normalizeChangePlan, planIdOf, OP_LABEL_CN,
  type CanvasChangeOpType, type CanvasChangePlan, type CanvasChangePlanOperation,
} from './changePlan';
import { recomputePlanRisk } from './changePlanRisk';
import {
  validateChangePlan,
  type ChangePlanRejection, type ChangeRefKind,
} from './changePlanValidate';
import { syncClaimEmbeddings, type ClaimEmbedSource } from './claimEmbedding';
import {
  bumpOutlineVersion, getOutlineVersion, insertChangeOp, insertChangeSet, loadChangeOps,
  loadChangeSet, loadOutlineSnapshot, updateChangeOpPayload, updateChangeOpStatus,
  updateChangeSetStatus, type OutlineSnapshot,
} from './changeSetStore';
import { deleteEdge, insertEdge } from './edges';
import { deleteIsland, insertIsland, updateIslandOrderIndex } from './islands';
import { flattenMaterialBlock, normalizeMaterialBlock } from './materialBlock';
import { toIsland, toMaterial, type IslandRow, type MaterialRow } from './mappers';
import {
  deleteMaterial, insertMaterial, updateMaterialCluster, updateMaterialContent, MATERIAL_ORDER_GAP,
} from './materials';
import { CLUSTER_SORT_GAP, ISLAND_ORDER_GAP, clusterOrderKey } from './order';
import {
  applyOutlineChangeOp, restoreOutlineNode, setClusterNodeKind, setClusterPlacement,
  setIslandTitle, snapshotOutlineNode, type OutlineNodeSnapshot,
} from './outlineOps';
import type {
  CanvasChangeOp, CanvasChangeRisk, CanvasChangeSet, CanvasMaterial, ClusterNodeKind,
  MaterialRole, RelationshipType, Section,
} from './types';

// ── 对外契约 ───────────────────────────────────────────────────────────────────

export interface ChangeOpOutcome {
  seq: number;
  op: CanvasChangeOpType;
  risk: CanvasChangeRisk;
  /** 模型给的变更理由（原样回传，供面板展示）。 */
  reason: string;
  /** 系统重算风险时给出的判定依据。 */
  riskNote: string;
  /** 计划内临时代号 → 真实 id（新建类操作才有）。 */
  ref?: string;
  createdId?: string;
  targetId?: string;
}

/** 提交计划的回执（对应 PRD 13.7 的 executed / pending / rejected / summary）。 */
export interface ChangePlanResult {
  planId: string;
  /** applied 已写入 / awaiting_confirm 待确认 / rejected 整批驳回 / rolled_back 已撤销。 */
  status: 'applied' | 'awaiting_confirm' | 'rejected' | 'rolled_back';
  executed: ChangeOpOutcome[];
  pending: ChangeOpOutcome[];
  rejected: ChangePlanRejection[];
  /** 一段中文汇总，模型必须照它向用户汇报，不得自行另算。 */
  summary: string;
  /** 执行后的大纲版本号（驳回时是当前版本，供模型重读修正）。 */
  outlineVersion: number;
  /** 这次提交是否命中了已存在的 ChangeSet（幂等回执）。 */
  duplicate: boolean;
}

export interface SubmitChangePlanInput {
  plan: CanvasChangePlan;
  /** 本会话的消息 id 全集，用于验真 sourceMessageIds（本层不查库）。 */
  sessionMessageIds: string[];
  /** 产出该计划的 Agent 任务；非任务链路（如测试 / 确定性命令）可不给。 */
  taskId?: string | null;
}

/**
 * 写入这一步的幂等 operation id（沿用 `taskId:scope:0` 子操作先例）。
 * 崩溃恢复重跑整个循环时，同一 planId 的写入只记一次账；真正的防重复由本执行器的
 * 「同 planId 返回已存在 ChangeSet」兜底——即便模型重跑后产出的计划字节不同，
 * 内容相同就还是同一个指纹。
 */
export function changePlanOperationId(taskId: string, planId: string): string {
  return operationId(taskId, `canvas_change:${planId}`);
}

// ── 内部：落盘 payload 的形状 ──────────────────────────────────────────────────

/**
 * 解析后的操作：ref、挂载点、顺序号、时间戳**全部换算成真实值**，执行阶段照此重放。
 * 落进 canvas_change_ops.payload_json。
 */
type ResolvedOp =
  | { op: 'create_chapter'; topicId: string; islandId: string; title: string; orderIndex: number; createdAt: number }
  | { op: 'rename_chapter'; islandId: string; title: string }
  | { op: 'reorder_chapter'; islandId: string; orderIndex: number }
  | {
    op: 'create_claim' | 'create_question';
    topicId: string; clusterId: string; nodeId: string; text: string; nodeKind: ClusterNodeKind;
    islandId: string | null; parentClusterId: string | null; sortKey: number;
    sourceMessageId: string | null; extraSourceMessageIds: string[]; createdAt: number;
  }
  | { op: 'rewrite_node'; clusterId: string; text: string }
  | { op: 'convert_node_kind'; clusterId: string; nodeKind: ClusterNodeKind }
  | {
    op: 'append_material';
    materialId: string; clusterId: string; content: string; block: Section | null;
    role: MaterialRole | null;
    sourceMessageId: string | null; orderIndex: number; createdAt: number;
  }
  | {
    op: 'merge_materials';
    clusterId: string; keepMaterialId: string; dropMaterialIds: string[];
    content: string; block: Section | null;
  }
  | {
    op: 'fuse_materials';
    clusterId: string; keepMaterialId: string; dropMaterialIds: string[];
    content: string; block: Section | null; orderIndex: number;
  }
  | { op: 'move_material'; materialId: string; clusterId: string; orderIndex: number }
  | { op: 'rewrite_material'; materialId: string; content: string; block: Section | null }
  | {
    op: 'move_node' | 'move_to_inbox' | 'reorder_node';
    clusterId: string; islandId: string | null; parentClusterId: string | null; sortKey: number;
  }
  | { op: 'delete_node'; clusterId: string }
  | {
    op: 'create_relationship' | 'create_reference';
    edgeId: string; topicId: string; fromClusterId: string; toClusterId: string;
    relationType: RelationshipType; label: string | null; createdAt: number;
  };

/** 应用前的原样（撤销按它写回）。按 op 取用其中一部分。 */
interface OpBefore {
  islandTitle?: string;
  islandTitleLocked?: boolean;
  islandOrderIndex?: number | null;
  clusterTitle?: string | null;
  nodeLabel?: string | null;
  nodeKind?: ClusterNodeKind;
  placement?: { parentClusterId: string | null; islandId: string | null; sortKey: number | null };
  nodeSnapshot?: OutlineNodeSnapshot;
  materials?: CanvasMaterial[];
}

interface OpPayload {
  resolved: ResolvedOp;
  ref?: string;
  riskNote: string;
  before?: OpBefore;
}

const parsePayload = (raw: string | null): OpPayload | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as OpPayload;
  } catch {
    return null;
  }
};

// ── 提交 ───────────────────────────────────────────────────────────────────────

/**
 * 提交一份变更计划：校验 → 风险重算 → 落 pending → 全低风险直接执行 / 有高风险转待确认。
 * 同一份计划重复提交时直接返回已存在 ChangeSet 的现状，不重复执行。
 */
export async function submitChangePlan(input: SubmitChangePlanInput): Promise<ChangePlanResult> {
  const plan = normalizeChangePlan(input.plan);
  const planId = planIdOf(plan);

  const existing = await loadChangeSet(planId);
  if (existing) {
    // status='pending' = 上一次执行没跑完（进程崩在半途）：重放接着跑，不重做已完成的操作。
    // 其余状态（已写入 / 待确认 / 已撤销）直接返回现状，一个字节都不再动。
    if (existing.status === 'pending') return { ...await applyChangeSet(planId), duplicate: true };
    const [ops, outlineVersion] = await Promise.all([
      loadChangeOps(planId), getOutlineVersion(existing.topicId),
    ]);
    return { ...resultOf(existing, ops, outlineVersion), duplicate: true };
  }

  const snapshot = await loadOutlineSnapshot(plan.topicId);
  const validation = validateChangePlan(plan, snapshot, { sessionMessageIds: input.sessionMessageIds });
  if (!validation.ok) {
    return {
      planId,
      status: 'rejected',
      executed: [],
      pending: [],
      rejected: validation.rejections,
      summary: `本次没有写入任何内容：计划被整批驳回（${validation.rejections.length} 处问题）。`,
      outlineVersion: validation.currentVersion,
      duplicate: false,
    };
  }

  const risk = recomputePlanRisk(plan, snapshot, validation.refKinds);
  const payloads = resolvePlan(plan, snapshot, validation.refKinds, risk.ops.map(o => o.note));
  const status = risk.overall === 'high' ? 'awaiting_confirm' : 'pending';

  const set: CanvasChangeSet = {
    id: planId,
    taskId: input.taskId ?? null,
    topicId: plan.topicId,
    status,
    basedOnVersion: plan.basedOnVersion,
    sourceMessageIds: plan.sourceMessageIds,
    summaryJson: null,
    createdAt: Date.now(),
  };
  await insertChangeSet(set);
  for (let seq = 0; seq < plan.operations.length; seq++) {
    const operation = plan.operations[seq];
    await insertChangeOp({
      changeSetId: planId,
      seq,
      opType: operation.op,
      targetId: operation.targetId ?? null,
      payloadJson: JSON.stringify(payloads[seq]),
      risk: risk.ops[seq].risk,
      reason: operation.reason,
      status: 'pending',
      appliedResultJson: null,
    });
  }

  if (status === 'awaiting_confirm') {
    const ops = await loadChangeOps(planId);
    const summary = summarize(ops, 'awaiting_confirm');
    await updateChangeSetStatus(planId, 'awaiting_confirm', summary);
    return resultOf({ ...set, summaryJson: summary }, ops, snapshot.outlineVersion);
  }
  return applyChangeSet(planId);
}

// ── 执行 / 确认 / 保留原状 / 撤销 ──────────────────────────────────────────────

/**
 * 应用一份已落库的 ChangeSet：逐条执行、逐条记账，全部完成后置 applied 并把大纲版本 +1。
 * 已 applied 的操作直接跳过 —— 崩溃续跑就是从第一条未完成的接着跑。
 *
 * 首次执行（全低风险）与用户确认后执行共用这一台引擎；「该不该现在执行」的判断在
 * submitChangePlan / confirmChangeSet，本函数只负责把落盘的计划跑完。
 */
export async function applyChangeSet(changeSetId: string): Promise<ChangePlanResult> {
  const set = await loadChangeSet(changeSetId);
  if (!set) throw new Error(`ChangeSet 不存在：${changeSetId}`);
  if (set.status === 'applied' || set.status === 'rolled_back') {
    return resultOf(set, await loadChangeOps(changeSetId), await getOutlineVersion(set.topicId));
  }

  const ops = await loadChangeOps(changeSetId);
  for (const op of ops) {
    if (op.status === 'applied') continue;
    const payload = parsePayload(op.payloadJson);
    if (!payload) throw new Error(`ChangeSet ${changeSetId} 第 ${op.seq + 1} 条操作的载荷已损坏`);
    // 先拍快照再动手；已有 before 说明这条在崩溃前拍过了，重拍会把改后的样子当原样
    if (payload.before === undefined) {
      const before = await captureBefore(payload.resolved);
      if (before) {
        payload.before = before;
        await updateChangeOpPayload(changeSetId, op.seq, JSON.stringify(payload));
      }
    }
    await applyResolvedOp(payload.resolved);
    await updateChangeOpStatus(changeSetId, op.seq, 'applied', JSON.stringify(appliedResultOf(payload)));
  }

  const applied = await loadChangeOps(changeSetId);
  const summary = summarize(applied, 'applied');
  await updateChangeSetStatus(changeSetId, 'applied', summary);
  await bumpOutlineVersion(set.topicId);
  void syncClaimEmbeddings(claimTextsAfter(applied, 'applied'));
  return resultOf(
    { ...set, status: 'applied', summaryJson: summary }, applied, await getOutlineVersion(set.topicId),
  );
}

/** 用户点「确认应用」：待确认方案转为执行，走确定性命令、不再调模型（PRD 13.8）。 */
export async function confirmChangeSet(changeSetId: string): Promise<ChangePlanResult> {
  const set = await loadChangeSet(changeSetId);
  if (!set) throw new Error(`ChangeSet 不存在：${changeSetId}`);
  if (set.status !== 'awaiting_confirm' && set.status !== 'pending') {
    return resultOf(set, await loadChangeOps(changeSetId), await getOutlineVersion(set.topicId));
  }
  return applyChangeSet(changeSetId);
}

/** 用户点「保留原状」：不执行、零写入，ChangeSet 直接终结为 rolled_back。 */
export async function discardChangeSet(changeSetId: string): Promise<ChangePlanResult> {
  const set = await loadChangeSet(changeSetId);
  if (!set) throw new Error(`ChangeSet 不存在：${changeSetId}`);
  if (set.status === 'applied') {
    throw new Error('这份变更已经写入大纲，请改用撤销（undoChangeSet）');
  }
  const ops = await loadChangeOps(changeSetId);
  for (const op of ops) {
    if (op.status === 'pending') await updateChangeOpStatus(changeSetId, op.seq, 'rejected');
  }
  const summary = `已保留原状：${ops.length} 项变更全部未写入大纲。`;
  await updateChangeSetStatus(changeSetId, 'rolled_back', summary);
  return resultOf(
    { ...set, status: 'rolled_back', summaryJson: summary },
    await loadChangeOps(changeSetId),
    await getOutlineVersion(set.topicId),
  );
}

/**
 * 按次撤销：逆序回滚这份 ChangeSet 自己写入的内容，完成后版本号再 +1。
 * 只承诺覆盖本 ChangeSet 写入的部分——之后用户或别的 ChangeSet 在同一处的改动不在射程内。
 * 已撤销的再撤一次直接拒绝（幂等）。
 */
export async function undoChangeSet(changeSetId: string): Promise<ChangePlanResult> {
  const set = await loadChangeSet(changeSetId);
  if (!set) throw new Error(`ChangeSet 不存在：${changeSetId}`);
  if (set.status !== 'applied') {
    throw new Error(`这份变更当前是「${set.status}」，没有可撤销的写入`);
  }

  const ops = await loadChangeOps(changeSetId);
  for (const op of [...ops].reverse()) {
    if (op.status !== 'applied') continue;
    const payload = parsePayload(op.payloadJson);
    if (!payload) throw new Error(`ChangeSet ${changeSetId} 第 ${op.seq + 1} 条操作的载荷已损坏`);
    await undoResolvedOp(payload);
    await updateChangeOpStatus(changeSetId, op.seq, 'rolled_back');
  }

  const summary = `已撤销本次变更：${ops.length} 项写入全部回滚。`;
  await updateChangeSetStatus(changeSetId, 'rolled_back', summary);
  await bumpOutlineVersion(set.topicId);
  void syncClaimEmbeddings(claimTextsAfter(ops, 'rolled_back'));
  return resultOf(
    { ...set, status: 'rolled_back', summaryJson: summary },
    await loadChangeOps(changeSetId),
    await getOutlineVersion(set.topicId),
  );
}

// ── 落 pending 时的解析与预分配 ────────────────────────────────────────────────

/** 顺序号分配器：章序 / 章内节点序 / 观点内材料序共用一套「取末位 + 间隔」写法。 */
class OrderCursor {
  private readonly maxByGroup = new Map<string, number>();

  constructor(private readonly gap: number) {}

  seed(group: string, value: number): void {
    this.maxByGroup.set(group, Math.max(this.maxByGroup.get(group) ?? 0, value));
  }

  /** 追加到末位。 */
  next(group: string): number {
    const value = (this.maxByGroup.get(group) ?? 0) + this.gap;
    this.maxByGroup.set(group, value);
    return value;
  }

  /** 插到某个兄弟之后：与它的下一位取中点；它已是末位则直接追加。 */
  after(group: string, afterValue: number, siblings: number[]): number {
    const next = siblings.filter(v => v > afterValue).sort((a, b) => a - b)[0];
    if (next === undefined) return this.next(group);
    return (afterValue + next) / 2;
  }
}

/** 把计划逐条解析成可重放的 payload（真实 id / 顺序号 / 时间戳全部在此分配）。 */
function resolvePlan(
  plan: CanvasChangePlan,
  snapshot: OutlineSnapshot,
  refKinds: Map<string, ChangeRefKind>,
  riskNotes: string[],
): OpPayload[] {
  const now = Date.now();
  const islandCursor = new OrderCursor(ISLAND_ORDER_GAP);
  const clusterCursor = new OrderCursor(CLUSTER_SORT_GAP);
  const materialCursor = new OrderCursor(MATERIAL_ORDER_GAP);
  const clusterById = new Map(snapshot.clusters.map(c => [c.id, c]));
  const islandIds = new Set(snapshot.islands.map(i => i.id));
  /** ref → 真实 id（新建对象在本次分配的 id）。 */
  const refIds = new Map<string, string>();

  for (const island of snapshot.islands) islandCursor.seed('chapters', island.orderIndex ?? 0);
  for (const cluster of snapshot.clusters) {
    clusterCursor.seed(groupKeyOf(cluster.parentClusterId, cluster.islandId), clusterOrderKey(cluster));
  }
  for (const material of snapshot.materials) {
    materialCursor.seed(material.clusterId, material.orderIndex ?? 0);
  }

  const realId = (ref: string): string => refIds.get(ref) ?? ref;
  /** 挂载点 → 落库的 (islandId, parentClusterId)：挂在章下是顶层节点，挂在节点下随父簇。 */
  const placementOf = (parentRef: string): { islandId: string | null; parentClusterId: string | null } => {
    const id = realId(parentRef);
    const isIsland = refKinds.get(parentRef) === 'island' || (!refKinds.has(parentRef) && islandIds.has(id));
    return isIsland ? { islandId: id, parentClusterId: null } : { islandId: null, parentClusterId: id };
  };
  const siblingSortKeys = (group: string): number[] =>
    snapshot.clusters
      .filter(c => groupKeyOf(c.parentClusterId, c.islandId) === group)
      .map(clusterOrderKey);

  return plan.operations.map((operation, seq): OpPayload => {
    const riskNote = riskNotes[seq] ?? '';
    const text = operation.content?.text?.trim() ?? '';
    // 材料内容：积木优先（事实源），结构填坏了降级成文本积木（正文取 content.text，没有就捞积木里的文字）
    const block = normalizeMaterialBlock(operation.content?.block, text);
    const resolved = ((): ResolvedOp => {
      switch (operation.op) {
        case 'create_chapter': {
          const islandId = crypto.randomUUID();
          refIds.set(operation.ref!, islandId);
          return {
            op: 'create_chapter',
            topicId: plan.topicId,
            islandId,
            title: text,
            orderIndex: islandCursor.next('chapters'),
            createdAt: now,
          };
        }
        case 'rename_chapter':
          return { op: 'rename_chapter', islandId: operation.targetId!, title: text };
        case 'reorder_chapter': {
          const afterRef = operation.content?.afterRef;
          const orderIndex = afterRef
            ? islandCursor.after(
              'chapters',
              snapshot.islands.find(i => i.id === realId(afterRef))?.orderIndex ?? 0,
              snapshot.islands.map(i => i.orderIndex ?? 0),
            )
            : islandCursor.next('chapters');
          return { op: 'reorder_chapter', islandId: operation.targetId!, orderIndex };
        }
        case 'create_claim':
        case 'create_question': {
          const clusterId = crypto.randomUUID();
          refIds.set(operation.ref!, clusterId);
          const placement = placementOf(operation.parentRef!);
          const group = groupKeyOf(placement.parentClusterId, placement.islandId);
          const [primary, ...rest] = messageIdsFor(operation, plan);
          return {
            op: operation.op,
            topicId: plan.topicId,
            clusterId,
            nodeId: crypto.randomUUID(),
            text,
            nodeKind: operation.op === 'create_question' ? 'question' : 'claim',
            ...placement,
            sortKey: clusterCursor.next(group),
            sourceMessageId: primary ?? null,
            extraSourceMessageIds: rest,
            createdAt: now,
          };
        }
        case 'rewrite_node':
          return { op: 'rewrite_node', clusterId: operation.targetId!, text };
        case 'convert_node_kind':
          return { op: 'convert_node_kind', clusterId: operation.targetId!, nodeKind: operation.content!.nodeKind! };
        case 'append_material': {
          const materialId = crypto.randomUUID();
          refIds.set(operation.ref!, materialId);
          const clusterId = realId(operation.parentRef!);
          return {
            op: 'append_material',
            materialId,
            clusterId,
            content: block ? flattenMaterialBlock(block) : text,
            block,
            role: operation.content?.role ?? null,
            sourceMessageId: operation.content?.sourceMessageId ?? plan.sourceMessageIds[0] ?? null,
            orderIndex: materialCursor.next(clusterId),
            createdAt: now,
          };
        }
        case 'merge_materials': {
          const ids = operation.content!.materialIds!;
          const involved = snapshot.materials.filter(m => ids.includes(m.id));
          const ordered = [...involved].sort(
            (a, b) => (a.orderIndex ?? a.createdAt) - (b.orderIndex ?? b.createdAt),
          );
          const keep = operation.targetId ?? ordered[0].id;
          return {
            op: 'merge_materials',
            clusterId: ordered[0].clusterId,
            keepMaterialId: keep,
            dropMaterialIds: ordered.map(m => m.id).filter(id => id !== keep),
            // 模型给了融合后的积木 / 正文就用它；没给则确定性拼接（顺序即材料原顺序，落文本积木），
            // 绝不在执行期调模型
            content: block ? flattenMaterialBlock(block) : (text || ordered.map(m => m.content).join('\n\n')),
            block,
          };
        }
        case 'fuse_materials': {
          const ids = operation.content!.materialIds!;
          const involved = snapshot.materials.filter(m => ids.includes(m.id));
          const ordered = [...involved].sort(
            (a, b) => (a.orderIndex ?? a.createdAt) - (b.orderIndex ?? b.createdAt),
          );
          const keep = operation.targetId ?? ordered[0].id;
          const clusterId = realId(operation.parentRef!);
          return {
            op: 'fuse_materials',
            clusterId,
            keepMaterialId: keep,
            dropMaterialIds: ordered.map(m => m.id).filter(id => id !== keep),
            // 不做 merge_materials 那样的拼接兜底：校验器已经把「没给融合后内容」整批驳回了
            content: block ? flattenMaterialBlock(block) : text,
            block,
            orderIndex: materialCursor.next(clusterId),
          };
        }
        case 'move_material': {
          const clusterId = realId(operation.parentRef!);
          return {
            op: 'move_material',
            materialId: operation.targetId!,
            clusterId,
            orderIndex: materialCursor.next(clusterId),
          };
        }
        case 'rewrite_material':
          return {
            op: 'rewrite_material',
            materialId: operation.targetId!,
            content: block ? flattenMaterialBlock(block) : text,
            block,
          };
        case 'move_node':
        case 'move_to_inbox': {
          const placement = operation.parentRef
            ? placementOf(operation.parentRef)
            : { islandId: snapshot.islands.find(i => i.kind === 'inbox')?.id ?? null, parentClusterId: null };
          const group = groupKeyOf(placement.parentClusterId, placement.islandId);
          const afterRef = operation.content?.afterRef;
          const sortKey = afterRef
            ? clusterCursor.after(group, clusterOrderKey(clusterById.get(realId(afterRef))!), siblingSortKeys(group))
            : clusterCursor.next(group);
          return { op: operation.op, clusterId: operation.targetId!, ...placement, sortKey };
        }
        case 'reorder_node': {
          const target = clusterById.get(operation.targetId!)!;
          const group = groupKeyOf(target.parentClusterId, target.islandId);
          const afterRef = operation.content?.afterRef;
          const sortKey = afterRef
            ? clusterCursor.after(group, clusterOrderKey(clusterById.get(realId(afterRef))!), siblingSortKeys(group))
            : clusterCursor.next(group);
          return {
            op: 'reorder_node',
            clusterId: target.id,
            islandId: target.islandId,
            parentClusterId: target.parentClusterId,
            sortKey,
          };
        }
        case 'delete_node':
          return { op: 'delete_node', clusterId: operation.targetId! };
        case 'create_relationship':
        case 'create_reference': {
          const edgeId = crypto.randomUUID();
          refIds.set(operation.ref!, edgeId);
          return {
            op: operation.op,
            edgeId,
            topicId: plan.topicId,
            fromClusterId: realId(operation.parentRef!),
            toClusterId: realId(operation.content!.toRef!),
            relationType: operation.op === 'create_reference'
              ? 'references'
              : operation.content!.relationType!,
            label: operation.content?.label ?? null,
            createdAt: now,
          };
        }
      }
    })();
    return { resolved, ...(operation.ref ? { ref: operation.ref } : {}), riskNote };
  });
}

/** 同级分组键：挂在节点下按父节点分组，挂在章下按章分组（顶层节点的 island_id 才有意义）。 */
function groupKeyOf(parentClusterId: string | null, islandId: string | null): string {
  return parentClusterId ? `cluster:${parentClusterId}` : `island:${islandId ?? '__unassigned__'}`;
}

/** 一条新建节点用哪几条消息记账：模型指定优先，否则整份计划的来源消息。 */
function messageIdsFor(operation: CanvasChangePlanOperation, plan: CanvasChangePlan): string[] {
  const picked = operation.content?.sourceMessageId;
  return picked ? [picked] : plan.sourceMessageIds;
}

// ── 逐条应用 / 拍照 / 回滚 ────────────────────────────────────────────────────

/** 应用前的原样；返回 null 表示这条是纯新增、没有需要留档的旧值。 */
async function captureBefore(resolved: ResolvedOp): Promise<OpBefore | null> {
  switch (resolved.op) {
    case 'rename_chapter':
    case 'reorder_chapter': {
      const island = await readIsland(resolved.islandId);
      if (!island) return null;
      return {
        islandTitle: island.title,
        islandTitleLocked: island.titleLocked,
        islandOrderIndex: island.orderIndex ?? null,
      };
    }
    case 'rewrite_node': {
      const snap = await snapshotOutlineNode(resolved.clusterId);
      if (!snap) return null;
      return {
        clusterTitle: snap.cluster.title,
        nodeLabel: snap.nodes.length === 1 ? snap.nodes[0].label : null,
      };
    }
    case 'convert_node_kind': {
      const snap = await snapshotOutlineNode(resolved.clusterId);
      return snap ? { nodeKind: snap.cluster.nodeKind ?? 'claim' } : null;
    }
    case 'move_node':
    case 'move_to_inbox':
    case 'reorder_node': {
      const snap = await snapshotOutlineNode(resolved.clusterId);
      if (!snap) return null;
      return {
        placement: {
          parentClusterId: snap.cluster.parentClusterId,
          islandId: snap.cluster.islandId,
          sortKey: snap.cluster.sortKey ?? null,
        },
      };
    }
    case 'delete_node': {
      const snap = await snapshotOutlineNode(resolved.clusterId);
      return snap ? { nodeSnapshot: snap } : null;
    }
    case 'merge_materials':
    case 'fuse_materials': {
      const ids = [resolved.keepMaterialId, ...resolved.dropMaterialIds];
      const materials = await readMaterials(ids);
      return materials.length ? { materials } : null;
    }
    case 'move_material':
    case 'rewrite_material': {
      // 材料表没有软删列：整行留档，撤销时原样写回（同 merge_materials 口径）
      const materials = await readMaterials([resolved.materialId]);
      return materials.length ? { materials } : null;
    }
    default:
      return null;
  }
}

async function applyResolvedOp(resolved: ResolvedOp): Promise<void> {
  switch (resolved.op) {
    case 'create_chapter':
      await insertIsland({
        id: resolved.islandId,
        bookId: null,
        projectId: resolved.topicId,
        title: resolved.title,
        titleLocked: false,
        positionX: 0,
        positionY: 0,
        positionLocked: false,
        orderIndex: resolved.orderIndex,
        kind: 'chapter',
        createdAt: resolved.createdAt,
      });
      return;
    case 'rename_chapter':
      // AI 改名不置 title_locked（同 setIslandTitleAuto 纪律：只有用户手改才锁）
      await setIslandTitle(resolved.islandId, resolved.title, false);
      return;
    case 'reorder_chapter':
      await updateIslandOrderIndex(resolved.islandId, resolved.orderIndex);
      return;
    case 'create_claim':
    case 'create_question':
      await applyOutlineChangeOp({
        kind: 'create_node',
        topicId: resolved.topicId,
        clusterId: resolved.clusterId,
        nodeId: resolved.nodeId,
        text: resolved.text,
        nodeKind: resolved.nodeKind,
        islandId: resolved.islandId,
        parentClusterId: resolved.parentClusterId,
        sortKey: resolved.sortKey,
        sourceMessageId: resolved.sourceMessageId,
        extraSourceMessageIds: resolved.extraSourceMessageIds,
        createdAt: resolved.createdAt,
      });
      return;
    case 'rewrite_node':
      await applyOutlineChangeOp({
        kind: 'rewrite_node', clusterId: resolved.clusterId, title: resolved.text, label: resolved.text,
      });
      return;
    case 'convert_node_kind':
      await setClusterNodeKind(resolved.clusterId, resolved.nodeKind);
      return;
    case 'append_material':
      await insertMaterial({
        id: resolved.materialId,
        clusterId: resolved.clusterId,
        content: resolved.content,
        ...(resolved.block ? { block: resolved.block } : {}),
        role: resolved.role,
        sourceMessageId: resolved.sourceMessageId,
        origin: 'ai',
        orderIndex: resolved.orderIndex,
        createdAt: resolved.createdAt,
      });
      return;
    case 'merge_materials':
      await updateMaterialContent(resolved.keepMaterialId, resolved.content, resolved.block);
      for (const id of resolved.dropMaterialIds) await deleteMaterial(id);
      return;
    case 'fuse_materials':
      // 先把承接的那条搬到落点，再覆盖成融合后的叙事，最后删掉其余几条
      await updateMaterialCluster(resolved.keepMaterialId, resolved.clusterId, resolved.orderIndex);
      await updateMaterialContent(resolved.keepMaterialId, resolved.content, resolved.block);
      for (const id of resolved.dropMaterialIds) await deleteMaterial(id);
      return;
    case 'move_material':
      await updateMaterialCluster(resolved.materialId, resolved.clusterId, resolved.orderIndex);
      return;
    case 'rewrite_material':
      await updateMaterialContent(resolved.materialId, resolved.content, resolved.block);
      return;
    case 'move_node':
    case 'move_to_inbox':
    case 'reorder_node':
      await setClusterPlacement(resolved.clusterId, {
        parentClusterId: resolved.parentClusterId,
        islandId: resolved.islandId,
        sortKey: resolved.sortKey,
      });
      return;
    case 'delete_node':
      await applyOutlineChangeOp({ kind: 'delete_node', clusterId: resolved.clusterId });
      return;
    case 'create_relationship':
    case 'create_reference':
      await insertEdge({
        id: resolved.edgeId,
        bookId: null,
        projectId: resolved.topicId,
        sourceNodeId: resolved.fromClusterId,
        targetNodeId: resolved.toClusterId,
        sourceKind: 'cluster',
        targetKind: 'cluster',
        sourceHandle: null,
        targetHandle: null,
        relationshipLabel: resolved.label,
        relationshipType: resolved.relationType,
        evidenceQuote: null,
        edgeSource: 'batch',
        createdAt: resolved.createdAt,
      });
      return;
  }
}

async function undoResolvedOp(payload: OpPayload): Promise<void> {
  const { resolved, before } = payload;
  switch (resolved.op) {
    case 'create_chapter':
      await deleteIsland(resolved.islandId);
      return;
    case 'rename_chapter':
      if (before?.islandTitle !== undefined) {
        await setIslandTitle(resolved.islandId, before.islandTitle, before.islandTitleLocked ?? false);
      }
      return;
    case 'reorder_chapter':
      if (before?.islandOrderIndex != null) {
        await updateIslandOrderIndex(resolved.islandId, before.islandOrderIndex);
      }
      return;
    case 'create_claim':
    case 'create_question':
      await applyOutlineChangeOp({ kind: 'delete_node', clusterId: resolved.clusterId });
      return;
    case 'rewrite_node':
      await applyOutlineChangeOp({
        kind: 'rewrite_node',
        clusterId: resolved.clusterId,
        title: before?.clusterTitle ?? null,
        label: before?.nodeLabel ?? before?.clusterTitle ?? null,
      });
      return;
    case 'convert_node_kind':
      if (before?.nodeKind) await setClusterNodeKind(resolved.clusterId, before.nodeKind);
      return;
    case 'append_material':
      await deleteMaterial(resolved.materialId);
      return;
    case 'merge_materials':
    case 'fuse_materials':
    case 'move_material':
    case 'rewrite_material':
      // insertMaterial 是 INSERT OR REPLACE：整行写回，原簇 / 原正文 / 原顺序一并复位
      for (const material of before?.materials ?? []) await insertMaterial(material);
      return;
    case 'move_node':
    case 'move_to_inbox':
    case 'reorder_node':
      if (before?.placement) await setClusterPlacement(resolved.clusterId, before.placement);
      return;
    case 'delete_node':
      if (before?.nodeSnapshot) await restoreOutlineNode(before.nodeSnapshot);
      return;
    case 'create_relationship':
    case 'create_reference':
      await deleteEdge(resolved.edgeId);
      return;
  }
}

// ── 观点向量的同步挂钩 ────────────────────────────────────────────────────────

/**
 * 本次写入 / 撤销之后，哪些观点的陈述变了 → 需要重算向量（PRD 13.5 的观点级召回）。
 *
 * 只认两种操作：新建观点（陈述是新的）与改写陈述（陈述换了）。新建问题不入池——召回是为了
 * 发现「说的是同一个判断」，问题句进去只会稀释；删除观点由 Rust 的 delete_node 顺带清掉那一行。
 *
 * 撤销时按 before 里的原陈述回填：改写被撤销后大纲里是旧句子，向量还停在新句子上就成了
 * 一条指向不存在陈述的候选。新建被撤销即节点已删，无需回填。
 *
 * 挂在这里而不是逐条 applyResolvedOp 里，是因为向量是**大纲落定之后**的派生物：中途崩溃续跑时
 * 每条操作可能被重放，逐条挂钩会重复发 embedding 请求；落到终态只发一次，且失败也只是缺一份
 * 向量，下次召回的懒回填会把它补上（补偿口径见 claimEmbedding.syncClaimEmbeddings）。
 */
function claimTextsAfter(
  ops: CanvasChangeOp[], phase: 'applied' | 'rolled_back',
): ClaimEmbedSource[] {
  const out: ClaimEmbedSource[] = [];
  for (const op of ops) {
    const payload = parsePayload(op.payloadJson);
    if (!payload) continue;
    const { resolved, before } = payload;
    if (phase === 'applied') {
      if (resolved.op === 'create_claim' || resolved.op === 'rewrite_node') {
        out.push({ id: resolved.clusterId, text: resolved.text });
      }
      continue;
    }
    if (resolved.op === 'rewrite_node' && before?.clusterTitle) {
      out.push({ id: resolved.clusterId, text: before.clusterTitle });
    }
  }
  return out;
}

// ── 回执与摘要 ─────────────────────────────────────────────────────────────────

function appliedResultOf(payload: OpPayload): Record<string, unknown> {
  const { resolved } = payload;
  const createdId = createdIdOf(resolved);
  return {
    ...(payload.ref ? { ref: payload.ref } : {}),
    ...(createdId ? { createdId } : {}),
    op: resolved.op,
  };
}

function createdIdOf(resolved: ResolvedOp): string | null {
  switch (resolved.op) {
    case 'create_chapter': return resolved.islandId;
    case 'create_claim':
    case 'create_question': return resolved.clusterId;
    case 'append_material': return resolved.materialId;
    case 'create_relationship':
    case 'create_reference': return resolved.edgeId;
    default: return null;
  }
}

function outcomeOf(op: CanvasChangeOp): ChangeOpOutcome {
  const payload = parsePayload(op.payloadJson);
  const createdId = payload ? createdIdOf(payload.resolved) : null;
  return {
    seq: op.seq,
    op: op.opType as CanvasChangeOpType,
    risk: op.risk ?? 'low',
    reason: op.reason ?? '',
    riskNote: payload?.riskNote ?? '',
    ...(payload?.ref ? { ref: payload.ref } : {}),
    ...(createdId ? { createdId } : {}),
    ...(op.targetId ? { targetId: op.targetId } : {}),
  };
}

function resultOf(set: CanvasChangeSet, ops: CanvasChangeOp[], outlineVersion: number): ChangePlanResult {
  return {
    planId: set.id,
    // pending（已落盘、还没跑完）对外与待确认同义：两者都是「尚未写进大纲」
    status: set.status === 'pending' ? 'awaiting_confirm' : set.status,
    executed: ops.filter(op => op.status === 'applied').map(outcomeOf),
    pending: ops.filter(op => op.status === 'pending').map(outcomeOf),
    rejected: [],
    summary: set.summaryJson ?? summarize(ops, set.status === 'applied' ? 'applied' : 'awaiting_confirm'),
    outlineVersion,
    duplicate: false,
  };
}

/** 变更摘要（PRD 八章的那段文案）：按操作类型计数，一行一类。 */
function summarize(ops: CanvasChangeOp[], mode: 'applied' | 'awaiting_confirm'): string {
  const counts = new Map<string, number>();
  for (const op of ops) counts.set(op.opType, (counts.get(op.opType) ?? 0) + 1);
  const lines = [...counts.entries()].map(
    ([opType, n]) => `${OP_LABEL_CN[opType as CanvasChangeOpType] ?? opType} ${n} 项`,
  );
  const head = mode === 'applied' ? '已更新大纲' : '以下变更影响既有内容，等待确认';
  return [head, ...lines].join('\n');
}

// ── 小工具（按 id 读单行）─────────────────────────────────────────────────────

async function readIsland(islandId: string) {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<IslandRow[]>('SELECT * FROM canvas_islands WHERE id = ?', [islandId]);
  return rows[0] ? toIsland(rows[0]) : null;
}

async function readMaterials(ids: string[]): Promise<CanvasMaterial[]> {
  if (!isTauri() || ids.length === 0) return [];
  const db = await getDb();
  const ph = ids.map(() => '?').join(',');
  const rows = await db.select<MaterialRow[]>(`SELECT * FROM canvas_materials WHERE id IN (${ph})`, ids);
  return rows.map(toMaterial);
}
