/**
 * probe/probeBypass.ts — 探测轮旁路（验收 A/B 开关）
 *
 * PROBE_BYPASS 打开时，probe actor 不装载探测上下文、不调 probeService，直接用「用户原话 +
 * 发送时冻结的焦点」合成一份 investigate 决策，走原来的幂等 operation 落库与 freezeContract，
 * 状态机照旧从 probing 直通 agent_running——省掉一次阻塞式模型调用（首字延迟的大头）。
 *
 * 合成决策的取值口径：
 *  - resolvedQuestion 取用户本轮提问原话，不做任何改写（改写正是探测轮要验证的价值所在）；
 *  - resolvedScope 由冻结焦点机械派生（当前书/当前章/点名资源），不是置空——置空等于本次
 *    没有任何可检索的书，产品会退化成纯联网；
 *  - sourceConstraint 恒 none：无模型判定即无来源约束，工具全量下发。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  parseRef,
  type FrozenTask,
  type ProbeContextFocus,
  type ProbeDecision,
  type ResolvedScope,
  type ScopeTarget,
} from '../protocol';

/**
 * true = 跳过探测轮 LLM 调用，直接合成冻结契约进入 agent 循环；false = 走原探测轮。
 * 验收对比用的显式开关，Probe 代码整套保留，勿删。
 */
export const PROBE_BYPASS = true;

/** 焦点 → 范围目标。ref 一律经 parseRef 校验，非书/章的焦点（选区、主题名）不入范围。 */
function targetsFromFocus(focus: ProbeContextFocus | undefined): ScopeTarget[] {
  if (!focus) return [];
  const targets: ScopeTarget[] = [];
  const seen = new Set<string>();
  const push = (type: ScopeTarget['type'], ref: string, label: string) => {
    const parsed = parseRef(ref);
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) return;
    if (seen.has(ref)) return;
    seen.add(ref);
    targets.push({ type, ref, label });
  };
  if (focus.currentBook) push('current_book', focus.currentBook.ref, focus.currentBook.label);
  if (focus.currentChapter) push('chapter', focus.currentChapter.ref, focus.currentChapter.label);
  // 主题工作台入口下 currentTopic 的 ref 带的是主题名，成员书已由 mentionedResources 逐本列出
  for (const resource of focus.mentionedResources ?? []) {
    push('named_book', resource.ref, resource.label);
  }
  return targets;
}

function scopeFromFocus(
  focus: ProbeContextFocus | undefined,
): Exclude<ResolvedScope, { status: 'ambiguous' }> {
  const targets = targetsFromFocus(focus);
  if (targets.length === 0) return { status: 'none' };
  // confidence 取 high：这些 ref 是发送时冻结的事实，不是模型猜的
  return { status: 'resolved', confidence: 'high', targets };
}

/**
 * 合成旁路决策。恒为 investigate——旁路下没有判定者，也就没有 direct / clarify / restricted，
 * agent 循环自己决定要不要检索。evidenceGoal 给中性默认 relevance；complexity 留空，
 * 消费方按缺省（multi_part，不收紧预算）解释。
 */
export function synthesizeBypassDecision(task: FrozenTask): ProbeDecision {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: task.request.userMessage,
    resolvedScope: scopeFromFocus(task.request.focus),
    sourceConstraint: { mode: 'none' },
    evidenceGoal: 'relevance',
  };
}
