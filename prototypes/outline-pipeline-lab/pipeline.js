/**
 * pipeline.js — 管线编排（两种模式，对应方案 3.2 状态机 + 3.2.2 两段式判定）
 *
 * - 三阶段（triple）：A 提炼（蒙眼，不看大纲）→ B 定位（只喂标题树）→ C 融合（仅 same_as）→ 代码侧落位。
 * - 单阶段（single）：提炼+定位合成一次调用（标题树与 QA 原料一起喂）→ C 融合（仅 same_as）→ 代码侧落位。
 *
 * 两种模式共用融合段与代码侧执行，差别只在前半程；产品终态是单阶段，三阶段保留做 A/B 对比。
 * 本文件不碰 DOM 也不碰 localStorage：输入一份大纲，输出新大纲 + 一条完整 trace，
 * 便于用脚本单测状态机五个分支。
 */

import {
  cloneOutline, isEmpty, clearNewFlags, getNode, renderTitleTree, renderCandidateTree,
  normalizeCandidate, candidateRoots, countCandidateBlocks, applyPlacement,
  validateLocate, validateMerge, rootsOf, isLeaf, ROLE_LABEL, FORM_LABEL, RELATION_LABEL,
} from './outline-ops.js';
import { callModel as defaultCallModel, parseJsonLoose } from './llm.js';

export const STAGE_LABEL = { extract: '提炼', locate: '定位', merge: '融合', combined: '提炼+定位' };

/** 顶栏分段控件与左栏运行指示灯都读这份定义 */
export const PIPELINE_MODES = [
  {
    key: 'single', label: '单阶段', flow: '提炼+定位 → 融合',
    hint: '提炼与定位合成一次调用：模型看着现有标题树做提炼，仅 same_as 才追加融合',
    stages: ['combined', 'merge'],
  },
  {
    key: 'triple', label: '三阶段', flow: '提炼 → 定位 → 融合',
    hint: '蒙眼提炼 → 只喂标题树定位 → 仅 same_as 才融合，三次独立调用',
    stages: ['extract', 'locate', 'merge'],
  },
];

export const DEFAULT_MODE = 'single';

function excerpt(text, n = 40) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function renderBlocksForMerge(blocks) {
  if (!blocks || blocks.length === 0) return '（无材料块）';
  return blocks.map((b, i) =>
    `${i + 1}. [${ROLE_LABEL[b.role] || b.role}·${FORM_LABEL[b.form] || b.form}] ${b.content}\n   来源：${b.source || '（未给）'}`
  ).join('\n');
}

export function buildLocateUser(outline, candidate) {
  return [
    '## 当前大纲的标题树（方括号内是节点别名，anchor 只能从中选）',
    renderTitleTree(outline) || '（空）',
    '',
    '## 本次新提炼出的候选子树 X（圆括号内是临时编号，不是 anchor）',
    renderCandidateTree(candidate),
    '',
    '请判断 X 应挂在哪、以什么关系挂，只输出 JSON。',
  ].join('\n');
}

export function buildMergeUser(anchorNode, candidateRoot) {
  return [
    `## 已有节点 A：[${anchorNode.id}] ${anchorNode.title}`,
    renderBlocksForMerge(anchorNode.blocks),
    '',
    `## 新提炼节点 X（根）：${candidateRoot.title}`,
    renderBlocksForMerge(candidateRoot.blocks),
    '',
    '请复核两者是否为同一句判断，并给出合并后的完整块列表，只输出 JSON。',
  ].join('\n');
}

/** 单阶段的 user：标题树（只有标题，绝不带块）+ QA 原料 */
export function buildCombinedUser(outline, material) {
  const head = isEmpty(outline)
    ? [
      '## 当前大纲的标题树',
      '（当前大纲为空——这是第一次提炼，relation 必须为 new_island，anchor 必须为 null）',
    ]
    : [
      '## 当前大纲的标题树（方括号内是节点别名，anchor 只能从中选；这里只给标题，不给材料块）',
      renderTitleTree(outline),
    ];
  return [
    ...head,
    '',
    '## 本次原料（QA）',
    material,
    '',
    '请先提炼出候选子树 X，再判断它挂在哪、以什么关系挂，只输出 JSON。',
  ].join('\n');
}

function newStage(key) {
  return {
    key, label: STAGE_LABEL[key],
    system: '', user: '', reasoning: '', raw: '',
    parsed: null, parseError: null, apiError: null,
    verdict: [], ms: 0, usage: null, mocked: false,
    skipped: false, skipReason: '',
  };
}

/** 把一次模型调用的结果抄进 stage（成功与否都抄，Trace 要看得见原始输出） */
function absorb(stage, res) {
  stage.ms = res.ms;
  stage.usage = res.usage;
  stage.raw = res.raw;
  stage.reasoning = res.reasoning;
  stage.mocked = !!res.mocked;
  stage.payload = res.payload;
  if (res.error) stage.apiError = res.error;
}

/** 建一次运行的上下文：next 是待修改的大纲副本，run 是 Trace 记录 */
function createCtx({ mode, outline, material, prompts, settings, onStage, callModel }) {
  const next = cloneOutline(outline);
  clearNewFlags(next);
  const run = {
    id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    mode,
    materialExcerpt: excerpt(material, 48),
    material,
    model: settings.model,
    thinking: settings.thinking,
    mock: settings.mock,
    stages: [],
    summary: '',
    failed: false,
    touched: [],
  };
  return {
    mode, before: outline, next, run, material, prompts, settings, onStage, callModel,
    mockCtx: {
      material,
      findAlias: title => (next.nodes.find(n => n.title === title)?.id ?? null),
      firstRoot: () => (rootsOf(next)[0]?.id ?? null),
    },
  };
}

/** 失败收尾：大纲一律不动，返回调用方传进来的那一份 */
function fail(ctx, stage, message) {
  ctx.run.failed = true;
  ctx.run.summary = `【${stage.label}】失败：${message}`;
  return { outline: ctx.before, run: ctx.run };
}

/**
 * 融合段（两种模式共用）：仅 same_as 触发，判定为其余四支时不加载任何块内容。
 * @returns {{ ok: boolean, stage, error?, mergedBlocks?, verdict? }}
 */
async function stageMerge(ctx, verdict, roots) {
  const { next, run, prompts, settings, onStage, callModel, mockCtx } = ctx;
  const c = newStage('merge');
  run.stages.push(c);

  if (verdict.relation !== 'same_as') {
    c.skipped = true;
    c.skipReason = `判定为 ${verdict.relation}，按 3.2.2 不加载任何块内容，代码侧无损挂载`;
    c.verdict = ['跳过融合：块合并当且仅当 same_as'];
    return { ok: true, stage: c, mergedBlocks: null, verdict };
  }

  onStage?.('merge', 'start');
  const anchorNode = getNode(next, verdict.anchor);
  c.system = prompts.merge;
  c.user = buildMergeUser(anchorNode, roots[0]);
  const res = await callModel({ stage: 'merge', system: c.system, user: c.user, settings, mockCtx });
  absorb(c, res);
  if (!res.ok) {
    c.verdict = ['调用失败，本次运行中止，大纲未做任何改动'];
    onStage?.('merge', 'done');
    return { ok: false, stage: c, error: res.error };
  }
  try {
    c.parsed = parseJsonLoose(c.raw);
  } catch (err) {
    c.parseError = err.message;
    c.verdict = ['解析失败，本次运行中止，大纲未做任何改动'];
    onStage?.('merge', 'done');
    return { ok: false, stage: c, error: err.message };
  }

  const m = validateMerge(c.parsed);
  let mergedBlocks = null;
  let nextVerdict = verdict;
  if (m.downgraded) c.verdict.push(`⚠ ${m.downgraded}`);
  if (m.decision === 'merge') {
    mergedBlocks = m.mergedBlocks;
    c.verdict.push(`裁决 merge：${anchorNode.id} 的 ${anchorNode.blocks.length} 块 + X 根的 ${roots[0].blocks.length} 块 → 合并为 ${mergedBlocks.length} 块`);
  } else {
    c.verdict.push('裁决 downgrade_to_sibling（安全阀）：标题像但材料不是一回事，改按 sibling_of 处理、不合并');
    nextVerdict = { ...verdict, relation: 'sibling_of' };
  }
  if (m.reason) c.verdict.push(`模型理由：${m.reason}`);
  onStage?.('merge', 'done');
  return { ok: true, stage: c, mergedBlocks, verdict: nextVerdict };
}

/** 代码侧执行（两种模式共用）：五个分支全在 outline-ops 里，模型不碰 */
function stageApply(ctx, candidate, verdict, mergedBlocks) {
  const { next, run } = ctx;
  const applyStage = { key: 'apply', label: '代码侧执行', verdict: [], skipped: false };
  const anchorBefore = verdict.anchor ? getNode(next, verdict.anchor) : null;
  const anchorWasLeaf = anchorBefore ? isLeaf(next, anchorBefore.id) : false;
  try {
    const { touched, log } = applyPlacement(next, candidate, { ...verdict, mergedBlocks });
    run.touched = touched;
    applyStage.verdict = log;
    if (verdict.relation === 'child_of' && anchorWasLeaf) {
      applyStage.verdict.push(`（${anchorBefore.id} 此前是叶子，本次升级为父节点）`);
    }
    applyStage.verdict.push(`本次共 ${touched.length} 个节点打上「新」标`);
  } catch (err) {
    const tail = newStage('extract');
    tail.label = '代码侧执行';
    tail.parseError = err.message;
    run.stages.push(tail);
    run.failed = true;
    run.summary = `代码侧执行失败：${err.message}`;
    return { ok: false };
  }
  run.stages.push(applyStage);

  const anchorNow = verdict.anchor ? getNode(next, verdict.anchor) : null;
  run.summary = `${RELATION_LABEL[verdict.relation]}（${verdict.relation}）`
    + (anchorNow ? ` → ${anchorNow.id}「${anchorNow.title}」` : '')
    + `，动了 ${run.touched.length} 个节点`;
  run.relation = verdict.relation;
  run.anchor = verdict.anchor ?? null;
  return { ok: true };
}

/** 把定位裁决写成 Trace 里的人话（两种模式共用） */
function describeVerdict(outline, stage, verdict) {
  if (verdict.downgraded) {
    stage.verdict.push(`⚠ 校验未过：${verdict.downgraded} → 按兜底纪律降级为 new_island`);
  }
  const anchorNode = verdict.anchor ? getNode(outline, verdict.anchor) : null;
  stage.verdict.push(
    `判定 ${verdict.relation}（${RELATION_LABEL[verdict.relation]}）`
    + (anchorNode ? `，挂载点 = ${anchorNode.id}「${anchorNode.title}」` : '，无挂载点')
  );
  if (verdict.reason) stage.verdict.push(`模型理由：${verdict.reason}`);
}

/**
 * 三阶段管线：A 提炼 → B 定位 → C 融合 → 代码侧落位。
 * @param {object} args
 *   outline    当前大纲（不会被修改；返回新的一份）
 *   material   原料文本
 *   prompts    { extract, locate, merge, combined }
 *   settings   { apiKey, model, thinking, mock }
 *   onStage    (key, phase) => void，phase: 'start' | 'done'
 *   callModel  可注入（测试时替换）
 * @returns {{ outline, run }}
 */
export async function runPipeline({ outline, material, prompts, settings, onStage, callModel = defaultCallModel }) {
  const ctx = createCtx({ mode: 'triple', outline, material, prompts, settings, onStage, callModel });
  const { next, run, mockCtx } = ctx;

  /* ── Stage A 提炼 ───────────────────────────────────────────────── */
  const a = newStage('extract');
  run.stages.push(a);
  onStage?.('extract', 'start');
  a.system = prompts.extract;
  a.user = material;
  {
    const res = await callModel({ stage: 'extract', system: a.system, user: a.user, settings, mockCtx });
    absorb(a, res);
    if (!res.ok) {
      a.verdict = ['调用失败，本次运行中止，大纲未做任何改动'];
      onStage?.('extract', 'done');
      return fail(ctx, a, res.error);
    }
  }

  let candidate;
  try {
    a.parsed = parseJsonLoose(a.raw);
    candidate = normalizeCandidate(a.parsed);
  } catch (err) {
    a.parseError = err.message;
    a.verdict = ['解析失败，本次运行中止，大纲未做任何改动'];
    onStage?.('extract', 'done');
    return fail(ctx, a, err.message);
  }
  const roots = candidateRoots(candidate);
  a.verdict = [
    `提炼出候选子树 X：${candidate.nodes.length} 个节点、${countCandidateBlocks(candidate)} 个材料块、${roots.length} 个根`,
    `X 的根：${roots.map(r => `「${r.title}」`).join('、')}`,
  ];
  onStage?.('extract', 'done');

  /* ── Stage B 定位（大纲非空才跑） ──────────────────────────────── */
  const b = newStage('locate');
  run.stages.push(b);
  let verdict;
  if (isEmpty(next)) {
    b.skipped = true;
    b.skipReason = '当前大纲为空 → 按状态机直接落新岛，不调模型';
    b.verdict = ['跳过定位：大纲为空，X 直接落为新岛'];
    verdict = { relation: 'new_island', anchor: null, reason: '大纲为空（代码侧直接判定）' };
  } else {
    onStage?.('locate', 'start');
    b.system = prompts.locate;
    b.user = buildLocateUser(next, candidate);
    const res = await callModel({ stage: 'locate', system: b.system, user: b.user, settings, mockCtx });
    absorb(b, res);
    if (!res.ok) {
      b.verdict = ['调用失败，本次运行中止，大纲未做任何改动'];
      onStage?.('locate', 'done');
      return fail(ctx, b, res.error);
    }
    try {
      b.parsed = parseJsonLoose(b.raw);
    } catch (err) {
      b.parseError = err.message;
      b.verdict = ['解析失败，本次运行中止，大纲未做任何改动'];
      onStage?.('locate', 'done');
      return fail(ctx, b, err.message);
    }
    verdict = validateLocate(next, b.parsed);
    describeVerdict(next, b, verdict);
    onStage?.('locate', 'done');
  }

  /* ── Stage C 融合（仅 same_as 才跑） ───────────────────────────── */
  const merged = await stageMerge(ctx, verdict, roots);
  if (!merged.ok) return fail(ctx, merged.stage, merged.error);

  /* ── 代码侧执行 ───────────────────────────────────────────────── */
  if (!stageApply(ctx, candidate, merged.verdict, merged.mergedBlocks).ok) {
    return { outline: ctx.before, run };
  }
  return { outline: next, run };
}

/**
 * 单阶段管线：提炼+定位一次调用 → C 融合（仅 same_as）→ 代码侧落位。
 * 参数与返回值同 runPipeline，用的是 prompts.combined。
 */
export async function runSinglePipeline({ outline, material, prompts, settings, onStage, callModel = defaultCallModel }) {
  const ctx = createCtx({ mode: 'single', outline, material, prompts, settings, onStage, callModel });
  const { next, run, mockCtx } = ctx;
  const emptyBefore = isEmpty(next);

  /* ── 提炼+定位（一次调用） ─────────────────────────────────────── */
  const s = newStage('combined');
  run.stages.push(s);
  onStage?.('combined', 'start');
  s.system = prompts.combined;
  s.user = buildCombinedUser(next, material);
  {
    const res = await callModel({ stage: 'combined', system: s.system, user: s.user, settings, mockCtx });
    absorb(s, res);
    if (!res.ok) {
      s.verdict = ['调用失败，本次运行中止，大纲未做任何改动'];
      onStage?.('combined', 'done');
      return fail(ctx, s, res.error);
    }
  }

  let candidate;
  try {
    s.parsed = parseJsonLoose(s.raw);
    candidate = normalizeCandidate(s.parsed);
  } catch (err) {
    s.parseError = err.message;
    s.verdict = ['解析失败，本次运行中止，大纲未做任何改动'];
    onStage?.('combined', 'done');
    return fail(ctx, s, err.message);
  }
  const roots = candidateRoots(candidate);
  s.verdict.push(
    `提炼出候选子树 X：${candidate.nodes.length} 个节点、${countCandidateBlocks(candidate)} 个材料块、${roots.length} 个根`,
    `X 的根：${roots.map(r => `「${r.title}」`).join('、')}`,
  );
  if (emptyBefore) {
    s.verdict.push('当前大纲为空：user 里已注明，代码侧同样只接受 new_island（给了 anchor 也会被校验掉）');
  }

  // 校验与降级复用三阶段那套：anchor 必须是真实别名，否则一律降级 new_island
  const verdict = validateLocate(next, s.parsed);
  describeVerdict(next, s, verdict);
  onStage?.('combined', 'done');

  /* ── 融合（仅 same_as 才跑） ───────────────────────────────────── */
  const merged = await stageMerge(ctx, verdict, roots);
  if (!merged.ok) return fail(ctx, merged.stage, merged.error);

  /* ── 代码侧执行 ───────────────────────────────────────────────── */
  if (!stageApply(ctx, candidate, merged.verdict, merged.mergedBlocks).ok) {
    return { outline: ctx.before, run };
  }
  return { outline: next, run };
}

/** 按模式挑编排（app.js 用） */
export function runByMode(mode, args) {
  return mode === 'triple' ? runPipeline(args) : runSinglePipeline(args);
}
