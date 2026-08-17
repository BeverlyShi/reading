/**
 * canvas/changePlanValidate.ts — 变更计划校验器（大纲 2.0 · 阶段 2b）
 *
 * PRD 13.12 第 4 层：真正不能违反的规矩不靠 prompt。对象验真、消息归属、版本一致、结构闭合
 * 全部在这里强制，且**整批过 / 整批驳回**——半份计划写进大纲，比不写更难收拾。
 *
 * 驳回原因是给模型看的（中文 + 结构化 code），措辞按「哪一条、哪里不对、该怎么办」写，
 * 模型据此修正后重新提交（计划内容变了，指纹自然也变，不会撞上重复提交的幂等回执）。
 *
 * 纯函数：现状由调用方读成 OutlineSnapshot 传入，本层零 IO。
 */

import {
  CREATE_NODE_OP_TYPES, OP_LABEL_CN,
  type CanvasChangeOpType, type CanvasChangePlan,
} from './changePlan';
import type { OutlineSnapshot } from './changeSetStore';
import { flattenMaterialBlock, normalizeMaterialBlock } from './materialBlock';
import { REL_TYPES, type CanvasCluster } from './types';

/** 计划内新建对象的类型——引用位置要求什么类型，靠它对账。 */
export type ChangeRefKind = 'island' | 'cluster' | 'material' | 'edge';

/**
 * 岛内节点树的嵌套上限（8/16 规则 4.2 的四层：研究主题 → 章节 → 一级节点 → 二级节点）。
 * 挂在章节下的节点算第 1 层，它的子节点算第 2 层，到此为止。
 */
export const MAX_CLUSTER_DEPTH = 2;

export interface ChangePlanRejection {
  /** 操作在计划中的序号（0-based）；整份计划级别的问题为 null。 */
  seq: number | null;
  op: CanvasChangeOpType | null;
  code:
    | 'version_conflict' | 'message_not_in_session' | 'unknown_op' | 'missing_reason'
    | 'missing_field' | 'target_not_found' | 'ref_conflict' | 'ref_unresolved'
    | 'ref_kind_mismatch' | 'invalid_value' | 'cycle' | 'empty_plan'
    | 'depth_exceeded' | 'material_on_branch';
  message: string;
}

export interface ChangePlanValidation {
  ok: boolean;
  rejections: ChangePlanRejection[];
  /** 版本冲突时带上当前版本，模型可重读大纲再提（PRD 13.7 rejected 契约）。 */
  currentVersion: number;
  /** ref → 新建对象类型，供风险重算与执行器判断「这是本计划刚建的」。 */
  refKinds: Map<string, ChangeRefKind>;
}

export interface ChangePlanValidateContext {
  /** 本会话的消息 id 全集（由调用方查好传入，本层不查库）。 */
  sessionMessageIds: string[];
}

/** 某个簇的全部后代簇 id（移动父节点时后代全部计入影响面 / 挂载成环判定共用）。 */
export function descendantClusterIds(clusters: CanvasCluster[], rootId: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const c of clusters) {
    if (!c.parentClusterId) continue;
    const arr = childrenOf.get(c.parentClusterId) ?? [];
    arr.push(c.id);
    childrenOf.set(c.parentClusterId, arr);
  }
  const out = new Set<string>();
  const stack = [...(childrenOf.get(rootId) ?? [])];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    stack.push(...(childrenOf.get(id) ?? []));
  }
  return out;
}

/** 新建类操作的 ref 落哪种对象。 */
export function refKindOf(op: CanvasChangeOpType): ChangeRefKind | null {
  if (op === 'create_chapter') return 'island';
  if (CREATE_NODE_OP_TYPES.includes(op)) return 'cluster';
  if (op === 'append_material') return 'material';
  if (op === 'create_relationship' || op === 'create_reference') return 'edge';
  return null;
}

/**
 * 校验一份计划。整批过或整批驳回；驳回时把**全部**问题一次列清，别让模型来回试。
 */
export function validateChangePlan(
  plan: CanvasChangePlan,
  snapshot: OutlineSnapshot,
  ctx: ChangePlanValidateContext,
): ChangePlanValidation {
  const rejections: ChangePlanRejection[] = [];
  const refKinds = new Map<string, ChangeRefKind>();
  const islandIds = new Set(snapshot.islands.map(i => i.id));
  const clusterById = new Map(snapshot.clusters.map(c => [c.id, c]));
  const materialById = new Map(snapshot.materials.map(m => [m.id, m]));
  const sessionMessageIds = new Set(ctx.sessionMessageIds);

  const reject = (
    seq: number | null, op: CanvasChangeOpType | null, code: ChangePlanRejection['code'], message: string,
  ) => { rejections.push({ seq, op, code, message }); };

  // 1) 版本：对不上整批不执行，附当前版本供模型重读后修正（PRD 13.10）
  if (plan.basedOnVersion !== snapshot.outlineVersion) {
    reject(null, null, 'version_conflict',
      `计划依据的大纲版本 ${plan.basedOnVersion} 已过期（当前 ${snapshot.outlineVersion}）：`
      + '大纲在你读取之后被改过，请重新读取大纲再提交这份计划。');
  }

  // 2) 消息归属：圈定范围必须真属于本会话
  for (const id of plan.sourceMessageIds) {
    if (!sessionMessageIds.has(id)) {
      reject(null, null, 'message_not_in_session',
        `消息 ${id} 不属于本次会话：sourceMessageIds 必须原样抄自本会话的消息 id，不能自行编造或跨会话取用。`);
    }
  }

  if (plan.operations.length === 0) {
    reject(null, null, 'empty_plan', '计划里没有任何操作：不需要改动大纲时不要提交计划。');
  }

  // 3) 逐条：必填字段、对象存在性、ref 闭合与类型
  plan.operations.forEach((operation, seq) => {
    const op = operation.op;
    const label = OP_LABEL_CN[op];
    if (!label) {
      reject(seq, null, 'unknown_op', `第 ${seq + 1} 条操作的类型「${String(op)}」不在支持的操作清单里。`);
      return;
    }
    const need = (cond: boolean, code: ChangePlanRejection['code'], msg: string) => {
      if (!cond) reject(seq, op, code, `第 ${seq + 1} 条（${label}）${msg}`);
      return cond;
    };
    if (!operation.reason?.trim()) {
      reject(seq, op, 'missing_reason', `第 ${seq + 1} 条（${label}）缺少变更理由：每条操作都必须写清为什么这么改。`);
    }

    // 引用解析：既有对象 id 或**此前**声明过的 ref（定义先于使用 ⇒ 引用天然无环）
    const resolveRef = (
      value: string, field: string, allow: ChangeRefKind[],
    ): ChangeRefKind | null => {
      const kind = refKinds.get(value);
      if (kind) {
        if (!allow.includes(kind)) {
          reject(seq, op, 'ref_kind_mismatch',
            `第 ${seq + 1} 条（${label}）的 ${field} 指向的新建对象类型不对：这里需要${allow.map(describeKind).join(' 或 ')}。`);
          return null;
        }
        return kind;
      }
      const existing: ChangeRefKind | null =
        islandIds.has(value) ? 'island'
          : clusterById.has(value) ? 'cluster'
            : materialById.has(value) ? 'material' : null;
      if (!existing) {
        reject(seq, op, 'ref_unresolved',
          `第 ${seq + 1} 条（${label}）的 ${field}「${value}」既不是大纲里已有的对象，也不是本计划前面声明过的临时代号。`);
        return null;
      }
      if (!allow.includes(existing)) {
        reject(seq, op, 'ref_kind_mismatch',
          `第 ${seq + 1} 条（${label}）的 ${field} 指向的对象类型不对：这里需要${allow.map(describeKind).join(' 或 ')}。`);
        return null;
      }
      return existing;
    };

    const requireTargetCluster = (): CanvasCluster | null => {
      if (!need(!!operation.targetId, 'missing_field', '缺少 targetId：要改哪个既有观点 / 问题必须点名。')) return null;
      const cluster = clusterById.get(operation.targetId!);
      if (!cluster) {
        reject(seq, op, 'target_not_found',
          `第 ${seq + 1} 条（${label}）的 targetId「${operation.targetId}」在本研究主题的大纲里不存在。`);
        return null;
      }
      return cluster;
    };
    const requireTargetIsland = (): boolean => {
      if (!need(!!operation.targetId, 'missing_field', '缺少 targetId：要改哪个章节必须点名。')) return false;
      if (!islandIds.has(operation.targetId!)) {
        reject(seq, op, 'target_not_found',
          `第 ${seq + 1} 条（${label}）的 targetId「${operation.targetId}」不是本研究主题的章节。`);
        return false;
      }
      return true;
    };
    const text = operation.content?.text?.trim() ?? '';
    /**
     * 材料写得出内容吗：正文或积木有一个能出文字就算。积木**结构**填错不驳回（降级为文本积木
     * 保住内容，本期既定决策）；只有两处都空 = 这条操作根本没内容可写，才按缺字段驳回。
     */
    const materialText = (): string => {
      if (text) return text;
      const block = normalizeMaterialBlock(operation.content?.block);
      return block ? flattenMaterialBlock(block) : '';
    };

    switch (op) {
      case 'create_chapter':
        need(!!operation.ref, 'missing_field', '缺少 ref：新建对象必须给一个计划内临时代号，后面的操作才引用得到。');
        need(!!text, 'missing_field', '缺少 content.text：章节标题不能为空。');
        break;
      case 'rename_chapter':
        requireTargetIsland();
        need(!!text, 'missing_field', '缺少 content.text：新的章节标题不能为空。');
        break;
      case 'reorder_chapter':
        requireTargetIsland();
        if (operation.content?.afterRef) resolveRef(operation.content.afterRef, 'content.afterRef', ['island']);
        break;
      case 'create_claim':
      case 'create_question':
        need(!!operation.ref, 'missing_field', '缺少 ref：新建对象必须给一个计划内临时代号。');
        need(!!text, 'missing_field', '缺少 content.text：观点 / 问题必须是一句能独立成立的完整陈述。');
        if (need(!!operation.parentRef, 'missing_field', '缺少 parentRef：新节点要放进哪个章节或挂在哪个节点下必须点名。')) {
          resolveRef(operation.parentRef!, 'parentRef', ['island', 'cluster']);
        }
        break;
      case 'rewrite_node':
        requireTargetCluster();
        need(!!text, 'missing_field', '缺少 content.text：改写后的陈述不能为空。');
        break;
      case 'convert_node_kind': {
        const cluster = requireTargetCluster();
        const kind = operation.content?.nodeKind;
        if (need(kind === 'claim' || kind === 'question', 'missing_field',
          '缺少 content.nodeKind：转换目标只能是 claim 或 question。')) {
          if (cluster && (cluster.nodeKind ?? 'claim') === kind) {
            reject(seq, op, 'invalid_value',
              `第 ${seq + 1} 条（${label}）的目标本来就是${kind === 'question' ? '问题' : '观点'}，这条转换没有意义。`);
          }
        }
        break;
      }
      case 'append_material':
        need(!!operation.ref, 'missing_field', '缺少 ref：新建对象必须给一个计划内临时代号。');
        need(!!materialText(), 'missing_field',
          '缺少材料内容：content.block（带主题标题的积木）或 content.text 至少要给一个。');
        if (need(!!operation.parentRef, 'missing_field', '缺少 parentRef：材料必须挂在某个观点下。')) {
          resolveRef(operation.parentRef!, 'parentRef', ['cluster']);
        }
        if (operation.content?.sourceMessageId
          && !plan.sourceMessageIds.includes(operation.content.sourceMessageId)) {
          reject(seq, op, 'invalid_value',
            `第 ${seq + 1} 条（${label}）的 content.sourceMessageId 不在本次提炼的 sourceMessageIds 里。`);
        }
        break;
      case 'merge_materials': {
        const ids = operation.content?.materialIds ?? [];
        if (need(ids.length >= 2, 'missing_field', '缺少 content.materialIds：融合材料至少要点名两条既有材料。')) {
          const missing = ids.filter(id => !materialById.has(id));
          if (missing.length) {
            reject(seq, op, 'target_not_found',
              `第 ${seq + 1} 条（${label}）的材料 ${missing.join('、')} 不存在。`);
          } else {
            const owners = new Set(ids.map(id => materialById.get(id)!.clusterId));
            if (owners.size > 1) {
              reject(seq, op, 'invalid_value',
                `第 ${seq + 1} 条（${label}）的材料分属不同观点：只有同一个观点下的重复材料才允许融合。`);
            }
            if (operation.targetId && !ids.includes(operation.targetId)) {
              reject(seq, op, 'invalid_value',
                `第 ${seq + 1} 条（${label}）的 targetId 必须是 materialIds 里的一条（融合后由它承接内容）。`);
            }
          }
        }
        break;
      }
      case 'fuse_materials': {
        const ids = operation.content?.materialIds ?? [];
        if (need(ids.length >= 2, 'missing_field', '缺少 content.materialIds：融合材料至少要点名两条既有材料。')) {
          const missing = ids.filter(id => !materialById.has(id));
          if (missing.length) {
            reject(seq, op, 'target_not_found',
              `第 ${seq + 1} 条（${label}）的材料 ${missing.join('、')} 不存在。`);
          } else if (operation.targetId && !ids.includes(operation.targetId)) {
            // 跨节点是本操作的存在理由，所以**刻意不查**这几条材料是否同属一个观点
            reject(seq, op, 'invalid_value',
              `第 ${seq + 1} 条（${label}）的 targetId 必须是 materialIds 里的一条（融合后由它承接内容）。`);
          }
        }
        if (need(!!operation.parentRef, 'missing_field', '缺少 parentRef：融合后的材料要落在哪个节点必须点名。')) {
          resolveRef(operation.parentRef!, 'parentRef', ['cluster']);
        }
        // 内容必给，不像 merge_materials 那样退回拼接：拼接出来的不是融合，是两段话摞在一起
        need(!!materialText(), 'missing_field',
          '缺少融合后的材料内容：融合不是把两条原文拼起来，必须给出重新综合后的 content.block（或 content.text）。');
        break;
      }
      case 'move_material': {
        if (need(!!operation.targetId, 'missing_field', '缺少 targetId：要搬哪条既有材料必须点名。')
          && !materialById.has(operation.targetId!)) {
          reject(seq, op, 'target_not_found',
            `第 ${seq + 1} 条（${label}）的 targetId「${operation.targetId}」不是本研究主题里的一条材料。`);
        }
        if (need(!!operation.parentRef, 'missing_field', '缺少 parentRef：材料要搬到哪个节点下必须点名。')) {
          resolveRef(operation.parentRef!, 'parentRef', ['cluster']);
        }
        break;
      }
      case 'rewrite_material': {
        if (need(!!operation.targetId, 'missing_field', '缺少 targetId：要改写哪条既有材料必须点名。')
          && !materialById.has(operation.targetId!)) {
          reject(seq, op, 'target_not_found',
            `第 ${seq + 1} 条（${label}）的 targetId「${operation.targetId}」不是本研究主题里的一条材料。`);
        }
        need(!!materialText(), 'missing_field',
          '缺少改写后的材料内容：content.block（带主题标题的积木）或 content.text 至少要给一个。');
        break;
      }
      case 'move_node':
      case 'move_to_inbox': {
        const cluster = requireTargetCluster();
        const parentRef = operation.parentRef;
        if (op === 'move_node') {
          need(!!parentRef, 'missing_field', '缺少 parentRef：要移到哪个章节或哪个节点下必须点名。');
        }
        if (parentRef) {
          const kind = resolveRef(parentRef, 'parentRef', ['island', 'cluster']);
          if (kind === 'cluster' && cluster) {
            // 挂到自己或自己的后代下 = 把子树从大纲上摘下来，恒拒
            if (parentRef === cluster.id || descendantClusterIds(snapshot.clusters, cluster.id).has(parentRef)) {
              reject(seq, op, 'cycle',
                `第 ${seq + 1} 条（${label}）会把节点挂到它自己或它的后代下面，大纲会成环。`);
            }
          }
        } else if (op === 'move_to_inbox' && !snapshot.islands.some(i => i.kind === 'inbox')) {
          reject(seq, op, 'missing_field',
            `第 ${seq + 1} 条（${label}）：本研究主题还没有待整理区，请改用 parentRef 指定一个目标章节。`);
        }
        break;
      }
      case 'reorder_node':
        requireTargetCluster();
        if (operation.content?.afterRef) resolveRef(operation.content.afterRef, 'content.afterRef', ['cluster']);
        break;
      case 'delete_node': {
        const cluster = requireTargetCluster();
        // 带子节点的整棵删掉，撤销要还原整棵树、且用户很可能只想删这一个 —— 一律先让模型
        // 把子节点移走再删（PRD 非目标：AI 未经确认删除用户既有内容，此处更进一步不做隐式连坐）
        if (cluster && descendantClusterIds(snapshot.clusters, cluster.id).size > 0) {
          reject(seq, op, 'invalid_value',
            `第 ${seq + 1} 条（${label}）的目标下面还挂着子节点：请先把子节点移到别处，再删除它本身。`);
        }
        break;
      }
      case 'create_relationship':
      case 'create_reference': {
        need(!!operation.ref, 'missing_field', '缺少 ref：新建对象必须给一个计划内临时代号。');
        const from = operation.parentRef;
        const to = operation.content?.toRef;
        if (need(!!from, 'missing_field', '缺少 parentRef：关系的起点节点必须点名。')) {
          resolveRef(from!, 'parentRef', ['cluster']);
        }
        if (need(!!to, 'missing_field', '缺少 content.toRef：关系的终点节点必须点名。')) {
          resolveRef(to!, 'content.toRef', ['cluster']);
        }
        if (from && to && from === to) {
          reject(seq, op, 'invalid_value', `第 ${seq + 1} 条（${label}）的起点与终点是同一个节点。`);
        }
        if (op === 'create_relationship') {
          const relationType = operation.content?.relationType;
          need(!!relationType && REL_TYPES.includes(relationType), 'missing_field',
            `缺少 content.relationType：语义关系类型只能是 ${REL_TYPES.join(' / ')} 之一。`);
        } else if (operation.content?.relationType && operation.content.relationType !== 'references') {
          reject(seq, op, 'invalid_value',
            `第 ${seq + 1} 条（${label}）的 content.relationType 只能是 references（轻量引用）。`);
        }
        break;
      }
      default:
        reject(seq, null, 'unknown_op', `第 ${seq + 1} 条操作的类型不在支持的操作清单里。`);
    }

    // ref 登记放在本条校验之后：同一条里 ref 不能引用自己
    const kind = refKindOf(op);
    if (operation.ref && kind) {
      if (refKinds.has(operation.ref) || islandIds.has(operation.ref)
        || clusterById.has(operation.ref) || materialById.has(operation.ref)) {
        reject(seq, op, 'ref_conflict',
          `第 ${seq + 1} 条（${label}）的临时代号「${operation.ref}」重复或与既有对象 id 撞车，请换一个。`);
      } else {
        refKinds.set(operation.ref, kind);
      }
    }
  });

  // 4) 结构纪律：层数上限与「材料只挂叶子」。放在最后、且只在前面全过时才查——
  //    引用都还没闭合时推演终态，只会派生出一堆指向幽灵节点的二次驳回，反而盖住真正的问题。
  if (rejections.length === 0) checkStructureDiscipline(plan, snapshot, refKinds, reject);

  return {
    ok: rejections.length === 0,
    rejections,
    currentVersion: snapshot.outlineVersion,
    refKinds,
  };
}

/**
 * 层数与叶子规则（8/16 规则 4.2 / 4.5），增量口径：按操作顺序把计划推演一遍，
 * 只追究**本计划触及的**节点——存量的超深树与非叶子材料不迁移、也不追溯（本期既定决策）。
 *
 * 推演只关心三件事：谁挂在谁下面、谁有几个子节点、谁有几条材料。节点键既可以是既有簇 id，
 * 也可以是计划内的临时代号（新建的节点此刻还没有真实 id）。
 */
function checkStructureDiscipline(
  plan: CanvasChangePlan,
  snapshot: OutlineSnapshot,
  refKinds: Map<string, ChangeRefKind>,
  reject: (
    seq: number | null, op: CanvasChangeOpType | null, code: ChangePlanRejection['code'], message: string,
  ) => void,
): void {
  const islandIds = new Set(snapshot.islands.map(i => i.id));
  const clusterById = new Map(snapshot.clusters.map(c => [c.id, c]));
  /** 节点键 → 父节点键；null = 直接挂在章节（或待整理区）下。 */
  const parentOf = new Map<string, string | null>();
  const childrenOf = new Map<string, Set<string>>();
  const materialCount = new Map<string, number>();
  const materialCluster = new Map<string, string>();
  /** 本计划触及的节点：本次新建、被移动、被挂了子节点、材料有增减的。 */
  const touched = new Set<string>();
  /** 新建节点的陈述句，驳回文案里指名道姓用（既有节点用簇标题）。 */
  const refText = new Map<string, string>();

  const attach = (key: string, parent: string | null) => {
    parentOf.set(key, parent);
    if (!parent) return;
    const set = childrenOf.get(parent) ?? new Set<string>();
    set.add(key);
    childrenOf.set(parent, set);
  };
  const detach = (key: string) => {
    const parent = parentOf.get(key);
    if (parent) childrenOf.get(parent)?.delete(key);
  };
  const addMaterial = (clusterKey: string, delta: number) => {
    materialCount.set(clusterKey, Math.max(0, (materialCount.get(clusterKey) ?? 0) + delta));
    touched.add(clusterKey);
  };

  for (const cluster of snapshot.clusters) attach(cluster.id, cluster.parentClusterId ?? null);
  for (const material of snapshot.materials) {
    materialCluster.set(material.id, material.clusterId);
    materialCount.set(material.clusterId, (materialCount.get(material.clusterId) ?? 0) + 1);
  }

  /** 挂载点 → 父节点键：指向章节即顶层（null），指向节点即挂在它下面。 */
  const parentKeyOf = (parentRef: string): string | null => {
    const kind = refKinds.get(parentRef);
    if (kind === 'island' || (!kind && islandIds.has(parentRef))) return null;
    return parentRef;
  };
  const depthOf = (key: string | null): number => {
    let depth = 0;
    let cur = key;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      depth += 1;
      cur = parentOf.get(cur) ?? null;
    }
    return depth;
  };
  /** 子树高度：叶子为 0，有一层子节点为 1。seen 防的是存量脏数据里的父子成环。 */
  const heightOf = (key: string, seen = new Set<string>()): number => {
    if (seen.has(key)) return 0;
    seen.add(key);
    let height = 0;
    for (const child of childrenOf.get(key) ?? []) height = Math.max(height, heightOf(child, seen) + 1);
    return height;
  };
  const nameOf = (key: string): string =>
    refText.get(key) ?? clusterById.get(key)?.title ?? key;
  const rejectDepth = (
    seq: number, op: CanvasChangeOpType, level: number, tail: string,
  ) => {
    reject(seq, op, 'depth_exceeded',
      `第 ${seq + 1} 条（${OP_LABEL_CN[op]}）会让节点落到章节内的第 ${level} 层：`
      + `一个章节内最多 ${MAX_CLUSTER_DEPTH} 层节点（章节 → 一级节点 → 二级节点）。${tail}`);
  };

  plan.operations.forEach((operation, seq) => {
    switch (operation.op) {
      case 'create_claim':
      case 'create_question': {
        const parent = parentKeyOf(operation.parentRef!);
        const depth = depthOf(parent) + 1;
        if (depth > MAX_CLUSTER_DEPTH) {
          rejectDepth(seq, operation.op, depth,
            '请把它挂到更浅的位置，或把这一层的细节写进上一层节点的材料里。');
        }
        refText.set(operation.ref!, operation.content?.text?.trim() ?? operation.ref!);
        attach(operation.ref!, parent);
        touched.add(operation.ref!);
        if (parent) touched.add(parent);
        break;
      }
      case 'move_node':
      case 'move_to_inbox': {
        const target = operation.targetId!;
        const parent = operation.op === 'move_to_inbox' && !operation.parentRef
          ? null
          : parentKeyOf(operation.parentRef!);
        const level = depthOf(parent) + 1 + heightOf(target);
        if (level > MAX_CLUSTER_DEPTH) {
          rejectDepth(seq, operation.op, level,
            '这棵子树整体会被压到超出上限的深度：请挂到更浅的位置，或先把它的子节点重新组织。');
        }
        detach(target);
        attach(target, parent);
        touched.add(target);
        if (parent) touched.add(parent);
        break;
      }
      case 'delete_node': {
        const target = operation.targetId!;
        detach(target);
        parentOf.delete(target);
        materialCount.delete(target);
        touched.delete(target);
        break;
      }
      case 'append_material':
        addMaterial(operation.parentRef!, 1);
        break;
      case 'move_material': {
        const from = materialCluster.get(operation.targetId!);
        if (from) addMaterial(from, -1);
        addMaterial(operation.parentRef!, 1);
        materialCluster.set(operation.targetId!, operation.parentRef!);
        break;
      }
      case 'merge_materials': {
        const ids = operation.content?.materialIds ?? [];
        const owner = materialCluster.get(ids[0] ?? '');
        if (owner) addMaterial(owner, -(ids.length - 1));
        break;
      }
      case 'fuse_materials': {
        // 跨节点：每条材料各自从原节点上减一，融合结果只在落点加一。这笔账必须记准——
        // 少减一条就会让「材料被融走、同时挂上子节点」的叶子虚报 material_on_branch，整批驳回
        const ids = operation.content?.materialIds ?? [];
        for (const id of ids) {
          const from = materialCluster.get(id);
          if (from) addMaterial(from, -1);
        }
        addMaterial(operation.parentRef!, 1);
        const keep = operation.targetId ?? ids[0];
        for (const id of ids) {
          if (id === keep) materialCluster.set(id, operation.parentRef!);
          else materialCluster.delete(id);
        }
        break;
      }
      default:
        break;
    }
  });

  for (const key of touched) {
    if (!parentOf.has(key)) continue;
    const children = childrenOf.get(key)?.size ?? 0;
    const materials = materialCount.get(key) ?? 0;
    if (children === 0 || materials === 0) continue;
    reject(null, null, 'material_on_branch',
      `节点「${nameOf(key)}」在本次计划执行后有 ${children} 个子节点，却仍挂着 ${materials} 条材料：`
      + '材料只能挂在最末端的叶子节点上。请在同一份计划里把这些材料移动（move_material）'
      + '或改写（rewrite_material）到新的叶子节点上，旧材料不得留在父节点上，也不得凭空丢失。');
  }
}

function describeKind(kind: ChangeRefKind): string {
  return kind === 'island' ? '章节' : kind === 'cluster' ? '观点 / 问题' : kind === 'material' ? '材料' : '语义关系';
}

/** 校验结论 → 一行中文汇总（回执 summary 与日志共用）。 */
export function describeRejections(rejections: ChangePlanRejection[]): string {
  return rejections.map(r => r.message).join('\n');
}
