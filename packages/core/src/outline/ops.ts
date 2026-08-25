/**
 * outline/ops.ts — 8 个原语的校验与应用，快照进、快照出的**纯函数**。
 *
 * 逻辑单源：app 渲染进程写库、测试、将来无头侧只读渲染，走的都是这一份实现，持久化只是薄适配。
 * 原子性：任何一条 op 非法 → 整批拒绝，返回 errors，快照原封不动（调用方拿到 null 就别落库）。
 * 报错一律说人话中文——这些话会原样回给 agent 看，它得据此改正重发。
 */
import type {
  OutlineAddOp,
  OutlineApplyResult,
  OutlineKind,
  OutlineLink,
  OutlineLinkKind,
  OutlineLinkOp,
  OutlineMergeOp,
  OutlineMoveOp,
  OutlineNode,
  OutlineOp,
  OutlineOpsContext,
  OutlineRemoveOp,
  OutlineSnapshot,
  OutlineSplitOp,
  OutlineUnlinkOp,
  OutlineUpdateOp,
} from './types.js';

/** 校验失败：被 applyOps 捕获后连同 op 序号拼成人话回给调用方。 */
class OpError extends Error {}

function fail(message: string): never {
  throw new OpError(message);
}

const KIND_LABEL: Record<OutlineKind, string> = {
  issue: '议题',
  claim: '观点',
  material: '材料',
};

interface WorkState {
  nodes: OutlineNode[];
  links: OutlineLink[];
  /** temp_id → 真实 id：同批后续 op 可以引用刚加出来的节点 */
  temp: Map<string, string>;
  topicId: string | null;
  ctx: OutlineOpsContext;
}

// ── 小工具 ──────────────────────────────────────────────────────────────────

function cloneNode(n: OutlineNode): OutlineNode {
  return { ...n, attrs: { ...n.attrs } };
}

function parentKey(parentId: string | null): string {
  return parentId ?? '\u0000root';
}

/** 同层节点，按 position 升序（Array.sort 稳定，position 打平时保持插入序）。 */
function siblings(state: WorkState, parentId: string | null): OutlineNode[] {
  return state.nodes.filter(n => n.parentId === parentId).sort((a, b) => a.position - b.position);
}

/** 每次应用后按同层重排为 0..n-1。 */
function reindex(state: WorkState): void {
  const groups = new Map<string, OutlineNode[]>();
  for (const n of state.nodes) {
    const key = parentKey(n.parentId);
    const list = groups.get(key);
    if (list) list.push(n);
    else groups.set(key, [n]);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.position - b.position);
    list.forEach((n, i) => {
      n.position = i;
    });
  }
}

/** temp_id 引用解析：同批加出来的节点用 temp_id 指代，这里换成真实 id。 */
function resolveRef(state: WorkState, ref: string): string {
  return state.temp.get(ref) ?? ref;
}

function findNode(state: WorkState, ref: string, what = '节点'): OutlineNode {
  const id = resolveRef(state, ref);
  const node = state.nodes.find(n => n.id === id);
  if (!node) fail(`找不到${what} ${ref}`);
  return node;
}

/** 父节点决定子节点的层级。 */
function childKindOf(parent: OutlineNode | null): OutlineKind {
  if (!parent) return 'issue';
  if (parent.kind === 'issue') return 'claim';
  if (parent.kind === 'claim') return 'material';
  return fail('材料下面不能再挂东西：大纲只有议题/观点/材料三层');
}

/**
 * 求一个插入位置：after_id 给了就插到它后面（必须是目标层的同层节点），
 * 否则排到末尾。返回的是待重排前的临时 position。
 */
function positionAfter(
  state: WorkState,
  parentId: string | null,
  afterRef: string | null | undefined,
  excludeId?: string
): number {
  const list = siblings(state, parentId).filter(n => n.id !== excludeId);
  if (afterRef === null || afterRef === undefined) {
    return list.length === 0 ? 0 : list[list.length - 1].position + 1;
  }
  const afterId = resolveRef(state, afterRef);
  const target = list.find(n => n.id === afterId);
  if (!target) fail(`after_id ${afterRef} 不在目标层级下，定不了位置`);
  return target.position + 0.5;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} 不能为空`);
  return value as string;
}

function currentTopicId(state: WorkState): string {
  const topicId = state.topicId ?? state.nodes[0]?.topicId ?? null;
  if (!topicId) fail('无法确定大纲所属主题：空大纲上加节点时请在 ctx 里给 topicId');
  return topicId;
}

/** 一条链接的规范序（无向，小 id 在前）。 */
function normalizePair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function sameLink(link: OutlineLink, a: string, b: string, kind: OutlineLinkKind): boolean {
  return link.aNodeId === a && link.bNodeId === b && link.kind === kind;
}

/** 一棵子树的全部 id（含自身）。 */
function subtreeIds(state: WorkState, rootId: string): Set<string> {
  const ids = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift() as string;
    for (const n of state.nodes) {
      if (n.parentId === cur && !ids.has(n.id)) {
        ids.add(n.id);
        queue.push(n.id);
      }
    }
  }
  return ids;
}

function dropNodes(state: WorkState, ids: Set<string>): void {
  state.nodes = state.nodes.filter(n => !ids.has(n.id));
  state.links = state.links.filter(l => !ids.has(l.aNodeId) && !ids.has(l.bNodeId));
}

// ── 8 个原语 ────────────────────────────────────────────────────────────────

function applyAdd(state: WorkState, op: OutlineAddOp): void {
  const parent = op.parent_id === null || op.parent_id === undefined
    ? null
    : findNode(state, op.parent_id, '父节点');
  const kind = childKindOf(parent);
  const text = requireText(op.text, '新节点的 text');

  if (kind !== 'claim' && op.body !== undefined && op.body !== null) {
    fail(`只有观点能带 body，${KIND_LABEL[kind]}不行`);
  }

  let sourceKind: OutlineNode['sourceKind'] = null;
  let sourceChunkId: string | null = null;
  let sourceLabel = '';
  if (kind === 'material') {
    const source = op.source;
    if (!source) {
      fail('材料必须带出处：source 里给 chunk_id（库内原文）或 label（自由出处）');
    }
    if ('chunk_id' in source) {
      const chunkId = requireText(source.chunk_id, '出处的 chunk_id');
      const resolved = state.ctx.resolveChunkLabel?.(chunkId) ?? null;
      if (!resolved) fail(`找不到原文片段 ${chunkId}，生成不了出处，请换一个或改用自由出处 label`);
      sourceKind = 'chunk';
      sourceChunkId = chunkId;
      sourceLabel = resolved.label;
    } else {
      sourceKind = 'free';
      sourceLabel = requireText(source.label, '出处的 label');
    }
  } else if (op.source) {
    fail(`只有材料能带出处，${KIND_LABEL[kind]}不行`);
  }

  const node: OutlineNode = {
    id: state.ctx.genId('node'),
    topicId: currentTopicId(state),
    parentId: parent?.id ?? null,
    kind,
    position: positionAfter(state, parent?.id ?? null, op.after_id),
    text,
    body: kind === 'claim' ? op.body ?? null : null,
    confidence: kind === 'claim' ? 'pending' : null,
    attrs: { ...(op.attrs ?? {}) },
    sourceKind,
    sourceChunkId,
    sourceLabel,
    canvasRegionId: null,
    canvasCardId: null,
  };
  state.nodes.push(node);
  if (op.temp_id) state.temp.set(op.temp_id, node.id);
}

function applyRemove(state: WorkState, op: OutlineRemoveOp): void {
  const node = findNode(state, op.node_id);
  dropNodes(state, subtreeIds(state, node.id));
}

function applyUpdate(state: WorkState, op: OutlineUpdateOp): void {
  const node = findNode(state, op.node_id);

  if (
    op.source !== undefined ||
    op.source_kind !== undefined ||
    op.source_chunk_id !== undefined ||
    op.source_label !== undefined
  ) {
    fail('出处锚点不可改，请删除后重新添加');
  }

  if (op.text !== undefined) node.text = requireText(op.text, 'text');
  if (op.body !== undefined) {
    if (node.kind !== 'claim') fail(`只有观点能带 body，${KIND_LABEL[node.kind]}不行`);
    node.body = op.body;
  }
  if (op.confidence !== undefined) {
    if (node.kind !== 'claim') fail(`只有观点有确信度，${KIND_LABEL[node.kind]}不行`);
    if (!['confirmed', 'doubtful', 'pending'].includes(op.confidence)) {
      fail(`确信度只能是 confirmed / doubtful / pending，收到 ${String(op.confidence)}`);
    }
    node.confidence = op.confidence;
  }
  // attrs 浅合并：agent 通常只发改动的那个键（比如 issue 的 template），整体替换会把别的键抹掉
  if (op.attrs !== undefined) node.attrs = { ...node.attrs, ...op.attrs };
}

function applyMove(state: WorkState, op: OutlineMoveOp): void {
  const node = findNode(state, op.node_id);
  const newParent =
    op.new_parent_id === undefined
      ? node.parentId === null
        ? null
        : findNode(state, node.parentId, '父节点')
      : op.new_parent_id === null
        ? null
        : findNode(state, op.new_parent_id, '父节点');
  const newParentId = newParent?.id ?? null;
  if (newParent?.kind === 'material') fail('只能在同一层内移动：材料下面不能再挂东西');
  const targetKind = childKindOf(newParent);
  if (targetKind !== node.kind) {
    fail(
      `只能在同一层内移动：${KIND_LABEL[node.kind]}挪到那个位置会变成${KIND_LABEL[targetKind]}`
    );
  }

  const position = positionAfter(state, newParentId, op.after_id, node.id);
  node.parentId = newParentId;
  node.position = position;
}

function applyMerge(state: WorkState, op: OutlineMergeOp): void {
  const into = findNode(state, op.into_node_id, '合并目标节点');
  const from = findNode(state, op.from_node_id, '被合并节点');
  if (into.id === from.id) fail('不能把节点合并到它自己');
  if (into.kind !== from.kind) {
    fail(
      `只能合并同层的东西：${KIND_LABEL[into.kind]}与${KIND_LABEL[from.kind]}合不到一起`
    );
  }
  if (into.kind === 'material') fail('材料不能合并，要去重请直接删掉多余的那条');

  // from 的子节点整体归入 into，排在 into 已有子节点后面
  const intoChildren = siblings(state, into.id);
  let next = intoChildren.length === 0 ? 0 : intoChildren[intoChildren.length - 1].position + 1;
  for (const child of siblings(state, from.id)) {
    child.parentId = into.id;
    child.position = next;
    next += 1;
  }

  // from 身上的链接迁到 into：迁完变成自链的丢掉，与 into 已有链接撞了的去重
  const kept: OutlineLink[] = [];
  for (const link of state.links) {
    if (link.aNodeId !== from.id && link.bNodeId !== from.id) {
      kept.push(link);
      continue;
    }
    const other = link.aNodeId === from.id ? link.bNodeId : link.aNodeId;
    if (other === into.id) continue; // into↔from 的链接，合并后成自链
    const [a, b] = normalizePair(into.id, other);
    if (kept.some(l => sameLink(l, a, b, link.kind))) continue;
    kept.push({ ...link, aNodeId: a, bNodeId: b });
  }
  // 先迁后去重会漏掉「迁过来的 vs 后面才轮到的原有链接」这一种撞法，再扫一遍收口
  const deduped: OutlineLink[] = [];
  for (const link of kept) {
    if (deduped.some(l => sameLink(l, link.aNodeId, link.bNodeId, link.kind))) continue;
    deduped.push(link);
  }
  state.links = deduped;

  if (op.new_text !== undefined) into.text = requireText(op.new_text, 'new_text');
  state.nodes = state.nodes.filter(n => n.id !== from.id);
}

function applySplit(state: WorkState, op: OutlineSplitOp): void {
  const node = findNode(state, op.node_id, '要拆分的节点');
  if (node.kind === 'material') fail('材料不能拆分');
  if (!Array.isArray(op.into) || op.into.length !== 2) {
    fail('拆分必须给恰好两份 into（各带 text 与 child_ids）');
  }
  if (state.links.some(l => l.aNodeId === node.id || l.bNodeId === node.id)) {
    fail('这个节点身上还有链接，拆分前请先 unlink（拆完两半该连哪半得你说了算）');
  }

  const children = siblings(state, node.id);
  const childIds = children.map(c => c.id);
  const assigned: string[] = [];
  for (const part of op.into) {
    requireText(part.text, '拆分后每一份的 text');
    if (!Array.isArray(part.child_ids)) fail('拆分的 child_ids 必须是数组（可以是空数组）');
    for (const ref of part.child_ids) {
      const id = resolveRef(state, ref);
      if (!childIds.includes(id)) fail(`${ref} 不是这个节点的子节点，分配不了`);
      if (assigned.includes(id)) fail(`子节点 ${ref} 被分配了两次`);
      assigned.push(id);
    }
  }
  const missing = childIds.filter(id => !assigned.includes(id));
  if (missing.length > 0) {
    fail(`还有 ${missing.length} 个子节点没被分配（不重不漏是硬要求）：${missing.join('、')}`);
  }

  // 两个新节点占住原节点的位置（原位插入，后面的兄弟顺次后移）
  const basePosition = node.position;
  const topicId = node.topicId;
  op.into.forEach((part, i) => {
    const fresh: OutlineNode = {
      id: state.ctx.genId('node'),
      topicId,
      parentId: node.parentId,
      kind: node.kind,
      position: basePosition + i * 0.25,
      text: part.text,
      body: null,
      confidence: node.kind === 'claim' ? 'pending' : null,
      // attrs 跟着走：issue 的模板选择在这里，丢了投影就得重选
      attrs: { ...node.attrs },
      sourceKind: null,
      sourceChunkId: null,
      sourceLabel: '',
      canvasRegionId: null,
      canvasCardId: null,
    };
    state.nodes.push(fresh);
    part.child_ids.forEach((ref, ci) => {
      const child = findNode(state, ref, '子节点');
      child.parentId = fresh.id;
      child.position = ci;
    });
  });

  state.nodes = state.nodes.filter(n => n.id !== node.id);
}

function applyLink(state: WorkState, op: OutlineLinkOp): void {
  const a = findNode(state, op.a, '链接一端');
  const b = findNode(state, op.b, '链接另一端');
  if (a.id === b.id) fail('不能把一个观点跟它自己连起来');
  if (a.kind !== 'claim' || b.kind !== 'claim') fail('链接只能连在观点与观点之间');
  if (op.kind !== 'conflict' && op.kind !== 'contrast') {
    fail(`链接类型只能是 conflict / contrast，收到 ${String(op.kind)}`);
  }
  const [x, y] = normalizePair(a.id, b.id);
  if (state.links.some(l => sameLink(l, x, y, op.kind))) {
    fail('这两个观点之间已经有同类链接了');
  }
  state.links.push({
    id: state.ctx.genId('link'),
    topicId: a.topicId,
    aNodeId: x,
    bNodeId: y,
    kind: op.kind,
    note: op.note ?? '',
  });
}

function applyUnlink(state: WorkState, op: OutlineUnlinkOp): void {
  const [x, y] = normalizePair(resolveRef(state, op.a), resolveRef(state, op.b));
  const before = state.links.length;
  state.links = state.links.filter(l => !sameLink(l, x, y, op.kind));
  if (state.links.length === before) fail('这两个观点之间没有这种链接，解除不了');
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 校验 + 应用一体：整批要么全生效、要么全不生效。
 * 出错即刻停下（后续 op 建立在失败那条之上，接着算没有意义），errors 里是那一条的人话说明。
 */
export function applyOps(
  snapshot: OutlineSnapshot,
  ops: OutlineOp[],
  ctx: OutlineOpsContext
): OutlineApplyResult {
  const state: WorkState = {
    nodes: snapshot.nodes.map(cloneNode),
    links: snapshot.links.map(l => ({ ...l })),
    temp: new Map(),
    topicId: ctx.topicId ?? snapshot.nodes[0]?.topicId ?? null,
    ctx,
  };

  if (!Array.isArray(ops) || ops.length === 0) {
    return { snapshot: null, errors: ['这一批没有任何操作，至少给一条'] };
  }

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    try {
      switch (op.op) {
        case 'add':
          applyAdd(state, op);
          break;
        case 'remove':
          applyRemove(state, op);
          break;
        case 'update':
          applyUpdate(state, op);
          break;
        case 'move':
          applyMove(state, op);
          break;
        case 'merge':
          applyMerge(state, op);
          break;
        case 'split':
          applySplit(state, op);
          break;
        case 'link':
          applyLink(state, op);
          break;
        case 'unlink':
          applyUnlink(state, op);
          break;
        default:
          fail(`不认识的操作 ${String((op as { op: string }).op)}`);
      }
      reindex(state);
    } catch (e) {
      if (e instanceof OpError) {
        return { snapshot: null, errors: [`第 ${i + 1} 条操作（${String(op.op)}）：${e.message}`] };
      }
      throw e;
    }
  }

  reindex(state);
  return { snapshot: { nodes: state.nodes, links: state.links }, errors: null };
}
