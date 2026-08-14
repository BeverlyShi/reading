/**
 * AgentLabPage/TimelinePanel.tsx — 【dev-only】右栏：可观测性主体，垂直时间线渲染
 *
 * 直接消费生产驱动器的 `AgentRunEvent`（不在中间造第三种事件形状）：模型轮、工具结果、
 * 护栏、出口软校验、终局各渲一张卡；证据卡片按别名（src_N）挂在产出它的工具结果下面。
 */

import { useEffect } from 'react';
import { cn } from '@/lib/utils';
import type { AgentRunEvent } from '@/services/agentV2/agent/agentDriver';
import type { AgentEvidence } from '@/services/agentV2/agent/types';

const GUARD_LABELS: Record<string, string> = {
  dedup: '查询去重拦截',
  budget_exhausted: '检索预算耗尽',
  round_exhausted: '轮次耗尽',
  page_reads_exhausted: '读页预算耗尽',
  token_cap: 'token 硬顶',
};

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

/** 证据定位行：书内取书名/章节，联网取 URL——都来自登记簿的 sourceFacts */
function locatorOf(entry: AgentEvidence): string {
  const facts = entry.sourceFacts as { bookTitle?: string; chapterTitle?: string; url?: string; title?: string };
  if (entry.sourceType === 'book') {
    return [facts.bookTitle, facts.chapterTitle].filter(Boolean).join(' · ') || entry.candidateRef;
  }
  return facts.url ?? facts.title ?? entry.candidateRef;
}

function EvidenceChip({
  alias,
  entry,
  highlighted,
}: {
  alias: string;
  entry: AgentEvidence | undefined;
  highlighted: boolean;
}) {
  return (
    <details
      id={`evidence-chip-${alias}`}
      className={cn(
        'rounded border px-2 py-1 text-xs transition-colors',
        highlighted ? 'border-brand bg-brand/10' : 'border-border bg-background',
      )}
    >
      <summary className="cursor-pointer select-none font-mono">
        {alias}
        {entry ? ` · ${entry.sourceType}` : ''}
      </summary>
      {entry ? (
        <div className="mt-1 space-y-1 text-muted-foreground">
          <div className="truncate">{locatorOf(entry)}</div>
          <div className="whitespace-pre-wrap">{entry.snippet}</div>
        </div>
      ) : (
        <div className="mt-1 text-muted-foreground">（无原文快照）</div>
      )}
    </details>
  );
}

function TimelineItem({
  event,
  evidenceByAlias,
  highlightedEvidenceId,
}: {
  event: AgentRunEvent;
  evidenceByAlias: Map<string, AgentEvidence>;
  highlightedEvidenceId: string | null;
}) {
  if (event.type === 'model_call') {
    return (
      <div className="rounded-lg border border-border bg-card p-3 text-sm space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">第 {event.round} 轮 · 模型调用</span>
          <span>{formatMs(event.durationMs)}</span>
          {event.usage && (
            <span>
              token: {event.usage.promptTokens}+{event.usage.completionTokens}={event.usage.totalTokens}
            </span>
          )}
        </div>
        <div>
          {event.decision.kind === 'final_answer' ? (
            <span className="text-success">决定：输出最终答案</span>
          ) : (
            <div className="space-y-1">
              <span>决定：发起工具调用</span>
              <ul className="list-disc pl-5 space-y-0.5">
                {event.decision.calls.map((c, i) => (
                  <li key={i} className="font-mono text-xs">
                    {c.name}({c.args})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {event.reasoningContent && (
          <details className="text-xs">
            <summary className="cursor-pointer select-none text-muted-foreground">思考过程（reasoning_content）</summary>
            <div className="mt-1 whitespace-pre-wrap text-muted-foreground">{event.reasoningContent}</div>
          </details>
        )}
        <details className="text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground">本轮发送的完整 messages JSON</summary>
          <pre className="mt-1 overflow-x-auto rounded bg-muted p-2 text-[11px] leading-snug">
            {JSON.stringify(event.requestMessages, null, 2)}
          </pre>
        </details>
      </div>
    );
  }

  if (event.type === 'tool_result') {
    return (
      <div className="rounded-lg border border-border bg-card p-3 text-sm space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">工具结果 · {event.tool}</span>
          <span>{event.resultCount} 条</span>
        </div>
        <div className="font-mono text-xs text-muted-foreground truncate">参数：{event.args}</div>
        {event.evidenceAliases.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {event.evidenceAliases.map(alias => (
              <EvidenceChip
                key={alias}
                alias={alias}
                entry={evidenceByAlias.get(alias)}
                highlighted={highlightedEvidenceId === alias}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  if (event.type === 'guard') {
    return (
      <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm space-y-1">
        <div className="text-xs font-medium text-warning">
          护栏触发 · {GUARD_LABELS[event.kind] ?? event.kind}
        </div>
        <div className="whitespace-pre-wrap text-xs">{event.detail}</div>
      </div>
    );
  }

  if (event.type === 'exit_check') {
    const { citedAliases, zeroCitation, invalidIds, mismatchedAliases } = event.result;
    const clean = !zeroCitation && invalidIds.length === 0 && mismatchedAliases.length === 0;
    return (
      <div className="rounded-lg border border-border bg-card p-3 text-sm space-y-1">
        <div className="text-xs font-medium text-foreground">出口软校验（打标不拦截）</div>
        <div className="text-xs text-muted-foreground">引用：{citedAliases.join('、') || '无'}</div>
        <div className="flex flex-wrap gap-2 text-xs">
          {zeroCitation && <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">zeroCitation</span>}
          {invalidIds.length > 0 && (
            <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-destructive">
              invalidCitation: {invalidIds.join(', ')}
            </span>
          )}
          {mismatchedAliases.length > 0 && (
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">
              citeMismatch: {mismatchedAliases.join(', ')}
            </span>
          )}
          {clean && <span className="rounded bg-success/15 px-1.5 py-0.5 text-success">引用正常</span>}
        </div>
      </div>
    );
  }

  if (event.type === 'final') {
    return (
      <div className="rounded-lg border border-border bg-card p-3 text-sm space-y-1">
        <div className="text-xs font-medium text-foreground">
          终局 · {event.kind === 'answer' ? '已作答' : '检索中断'}
        </div>
        <div className="text-xs text-muted-foreground">
          {event.rounds} 轮 · token 合计 {event.usageTotal.totalTokens}
        </div>
        {event.message && <div className="whitespace-pre-wrap text-xs text-destructive">{event.message}</div>}
      </div>
    );
  }

  // 上下文记账单：这一轮 prompt 由哪几段拼成、各占多少 token、有没有被排除的
  if (event.type === 'context_compiled') {
    const entries = event.manifest.entries;
    const included = entries.filter(entry => entry.status === 'included');
    const excluded = entries.filter(entry => entry.status !== 'included');
    return (
      <div className="rounded-lg border border-border bg-card p-3 text-sm space-y-1">
        <div className="text-xs font-medium text-foreground">
          上下文编译 · {included.length} 段 / {event.manifest.budget.used} token
        </div>
        {included.map(entry => (
          <div key={entry.id} className="flex justify-between gap-3 text-xs text-muted-foreground">
            <span className="truncate">{entry.id}</span>
            <span className="shrink-0 tabular-nums">{entry.tokens}</span>
          </div>
        ))}
        {excluded.map(entry => (
          <div key={entry.id} className="flex justify-between gap-3 text-xs text-destructive/80">
            <span className="truncate">{entry.id} · {entry.status}{entry.reason ? `（${entry.reason}）` : ''}</span>
            <span className="shrink-0 tabular-nums">{entry.tokens}</span>
          </div>
        ))}
      </div>
    );
  }

  // round_started / tool_call_detected：过程性提示，一行带过
  return (
    <div className="px-1 text-xs text-muted-foreground">
      {event.type === 'round_started'
        ? `— 第 ${event.round} 轮开始（toolChoice: ${event.toolChoice}）—`
        : `— 第 ${event.round} 轮：探测到 tool_call 分片 —`}
    </div>
  );
}

export function TimelinePanel({
  timeline,
  evidence,
  highlightedEvidenceId,
}: {
  timeline: AgentRunEvent[];
  evidence: AgentEvidence[];
  highlightedEvidenceId: string | null;
}) {
  const evidenceByAlias = new Map(evidence.map(e => [e.alias, e]));

  useEffect(() => {
    if (!highlightedEvidenceId) return;
    const el = document.getElementById(`evidence-chip-${highlightedEvidenceId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (el instanceof HTMLDetailsElement) el.open = true;
  }, [highlightedEvidenceId]);

  if (timeline.length === 0) {
    return <div className="text-sm text-muted-foreground p-4">时间线为空，发起一次提问后这里会实时追加。</div>;
  }

  return (
    <div className="space-y-2 p-3">
      {timeline.map((event, i) => (
        <TimelineItem key={i} event={event} evidenceByAlias={evidenceByAlias} highlightedEvidenceId={highlightedEvidenceId} />
      ))}
    </div>
  );
}
