/**
 * AgentLabPage/TimelinePanel.tsx — 右栏：可观测性主体，垂直时间线渲染
 */

import { useEffect } from 'react';
import { cn } from '@/lib/utils';
import type { EvidenceEntry, TimelineEvent } from './agentLoop';

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function EvidenceChip({
  id,
  entry,
  highlighted,
}: {
  id: string;
  entry: EvidenceEntry | undefined;
  highlighted: boolean;
}) {
  return (
    <details
      id={`evidence-chip-${id}`}
      className={cn(
        'rounded border px-2 py-1 text-xs transition-colors',
        highlighted ? 'border-brand bg-brand/10' : 'border-border bg-background',
      )}
    >
      <summary className="cursor-pointer select-none font-mono">
        {id}
        {entry ? ` · ${entry.tool}` : ''}
      </summary>
      {entry ? (
        <div className="mt-1 space-y-1 text-muted-foreground">
          <div className="truncate">{entry.locator}</div>
          <div className="whitespace-pre-wrap">{entry.text}</div>
        </div>
      ) : (
        <div className="mt-1 text-muted-foreground">（无原文快照）</div>
      )}
    </details>
  );
}

function TimelineItem({
  event,
  evidenceById,
  highlightedEvidenceId,
}: {
  event: TimelineEvent;
  evidenceById: Map<string, EvidenceEntry>;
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
        {event.evidenceIds.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {event.evidenceIds.map(id => (
              <EvidenceChip
                key={id}
                id={id}
                entry={evidenceById.get(id)}
                highlighted={highlightedEvidenceId === id}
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
          护栏触发 · {event.kind === 'dedup' ? '查询去重拦截' : event.kind === 'budget_exhausted' ? '搜索预算耗尽' : '轮次耗尽'}
        </div>
        <div className="whitespace-pre-wrap text-xs">{event.detail}</div>
      </div>
    );
  }

  // verdict
  return (
    <div className="rounded-lg border border-border bg-card p-3 text-sm space-y-1">
      <div className="text-xs font-medium text-foreground">出口检查</div>
      <div className="text-xs text-muted-foreground">引用数：{event.citationCount}</div>
      <div className="flex flex-wrap gap-2 text-xs">
        {event.zeroCitation && (
          <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">zeroCitation</span>
        )}
        {event.invalidCitation && (
          <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-destructive">
            invalidCitation: {event.invalidIds.join(', ')}
          </span>
        )}
        {!event.zeroCitation && !event.invalidCitation && (
          <span className="rounded bg-success/15 px-1.5 py-0.5 text-success">引用正常</span>
        )}
      </div>
    </div>
  );
}

export function TimelinePanel({
  timeline,
  evidence,
  highlightedEvidenceId,
}: {
  timeline: TimelineEvent[];
  evidence: EvidenceEntry[];
  highlightedEvidenceId: string | null;
}) {
  const evidenceById = new Map(evidence.map(e => [e.id, e]));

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
        <TimelineItem key={i} event={event} evidenceById={evidenceById} highlightedEvidenceId={highlightedEvidenceId} />
      ))}
    </div>
  );
}
