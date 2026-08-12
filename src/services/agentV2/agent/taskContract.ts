import {
  AGENT_V2_SCHEMA_VERSION,
  parseRef,
  type AgentFocus,
  type ResolvedScope,
  type ScopeTarget,
  type TaskContract,
} from '../protocol';

/**
 * 发送时的冻结焦点直接派生任务契约。Agent 自己判断最终检索范围，这里的
 * targets 只用于把当前书/主题成员书放到可检索清单前部，不是检索沙箱。
 */
export function resolvedScopeFromFocus(
  focus: AgentFocus | undefined,
): Exclude<ResolvedScope, { status: 'ambiguous' }> {
  if (!focus) return { status: 'none' };
  const targets: ScopeTarget[] = [];
  const seen = new Set<string>();
  const push = (type: ScopeTarget['type'], ref: string, label: string) => {
    const parsed = parseRef(ref);
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter') || seen.has(ref)) return;
    seen.add(ref);
    targets.push({ type, ref, label });
  };
  if (focus.currentBook) push('current_book', focus.currentBook.ref, focus.currentBook.label);
  if (focus.currentChapter) push('chapter', focus.currentChapter.ref, focus.currentChapter.label);
  for (const resource of focus.mentionedResources ?? []) {
    push('named_book', resource.ref, resource.label);
  }
  return targets.length > 0
    ? { status: 'resolved', confidence: 'high', targets }
    : { status: 'none' };
}

export function taskContractFor(question: string, focus: AgentFocus | undefined): TaskContract {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: question.trim(),
    resolvedScope: resolvedScopeFromFocus(focus),
    sourceConstraint: { mode: 'none' },
    answerRequirements: [],
    evidenceGoal: 'relevance',
  };
}
