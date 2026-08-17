/**
 * canvas/changeCard.ts — 变更回执 → 对话里的结果卡载荷（大纲 2.0 · 阶段 4）
 *
 * 纯函数一件：把执行器的 ChangePlanResult + 提交的计划 + 一份大纲骨架，翻成 UI 直接能渲的
 * OutlineChangeCard。**这里是唯一把 id 翻成人话的地方**——卡片随消息落库，几个月后回看时
 * 那些簇 id 早已换了内容甚至被删掉，落一份当时的陈述句才是「用户看得懂的历史」。
 *
 * 骨架的时机口径：调用方在提交之后读一次。
 *   - 待确认（awaiting_confirm）一个字节都没写进大纲，读到的就是**改动前**的原样，
 *     正好用来渲「当前位置 / 改写前 / 将被删掉的内容」这三样预览；
 *   - 已执行（applied）读到的是改动后的样子，但那一档只需要「改了什么」的摘要，
 *     新值本来就在计划里，不依赖骨架。
 * 一份计划不会既有已执行又有待确认（风险整批判定），所以两种时机不会互相污染。
 */

import type { OutlineChangeCard, OutlineChangeItem } from '../agentV2/protocol';
import {
  OP_LABEL_CN,
  type CanvasChangeOpType, type CanvasChangePlan, type CanvasChangePlanOperation,
} from './changePlan';
import type { ChangeOpOutcome, ChangePlanResult } from './changeSetExecutor';
import type { OutlineSkeleton, OutlineSkeletonNode } from './outlineRead';

/** 待整理区在卡片上的称呼（同大纲侧栏措辞）。 */
const INBOX_LABEL = '待整理区';

/** 找不到对象时的兜底：宁可说「不在大纲里」，也不留一个空格子让用户以为没改动。 */
const MISSING_LABEL = '（已不在大纲里）';

const KIND_LABEL = { claim: '观点', question: '问题' } as const;

/** 大纲骨架的按 id 索引（陈述句 / 所属章节 / 材料数 / 章节名）。 */
interface OutlineIndex {
  nodeText: Map<string, string>;
  nodeKind: Map<string, string>;
  nodeChapter: Map<string, string>;
  nodeMaterials: Map<string, number>;
  chapterTitle: Map<string, string>;
}

function indexOf(skeleton: OutlineSkeleton | null): OutlineIndex {
  const index: OutlineIndex = {
    nodeText: new Map(), nodeKind: new Map(), nodeChapter: new Map(),
    nodeMaterials: new Map(), chapterTitle: new Map(),
  };
  if (!skeleton) return index;
  const walk = (node: OutlineSkeletonNode, chapter: string) => {
    index.nodeText.set(node.id, node.text);
    index.nodeKind.set(node.id, KIND_LABEL[node.kind] ?? KIND_LABEL.claim);
    index.nodeChapter.set(node.id, chapter);
    index.nodeMaterials.set(node.id, node.materials);
    for (const child of node.children ?? []) walk(child, chapter);
  };
  for (const chapter of skeleton.chapters) {
    index.chapterTitle.set(chapter.id, chapter.title);
    for (const node of chapter.nodes) walk(node, chapter.title);
  }
  for (const node of skeleton.inbox) walk(node, INBOX_LABEL);
  return index;
}

/** 一个 id / 计划内 ref 指向的位置：章节说章节名，节点说「挂在某条陈述下」。 */
function positionOf(
  ref: string | undefined, plan: CanvasChangePlan, index: OutlineIndex,
): string | undefined {
  if (!ref) return undefined;
  // 计划内新建的对象此刻还没有真实 id，只能按代号回计划里取它的文本
  const created = plan.operations.find(operation => operation.ref === ref);
  if (created) {
    const text = created.content?.text?.trim() ?? '';
    return created.op === 'create_chapter' ? `新建章节「${text}」` : `新增节点「${text}」之下`;
  }
  const chapter = index.chapterTitle.get(ref);
  if (chapter) return chapter;
  const node = index.nodeText.get(ref);
  if (node) return `「${node}」之下`;
  return MISSING_LABEL;
}

/** 操作对象：新建类说新内容，其余按 targetId 回查当前陈述 / 章节名。 */
function targetOf(
  operation: CanvasChangePlanOperation, plan: CanvasChangePlan, index: OutlineIndex,
): string {
  const text = operation.content?.text?.trim() ?? '';
  // 材料类操作按新协议优先装在积木里（content.text 常缺席），预览取积木的主题标题兜底
  const blockTitle = operation.content?.block?.title?.trim() ?? '';
  switch (operation.op) {
    case 'create_chapter':
    case 'create_claim':
    case 'create_question':
      return text;
    case 'append_material':
      return text || blockTitle;
    case 'merge_materials':
      return `${operation.content?.materialIds?.length ?? 0} 条重复材料`;
    case 'fuse_materials':
      return `${operation.content?.materialIds?.length ?? 0} 条材料融合为 1 条`;
    case 'move_material':
    case 'rewrite_material':
      // 材料正文不在骨架里（骨架只带条数），说不出是哪一条的内容，只报操作对象
      return '1 条材料';
    case 'create_relationship':
    case 'create_reference': {
      const from = positionOf(operation.parentRef, plan, index) ?? MISSING_LABEL;
      const to = positionOf(operation.content?.toRef, plan, index) ?? MISSING_LABEL;
      return `${from} → ${to}`;
    }
    default: {
      const id = operation.targetId ?? '';
      return index.chapterTitle.get(id) ?? index.nodeText.get(id) ?? MISSING_LABEL;
    }
  }
}

/** 一条操作的预览三件套（当前位置→建议位置 / 改写前→改写后 / 被删内容）。 */
function previewOf(
  operation: CanvasChangePlanOperation, plan: CanvasChangePlan, index: OutlineIndex,
): Partial<OutlineChangeItem> {
  const id = operation.targetId ?? '';
  const text = operation.content?.text?.trim() ?? '';
  switch (operation.op) {
    case 'rewrite_node':
      return { before: index.nodeText.get(id) ?? MISSING_LABEL, after: text };
    case 'rename_chapter':
      return { before: index.chapterTitle.get(id) ?? MISSING_LABEL, after: text };
    case 'convert_node_kind':
      return {
        before: index.nodeKind.get(id) ?? KIND_LABEL.claim,
        after: KIND_LABEL[operation.content?.nodeKind ?? 'claim'] ?? KIND_LABEL.claim,
      };
    case 'merge_materials':
    case 'rewrite_material': {
      // 同 targetOf：新协议下材料内容多装在积木里，预览退而取主题标题
      const after = text || (operation.content?.block?.title?.trim() ?? '');
      return after ? { after } : {};
    }
    case 'fuse_materials': {
      // 融合既改内容又换落点，两样都得报：只报一样，用户看不出材料被搬走了
      const after = text || (operation.content?.block?.title?.trim() ?? '');
      const toPosition = positionOf(operation.parentRef, plan, index) ?? MISSING_LABEL;
      return after ? { after, toPosition } : { toPosition };
    }
    case 'move_material':
      return { toPosition: positionOf(operation.parentRef, plan, index) ?? MISSING_LABEL };
    case 'move_node':
      return {
        fromPosition: index.nodeChapter.get(id) ?? MISSING_LABEL,
        toPosition: positionOf(operation.parentRef, plan, index) ?? INBOX_LABEL,
      };
    case 'move_to_inbox':
      return {
        fromPosition: index.nodeChapter.get(id) ?? MISSING_LABEL,
        toPosition: INBOX_LABEL,
      };
    case 'delete_node': {
      const statement = index.nodeText.get(id);
      if (!statement) return { removed: MISSING_LABEL };
      const materials = index.nodeMaterials.get(id) ?? 0;
      return { removed: materials > 0 ? `${statement}（连同 ${materials} 条材料）` : statement };
    }
    default:
      return {};
  }
}

function itemOf(
  outcome: ChangeOpOutcome, plan: CanvasChangePlan, index: OutlineIndex,
): OutlineChangeItem {
  const operation = plan.operations[outcome.seq];
  const label = OP_LABEL_CN[outcome.op as CanvasChangeOpType] ?? outcome.op;
  if (!operation) {
    // 计划与回执对不上（理论上不会：seq 就是 operations 的下标），只报类型不编内容
    return { seq: outcome.seq, label, risk: outcome.risk, target: '', reason: outcome.reason };
  }
  return {
    seq: outcome.seq,
    label,
    risk: outcome.risk,
    target: targetOf(operation, plan, index),
    reason: outcome.reason,
    ...(outcome.riskNote ? { riskNote: outcome.riskNote } : {}),
    ...previewOf(operation, plan, index),
  };
}

/**
 * 结果卡载荷。整批驳回 / 已撤销的重复提交都返回 null——前者由模型在对话里解释，
 * 后者没有任何可操作的东西，出一张卡只会让用户以为又改了一次。
 */
export function buildOutlineChangeCard(
  plan: CanvasChangePlan,
  result: ChangePlanResult,
  skeleton: OutlineSkeleton | null,
): OutlineChangeCard | null {
  if (result.status !== 'applied' && result.status !== 'awaiting_confirm') return null;
  const outcomes = [...result.executed, ...result.pending].sort((a, b) => a.seq - b.seq);
  if (outcomes.length === 0) return null;

  const index = indexOf(skeleton);
  const items = outcomes.map(outcome => itemOf(outcome, plan, index));
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);

  return {
    planId: result.planId,
    topicId: plan.topicId,
    status: result.status,
    groups: [...counts.entries()].map(([label, count]) => ({ label, count })),
    items,
    ...(result.duplicate ? { duplicate: true } : {}),
  };
}
