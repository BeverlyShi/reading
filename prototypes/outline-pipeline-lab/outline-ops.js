/**
 * outline-ops.js — 大纲数据结构与纯函数操作（不碰 DOM、不碰 localStorage）
 *
 * 大纲是一片森林：parentId=null 的节点 = 根 = 岛；兄弟按 order 排序。
 * 所有 id 由本文件生成（o1/o2… 与 b1/b2…），模型只允许引用代码给出的别名。
 */

export const BLOCK_ROLES = ['evidence', 'example', 'definition', 'mechanism', 'step'];
export const BLOCK_FORMS = ['verbatim', 'distilled'];

export const ROLE_LABEL = {
  evidence: '证据',
  example: '例子',
  definition: '定义',
  mechanism: '机制',
  step: '步骤',
};
export const FORM_LABEL = { verbatim: '逐字', distilled: '提炼' };
export const RELATION_LABEL = {
  new_island: '新岛',
  sibling_of: '兄弟',
  same_as: '同一结论',
  child_of: '子话题',
  parent_of: '上位概念',
};

export function createOutline() {
  return { nodes: [], seq: 0, blockSeq: 0 };
}

export function cloneOutline(outline) {
  return JSON.parse(JSON.stringify(outline));
}

export function isEmpty(outline) {
  return outline.nodes.length === 0;
}

function allocNodeId(outline) {
  outline.seq += 1;
  return `o${outline.seq}`;
}

function allocBlockId(outline) {
  outline.blockSeq += 1;
  return `b${outline.blockSeq}`;
}

export function getNode(outline, id) {
  return outline.nodes.find(n => n.id === id) || null;
}

export function childrenOf(outline, parentId) {
  return outline.nodes.filter(n => n.parentId === parentId).sort((a, b) => a.order - b.order);
}

export function rootsOf(outline) {
  return childrenOf(outline, null);
}

export function isLeaf(outline, id) {
  return outline.nodes.every(n => n.parentId !== id);
}

export function depthOf(outline, id) {
  let d = 0;
  let cur = getNode(outline, id);
  while (cur && cur.parentId) {
    d += 1;
    cur = getNode(outline, cur.parentId);
  }
  return d;
}

/** 该节点所在岛的根 id */
export function islandRootOf(outline, id) {
  let cur = getNode(outline, id);
  while (cur && cur.parentId) cur = getNode(outline, cur.parentId);
  return cur ? cur.id : null;
}

function nextOrder(outline, parentId) {
  const sibs = childrenOf(outline, parentId);
  return sibs.length === 0 ? 0 : Math.max(...sibs.map(s => s.order)) + 1;
}

export function clearNewFlags(outline) {
  outline.nodes.forEach(n => { n.flags.isNew = false; });
}

export function makeBlock(outline, raw) {
  return {
    id: allocBlockId(outline),
    role: BLOCK_ROLES.includes(raw?.role) ? raw.role : 'evidence',
    form: BLOCK_FORMS.includes(raw?.form) ? raw.form : 'distilled',
    content: String(raw?.content ?? '').trim(),
    source: String(raw?.source ?? '').trim(),
  };
}

export function makeNode(outline, { title, parentId, order, blocks }) {
  return {
    id: allocNodeId(outline),
    parentId: parentId ?? null,
    title: String(title ?? '').trim() || '（无标题）',
    blocks: (blocks || []).map(b => makeBlock(outline, b)),
    order: order ?? 0,
    flags: { isNew: true, userEdited: false },
  };
}

/* ── 标题树序列化（喂给定位段的唯一上下文，绝不带块内容） ───────────────── */

export function renderTitleTree(outline) {
  const lines = [];
  const walk = (parentId, depth) => {
    childrenOf(outline, parentId).forEach(n => {
      lines.push(`${'  '.repeat(depth)}- [${n.id}] ${n.title}`);
      walk(n.id, depth + 1);
    });
  };
  walk(null, 0);
  return lines.join('\n');
}

export function renderCandidateTree(candidate) {
  const lines = [];
  const walk = (parentTmp, depth) => {
    candidate.nodes.filter(n => (n.parent ?? null) === parentTmp).forEach(n => {
      lines.push(`${'  '.repeat(depth)}- (${n.tmp}) ${n.title}`);
      walk(n.tmp, depth + 1);
    });
  };
  walk(null, 0);
  return lines.join('\n');
}

/* ── Stage A 输出规整 ─────────────────────────────────────────────────── */

/** 把模型的 extract JSON 规整成候选子树；结构非法时抛错（由调用方记进 Trace） */
export function normalizeCandidate(json) {
  const rawNodes = Array.isArray(json?.nodes) ? json.nodes : null;
  if (!rawNodes || rawNodes.length === 0) throw new Error('提炼输出缺少 nodes 数组');

  const seen = new Set();
  const nodes = rawNodes.map((n, i) => {
    const tmp = String(n?.tmp ?? `n${i + 1}`);
    if (seen.has(tmp)) throw new Error(`提炼输出里 tmp 重复：${tmp}`);
    seen.add(tmp);
    return {
      tmp,
      parent: n?.parent == null || n.parent === '' ? null : String(n.parent),
      title: String(n?.title ?? '').trim() || '（无标题）',
      blocks: Array.isArray(n?.blocks) ? n.blocks : [],
    };
  });

  nodes.forEach(n => {
    if (n.parent !== null && !seen.has(n.parent)) {
      throw new Error(`节点 ${n.tmp} 的 parent「${n.parent}」不存在`);
    }
  });
  if (!nodes.some(n => n.parent === null)) throw new Error('提炼输出没有根节点（parent=null）');
  return { nodes };
}

/** 候选子树的根（常态只有一个；多根时全部返回） */
export function candidateRoots(candidate) {
  return candidate.nodes.filter(n => n.parent === null);
}

export function countCandidateBlocks(candidate) {
  return candidate.nodes.reduce((sum, n) => sum + (n.blocks?.length || 0), 0);
}

/**
 * 把候选子树（从 rootTmp 起的整棵）实例化进大纲，挂在 parentId 下。
 * 返回新建节点的 id 列表，[0] 为该子树根的 id。
 */
function instantiateSubtree(outline, candidate, rootTmp, parentId, order) {
  const created = [];
  const walk = (tmp, pid, ord) => {
    const src = candidate.nodes.find(n => n.tmp === tmp);
    const node = makeNode(outline, { title: src.title, parentId: pid, order: ord, blocks: src.blocks });
    outline.nodes.push(node);
    created.push(node.id);
    candidate.nodes
      .filter(n => n.parent === tmp)
      .forEach((child, i) => walk(child.tmp, node.id, i));
    return node.id;
  };
  walk(rootTmp, parentId, order);
  return created;
}

/* ── 状态机的代码侧执行（模型不碰） ───────────────────────────────────── */

/**
 * 按裁决结果把候选子树落进大纲。
 * @param {object} outline  会被直接修改（调用方负责先克隆/存快照）
 * @param {object} candidate  normalizeCandidate 的产物
 * @param {object} verdict  { relation, anchor, decision?, mergedBlocks? }
 * @returns {{ touched: string[], log: string[] }} touched = 本次创建/修改的节点 id
 */
export function applyPlacement(outline, candidate, verdict) {
  const relation = verdict.relation;
  const roots = candidateRoots(candidate);
  const touched = [];
  const log = [];

  const anchor = verdict.anchor ? getNode(outline, verdict.anchor) : null;
  if (relation !== 'new_island' && !anchor) {
    throw new Error(`挂载点 ${verdict.anchor} 不存在，无法执行 ${relation}`);
  }

  const attachAll = (parentId, label) => {
    roots.forEach(r => {
      const created = instantiateSubtree(outline, candidate, r.tmp, parentId, nextOrder(outline, parentId));
      touched.push(...created);
      log.push(`${label}：新建 ${created.length} 个节点，子树根 = ${created[0]}`);
    });
  };

  if (relation === 'new_island') {
    attachAll(null, '落为新岛（根层）');
  } else if (relation === 'sibling_of') {
    attachAll(anchor.parentId, `挂为 ${anchor.id}「${anchor.title}」的兄弟`);
  } else if (relation === 'child_of') {
    const wasLeaf = isLeaf(outline, anchor.id);
    attachAll(anchor.id, `挂到 ${anchor.id}「${anchor.title}」下`);
    log.push(wasLeaf
      ? `${anchor.id} 由叶子升级为父节点，它自己的 ${anchor.blocks.length} 个块原地不动`
      : `${anchor.id} 原本已有子节点，块与既有子节点均原地不动`);
  } else if (relation === 'parent_of') {
    // X 根占据 anchor 原来的位置，anchor 降为 X 根的子节点；两边的块都原地不动
    const slotParent = anchor.parentId;
    const slotOrder = anchor.order;
    const [primary, ...rest] = roots;
    const created = instantiateSubtree(outline, candidate, primary.tmp, slotParent, slotOrder);
    touched.push(...created);
    const newRootId = created[0];
    anchor.parentId = newRootId;
    anchor.order = nextOrder(outline, newRootId);
    touched.push(anchor.id);
    log.push(`新建 ${created.length} 个节点并插到 ${anchor.id} 原来的位置，${anchor.id}「${anchor.title}」降为 ${newRootId} 的子节点`);
    log.push(`${anchor.id} 自己的 ${anchor.blocks.length} 个块原地不动，新节点的块粘在新节点上`);
    rest.forEach(r => {
      const extra = instantiateSubtree(outline, candidate, r.tmp, slotParent, nextOrder(outline, slotParent));
      touched.push(...extra);
      log.push(`候选子树的第二个根 ${extra[0]} 无处反向挂载，按兄弟落在同层`);
    });
  } else if (relation === 'same_as') {
    const primary = roots[0];
    const merged = (verdict.mergedBlocks || []).map(b => makeBlock(outline, b));
    const before = anchor.blocks.length;
    anchor.blocks = merged;
    anchor.flags.isNew = true;
    touched.push(anchor.id);
    log.push(`${anchor.id}「${anchor.title}」的块由 ${before} 块替换为融合后的 ${merged.length} 块，X 的根节点被丢弃`);
    const kids = candidate.nodes.filter(n => n.parent === primary.tmp);
    kids.forEach(k => {
      const created = instantiateSubtree(outline, candidate, k.tmp, anchor.id, nextOrder(outline, anchor.id));
      touched.push(...created);
      log.push(`X 根下的子树「${k.title}」（${created.length} 个节点）改挂到 ${anchor.id} 下`);
    });
    if (kids.length === 0) log.push('X 根没有子节点，本次只发生材料合并，无结构变化');
    roots.slice(1).forEach(r => {
      const extra = instantiateSubtree(outline, candidate, r.tmp, anchor.parentId, nextOrder(outline, anchor.parentId));
      touched.push(...extra);
      log.push(`候选子树的第二个根 ${extra[0]} 与 ${anchor.id} 并非同一结论，按兄弟落在同层`);
    });
  } else {
    throw new Error(`未知关系：${relation}`);
  }

  touched.forEach(id => {
    const n = getNode(outline, id);
    if (n) n.flags.isNew = true;
  });
  return { touched: [...new Set(touched)], log };
}

/* ── 定位输出校验 ─────────────────────────────────────────────────────── */

const RELATIONS = ['new_island', 'sibling_of', 'same_as', 'child_of', 'parent_of'];

/**
 * 校验定位段输出。anchor 必须是真实存在的节点别名；
 * 任何不合规都按兜底纪律降级为 new_island（调用方把 downgrade 原因写进 Trace）。
 */
export function validateLocate(outline, json) {
  const relation = json?.relation;
  const anchor = json?.anchor == null || json.anchor === '' ? null : String(json.anchor);
  const reason = String(json?.reason ?? '').trim();

  if (!RELATIONS.includes(relation)) {
    return { relation: 'new_island', anchor: null, reason, downgraded: `relation「${relation}」不是五个合法值之一` };
  }
  if (relation === 'new_island') return { relation, anchor: null, reason, downgraded: null };
  if (!anchor) {
    return { relation: 'new_island', anchor: null, reason, downgraded: `${relation} 必须给 anchor，模型给了 null` };
  }
  if (!getNode(outline, anchor)) {
    return { relation: 'new_island', anchor: null, reason, downgraded: `anchor「${anchor}」不是大纲里真实存在的别名` };
  }
  return { relation, anchor, reason, downgraded: null };
}

export function validateMerge(json) {
  const decision = json?.decision === 'downgrade_to_sibling' ? 'downgrade_to_sibling' : 'merge';
  const blocks = Array.isArray(json?.mergedBlocks) ? json.mergedBlocks : [];
  const reason = String(json?.reason ?? '').trim();
  if (decision === 'merge' && blocks.length === 0) {
    return { decision: 'downgrade_to_sibling', mergedBlocks: [], reason, downgraded: 'merge 未给出 mergedBlocks，按安全阀降级为兄弟' };
  }
  return { decision, mergedBlocks: blocks, reason, downgraded: null };
}

/* ── 节点/块的手工编辑（大纲视图用） ─────────────────────────────────── */

export function renameNode(outline, id, title) {
  const n = getNode(outline, id);
  if (!n) return;
  n.title = title.trim() || n.title;
  n.flags.userEdited = true;
}

export function removeIsland(outline, rootId) {
  const doomed = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    outline.nodes.forEach(n => {
      if (n.parentId && doomed.has(n.parentId) && !doomed.has(n.id)) {
        doomed.add(n.id);
        grew = true;
      }
    });
  }
  outline.nodes = outline.nodes.filter(n => !doomed.has(n.id));
}

export function countNodes(outline) {
  return outline.nodes.length;
}
