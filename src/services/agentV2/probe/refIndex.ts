/**
 * probe/refIndex.ts — 可引用资源全集 + ref 真值校验（BEV-361）
 *
 * 需求 §2：「ref 是程序在输入上下文中提供、可校验的资源引用；模型不得自行生成 ID」。
 * 协议层的 assertProbeDecision 只校验外形（它被 recovery 与 persistDecision 共用，拿不到
 * 上下文），真值校验只能放在有 ProbeContext 的这里。
 *
 * 剔除必须外发事件而不是静静吃掉：「模型编造资源 ID」是最需要被计量的模型行为。
 */

import { parseRef, type ProbeContext, type ScopeTarget } from '../protocol';

export interface RefIndexEntry {
  ref: string;
  label: string;
  type: ScopeTarget['type'];
  /**
   * BEV-380：书目类条目（current_book/named_book）的正文语言，仅供 payload 渲染时
   * 加语言标注用；不参与真值校验，不会流入 validateTargets 产出的 ScopeTarget
   * （那里只取 type/ref/label，见下方 validateTargets）。
   */
  language?: 'zh' | 'en';
}

export type RefRejectionReason = 'unknown_ref' | 'type_mismatch';

export interface RefRejection {
  ref: string;
  reason: RefRejectionReason;
}

export interface ValidateTargetsResult {
  kept: ScopeTarget[];
  /** 需要外发 probe_ref_rejected 的记录：unknown_ref 已剔除，type_mismatch 已按索引改正 */
  rejections: RefRejection[];
}

/**
 * 摘要 referents 的 targetRef 没带类型，按 ref 前缀反推。
 * chapter 不在 ScopeTarget 的类型枚举内（需求 §2 只有 selected_text / current_book /
 * prior_turn / named_book / current_topic），故章节不能作为 target —— 需要限定到章节时
 * 由模型把章节名写进 resolvedQuestion，target 用当前书（见 systemPrompt）。
 */
function typeFromRef(ref: string): ScopeTarget['type'] | null {
  const parsed = parseRef(ref);
  if (!parsed) return null;
  switch (parsed.kind) {
    case 'book': return 'named_book';
    case 'message': return 'prior_turn';
    case 'topic': return 'current_topic';
    case 'selection': return 'selected_text';
    case 'chapter': return null;
  }
}

const LABEL_MAX_CHARS = 40;

function truncateLabel(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > LABEL_MAX_CHARS ? `${flat.slice(0, LABEL_MAX_CHARS)}…` : flat;
}

function put(
  index: Map<string, RefIndexEntry>,
  ref: string | undefined,
  label: string | undefined,
  type: ScopeTarget['type'],
): void {
  if (!ref || !label) return;
  if (!parseRef(ref)) {
    // 焦点侧的 ref 由我们自己构造，走到这里说明接线没用 protocol/refs.ts
    console.warn('[agentV2] 焦点 ref 不合命名约定，已跳过:', ref);
    return;
  }
  if (!index.has(ref)) index.set(ref, { ref, label, type });
}

/**
 * 模型可以合法引用的 ref 全集。
 * recentTurns 的 messageId 不入全集：近期原文不带 ref 进 payload，模型无从合法引用它
 * （要引用历史消息只能经由 recalledTurns 或摘要 referents）。
 */
export function buildRefIndex(context: ProbeContext): Map<string, RefIndexEntry> {
  const index = new Map<string, RefIndexEntry>();
  const focus = context.focus ?? {};
  put(index, focus.selection?.ref, focus.selection?.label, 'selected_text');
  put(index, focus.currentBook?.ref, focus.currentBook?.label, 'current_book');
  put(index, focus.currentTopic?.ref, focus.currentTopic?.label, 'current_topic');
  focus.mentionedResources?.forEach(r => put(index, r.ref, r.label, 'named_book'));
  // currentChapter 不入全集（章节无合法 ScopeTarget 类型，见 typeFromRef 注释）

  // 召回片段的 label 取截断摘录：label 会被写进 resolvedQuestion，整段原文进去会把问题撑爆
  context.memory.recalledTurns?.forEach(turn =>
    put(index, turn.ref, truncateLabel(turn.excerpt), 'prior_turn'));
  context.memory.rollingSummary?.state.referents.forEach(referent => {
    const type = typeFromRef(referent.targetRef);
    if (type) put(index, referent.targetRef, referent.label, type);
  });

  // 解除挂起决策时用户选中的候选：它来自上一轮的合法候选，必须继续可引用，
  // 否则用户刚点完「就是这本」，重探却把该 ref 当编造的剔掉。
  const selected = context.task.pendingDecision?.selectedOption;
  selected?.targetRefs?.forEach(ref => put(index, ref, selected.label, typeFromRef(ref) ?? 'named_book'));

  // BEV-380：书目类条目（无论来自焦点/召回/摘要 referents/挂起决策）统一补语言标注，
  // 数据源是 loader 批量查好的 bookLanguages（bookId → 语言）；未回填/判不准的书没有
  // 对应键，entry.language 保持 undefined（不加标注）。
  if (context.bookLanguages) {
    for (const entry of index.values()) {
      if (entry.type !== 'current_book' && entry.type !== 'named_book') continue;
      const parsed = parseRef(entry.ref);
      if (parsed?.kind !== 'book') continue;
      const language = context.bookLanguages[parsed.id];
      if (language) entry.language = language;
    }
  }

  return index;
}

/**
 * 校验模型给出的 targets：
 *  - ref 不在全集 → 剔除（unknown_ref）
 *  - ref 合法但 type 不符 → 按索引真值改正（type_mismatch）。改正不是洁癖：研究环按 type
 *    决定检索路径，把 current_book 写成 named_book 会实打实改变行为。
 *  - label 一律以索引真值覆盖（防模型改名）。
 *  - 同 ref 去重，保持首次出现顺序。
 */
export function validateTargets(
  targets: ScopeTarget[],
  index: Map<string, RefIndexEntry>,
): ValidateTargetsResult {
  const kept: ScopeTarget[] = [];
  const rejections: RefRejection[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const entry = index.get(target.ref);
    if (!entry) {
      rejections.push({ ref: target.ref, reason: 'unknown_ref' });
      continue;
    }
    if (seen.has(entry.ref)) continue;
    seen.add(entry.ref);
    if (target.type !== entry.type) rejections.push({ ref: entry.ref, reason: 'type_mismatch' });
    kept.push({ type: entry.type, ref: entry.ref, label: entry.label });
  }
  return { kept, rejections };
}

/** 供报错文案列出合法 ref（模型修复重试时要知道能引用什么） */
export function describeRefIndex(index: Map<string, RefIndexEntry>): string {
  if (index.size === 0) return '（当前上下文没有可引用的资源）';
  return [...index.values()].map(e => `${e.ref}（${e.label}）`).join('、');
}
