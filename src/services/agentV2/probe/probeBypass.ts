/**
 * probe/probeBypass.ts — 探测轮旁路（验收 A/B 开关）
 *
 * PROBE_BYPASS 打开时，probe actor 不装载探测上下文、不调 probeService，直接用「用户原话 +
 * 发送时冻结的焦点」合成一份 investigate 决策，走原来的幂等 operation 落库与 freezeContract，
 * 状态机照旧从 probing 直通 agent_running——省掉一次阻塞式模型调用（首字延迟的大头）。
 *
 * 合成决策的取值口径：
 *  - resolvedQuestion 取用户本轮提问原话，只做主题指代的机械展开（见 expandTopicReferent），
 *    语义改写不做（改写正是探测轮要验证的价值所在）；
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

/** 主题指代词：命中即在问题后附一句机械消歧（不改原话，只补一个括号说明） */
const TOPIC_REFERENT_RE = /这个主题|本主题|当前主题|这个专题|本专题|这些文章|这些书/;

/**
 * 指代机械展开（零模型调用）。
 *
 * 「这个主题的核心观点是什么」在旁路下原样进 prompt，模型只能靠最近二十轮旧对话解析
 * 「这个主题」——用户刚切到新主题时必然解成旧主题。这里在主题工作台情境下把指代对象直接
 * 写出来：说的就是冻结焦点里的那个主题及其成员书，不猜、不改写原话。
 */
export function expandTopicReferent(task: FrozenTask): string {
  const question = task.request.userMessage;
  const focus = task.request.focus;
  const topic = focus?.currentTopic?.label;
  if (!topic) return question;
  const matched = TOPIC_REFERENT_RE.exec(question)?.[0];
  if (!matched) return question;
  const titles = (focus?.mentionedResources ?? []).map(resource => resource.label).join('');
  const books = titles ? `，主题下的书：${titles}` : '';
  return `${question}（这里的"${matched}"指用户当前所在的研究主题「${topic}」${books}）`;
}

/**
 * 合成旁路决策。恒为 investigate——旁路下没有判定者，也就没有 direct / clarify / restricted，
 * agent 循环自己决定要不要检索。evidenceGoal 给中性默认 relevance；complexity 留空，
 * 消费方按缺省（multi_part，不收紧预算）解释。
 *
 * resolvedQuestion 只做一处机械展开（主题指代，见 expandTopicReferent），其余仍是原话——
 * 语义改写正是探测轮要验证的价值所在，旁路不做。
 */
export function synthesizeBypassDecision(task: FrozenTask): ProbeDecision {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: expandTopicReferent(task),
    resolvedScope: scopeFromFocus(task.request.focus),
    sourceConstraint: { mode: 'none' },
    evidenceGoal: 'relevance',
  };
}
