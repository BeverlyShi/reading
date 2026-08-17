/**
 * canvas/changePlan.ts — CanvasChangePlan 协议（大纲 2.0 · 阶段 2b）
 *
 * Agent 每次提炼输出的**不是**一棵替换现状的大纲，而是一组只描述本次改动的操作（PRD 七章 / 13.6）。
 * 本模块只定义协议与两件纯计算：规范化（normalizeChangePlan）与计划指纹（planIdOf），
 * 校验、风险重算、执行分别在 changePlanValidate / changePlanRisk / changeSetExecutor。
 *
 * 两处刻意的缺席（PRD 13.7）：
 *   - **没有 planId 字段**：编号是系统对计划内容算的确定性指纹，模型不产任何 id；
 *   - **没有风险级别字段**：风险由系统按 4.4 重算，让模型自报只会诱导它揣摩规则。
 *
 * `ref` 是计划内新建对象的临时代号（「新建观点 c1，再给 c1 挂三条材料」是最常见的计划），
 * 后续操作用 `parentRef` / `afterRef` / `toRef` 引用它；执行时由执行器换算成真实 id。
 */

import { fnv1a } from '../agentV2/research/actionId';
import type { MaterialBlockInput } from './materialBlock';
import type { ClusterNodeKind, MaterialRole, RelationshipType } from './types';

/**
 * 十八种操作（PRD 七章十二种基础操作 + 4.4/12.6 点名的删除 + 章节调序 + 材料迁移两件 + 跨节点融合）：
 *   create_chapter      新建章节（岛）
 *   rename_chapter      修改章节标题（七章第 8 项落在岛上的那一支）
 *   reorder_chapter     调整章节顺序（5.6「大纲是持久顺序事实源」的 Agent 对偶）
 *   create_claim        新增观点（1 簇 + 1 节点，陈述句写簇标题、节点标签镜像同句）
 *   create_question     新增问题
 *   rewrite_node        修改观点陈述 / 问题陈述（七章第 8 项落在簇上的那一支）
 *   convert_node_kind   在观点与问题之间转换
 *   append_material     给观点补充材料
 *   merge_materials     融合同一观点的重复材料
 *   fuse_materials      跨节点融合材料：几条同主题材料重新叙事成一条，落在指定节点上
 *                       （节点融合 / 调成父子关系时双方材料的去向；内容必给，不做拼接兜底）
 *   move_material       把一条材料无损搬到另一个节点（叶子展开时旧材料的去向）
 *   rewrite_material    改写一条材料的正文（旧材料与新内容重新综合）
 *   move_node           调整节点父子关系 / 章节归属
 *   reorder_node        调整同级节点顺序
 *   move_to_inbox       移入待整理区
 *   delete_node         删除既有节点（4.4「删除既有内容」恒高风险，撤销靠删前快照）
 *   create_relationship 新增语义关系
 *   create_reference    建立指向观点主位置的轻量引用（relationship_type='references'）
 */
export type CanvasChangeOpType =
  | 'create_chapter' | 'rename_chapter' | 'reorder_chapter'
  | 'create_claim' | 'create_question' | 'rewrite_node' | 'convert_node_kind'
  | 'append_material' | 'merge_materials' | 'fuse_materials'
  | 'move_material' | 'rewrite_material'
  | 'move_node' | 'reorder_node' | 'move_to_inbox' | 'delete_node'
  | 'create_relationship' | 'create_reference';

export const CHANGE_OP_TYPES: CanvasChangeOpType[] = [
  'create_chapter', 'rename_chapter', 'reorder_chapter',
  'create_claim', 'create_question', 'rewrite_node', 'convert_node_kind',
  'append_material', 'merge_materials', 'fuse_materials', 'move_material', 'rewrite_material',
  'move_node', 'reorder_node', 'move_to_inbox', 'delete_node',
  'create_relationship', 'create_reference',
];

/** 操作类型 → 中文短描述（变更摘要 / 驳回原因措辞用，全部面向模型与用户）。 */
export const OP_LABEL_CN: Record<CanvasChangeOpType, string> = {
  create_chapter: '新建章节',
  rename_chapter: '修改章节标题',
  reorder_chapter: '调整章节顺序',
  create_claim: '新增观点',
  create_question: '新增问题',
  rewrite_node: '改写陈述',
  convert_node_kind: '观点与问题转换',
  append_material: '补充材料',
  merge_materials: '融合材料',
  fuse_materials: '融合改写材料',
  move_material: '移动材料',
  rewrite_material: '改写材料',
  move_node: '移动节点',
  reorder_node: '调整节点顺序',
  move_to_inbox: '移入待整理区',
  delete_node: '删除节点',
  create_relationship: '新增语义关系',
  create_reference: '建立轻量引用',
};

/** 新建对象类操作（有 ref、执行时分配真实 id）。 */
export const CREATE_OP_TYPES: CanvasChangeOpType[] = [
  'create_chapter', 'create_claim', 'create_question',
  'append_material', 'create_relationship', 'create_reference',
];

/** 新建「大纲节点」（观点 / 问题）的两种操作——落库形态同为 1 簇 + 1 节点。 */
export const CREATE_NODE_OP_TYPES: CanvasChangeOpType[] = ['create_claim', 'create_question'];

/**
 * 操作内容：一张扁平表，字段全部可选，各 op 必填哪些由校验器按类型强制
 * （PRD 13.12 第 3 层——说明书可以被忽略，表格漏一格就交不上去）。
 */
export interface CanvasChangeOpContent {
  /** 观点陈述 / 问题陈述 / 章节标题 / 材料正文。 */
  text?: string;
  /**
   * 材料的积木（补充 / 改写 / 融合材料）：主题标题 + 五种形态之一，是材料内容的事实源；
   * content 纯文本由它压平生成。结构填坏了降级为文本积木，不整批驳回（本期既定决策）。
   */
  block?: MaterialBlockInput;
  /** 材料角色（证据 / 例子 / 定义 / 机制 / 步骤）。 */
  role?: MaterialRole;
  /** 语义关系类型（create_relationship）。 */
  relationType?: RelationshipType;
  /** 关系说明文字。 */
  label?: string;
  /** 关系 / 引用的另一端：既有簇 id 或计划内 ref。 */
  toRef?: string;
  /** 融合材料：被融合的材料 id（≥2）。merge_materials 须同属一个观点，fuse_materials 允许跨节点。 */
  materialIds?: string[];
  /** 转换目标形态（convert_node_kind）。 */
  nodeKind?: ClusterNodeKind;
  /** 排到哪个兄弟之后（既有簇 id 或计划内 ref）；缺省 = 追加到末尾。 */
  afterRef?: string;
  /** 该内容归纳自哪条消息（须在 sourceMessageIds 内）。 */
  sourceMessageId?: string;
}

/** 单条操作。reason 必填——每项写理由是提交纪律（PRD 13.7）。 */
export interface CanvasChangePlanOperation {
  op: CanvasChangeOpType;
  /** 涉及既有对象时的目标 id（簇 / 岛 / 材料，按 op 类型定）。 */
  targetId?: string;
  /** 新建对象的计划内临时代号，供后续操作引用。 */
  ref?: string;
  /** 挂载位置：既有对象 id 或计划内 ref。 */
  parentRef?: string;
  content?: CanvasChangeOpContent;
  reason: string;
}

/** 一份变更计划（= submit_canvas_change_plan 的输入，模型侧只填这四个字段）。 */
export interface CanvasChangePlan {
  /** 目标研究主题（projects.id）。 */
  topicId: string;
  /** 计划所依据的 projects.outline_version，原样抄自 read_outline。 */
  basedOnVersion: number;
  /** 本次提炼依据的消息 id，由系统验真（须属于本会话）。 */
  sourceMessageIds: string[];
  operations: CanvasChangePlanOperation[];
}

// ── 规范化与指纹 ────────────────────────────────────────────────────────────────

/** 键排序后的稳定 JSON（同 research/actionId 的 stableStringify 口径：键序不同不得产生不同指纹）。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

/** 去掉 undefined / 空串 / 空数组，让「没填」与「填了空」指向同一份规范形。 */
function compact<T extends object>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') {
      const t = v.trim();
      if (t.length) out[k] = t;
      continue;
    }
    if (Array.isArray(v)) {
      if (v.length) out[k] = v;
      continue;
    }
    if (typeof v === 'object') {
      const inner = compact(v as object);
      if (Object.keys(inner).length) out[k] = inner;
      continue;
    }
    out[k] = v;
  }
  return out as Partial<T>;
}

/**
 * 规范化：裁空白、丢空字段、消息 id 去重排序。**不做校验**（那是校验器的事），
 * 只保证「语义相同的两份计划算出同一个指纹」。操作顺序即执行顺序，不得重排。
 */
export function normalizeChangePlan(plan: CanvasChangePlan): CanvasChangePlan {
  return {
    topicId: plan.topicId.trim(),
    basedOnVersion: plan.basedOnVersion,
    sourceMessageIds: [...new Set(plan.sourceMessageIds.map(id => id.trim()).filter(Boolean))].sort(),
    operations: plan.operations.map(op => ({
      op: op.op,
      ...compact({
        targetId: op.targetId,
        ref: op.ref,
        parentRef: op.parentRef,
        content: op.content ? compact(op.content) : undefined,
      }),
      reason: (op.reason ?? '').trim(),
    })) as CanvasChangePlanOperation[],
  };
}

/**
 * planId = 系统对规范化计划算的确定性指纹（PRD 13.10：模型不得生成任何 id）。
 * 同一份计划无论提交几次、崩溃恢复后模型重跑再产同一份，指纹恒等 → 执行器据此认出重复提交。
 *
 * 哈希沿用仓库既有的 FNV-1a（research/actionId），但拼两段取 64 bit：单段 32 bit 在
 * 「一个用户一生的计划数」下碰撞概率虽低，代价却是**返回另一份 ChangeSet 的现状**，不划算。
 */
export function planIdOf(plan: CanvasChangePlan): string {
  const canonical = stableStringify(normalizeChangePlan(plan));
  return `plan_${fnv1a(canonical)}${fnv1a(`${canonical.length}:${canonical}`)}`;
}
