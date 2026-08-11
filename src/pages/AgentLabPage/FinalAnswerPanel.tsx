/**
 * AgentLabPage/FinalAnswerPanel.tsx — 【dev-only】左栏答案区：模型原文 / 生产正文 / UI 渲染三态并列
 *
 * Lab 此前只显示模型的原始输出，而用户在生产里看到的是「收尾链晋升 + UI 再剥一层」之后的
 * 结果——角标是在哪一环消失的，光看 Lab 根本判不出来。三态并列 + 一条角标账目就是为了让
 * 这条链上每一次损耗都当场可见：
 *   1. 模型原始输出：[[cite:src_N]]，非法别名标红；
 *   2. 生产 FinalAnswer.body：finalizeAgentAnswer（引用即晋升，soft 校验）渲出的 [C n] +
 *      evidence 列表，强制收口时正文末尾带 CLOSURE_NOTE；
 *   3. UI 层再剥一层：走生产那条真转换（appEntry.buildV1Citations → chatUtils
 *      .injectCitationMarkers），剩下的 <sup> 才是用户真正看得见的角标。
 */

import { useMemo, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { injectCitationMarkers } from '@/components/ChatPanel/chatUtils';
import { buildV1Citations } from '@/services/agentV2/appEntry';
import type { ExitCheckResult } from '@/services/agentV2/agent/exitCheck';
import type { AgentEvidence } from '@/services/agentV2/agent/types';
import type { FinalizeAgentAnswerOutcome } from '@/services/agentV2/answer/finalizeAgentAnswer';
import type { Evidence } from '@/services/agentV2/protocol';

const CITE_RE = /\[\[cite:(src_\d+)\]\]/g;

/** 把模型原始输出里的 [[cite:src_N]] 渲染成可点击上标；点击回调交给外层做滚动/高亮联动 */
export function AnswerView({
  answer,
  evidence,
  onCiteClick,
}: {
  answer: string;
  evidence: AgentEvidence[];
  onCiteClick: (alias: string) => void;
}) {
  const validAliases = useMemo(() => new Set(evidence.map(e => e.alias)), [evidence]);
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  CITE_RE.lastIndex = 0;
  while ((match = CITE_RE.exec(answer)) !== null) {
    if (match.index > lastIndex) parts.push(<span key={key++}>{answer.slice(lastIndex, match.index)}</span>);
    const alias = match[1];
    const valid = validAliases.has(alias);
    parts.push(
      <button
        key={key++}
        onClick={() => onCiteClick(alias)}
        title={valid ? alias : `${alias}（引用了不存在的证据）`}
        className={cn(
          'mx-0.5 -translate-y-1.5 inline-block rounded px-1 text-[10px] font-medium align-top',
          valid ? 'bg-brand/15 text-brand hover:bg-brand/25' : 'bg-destructive/15 text-destructive hover:bg-destructive/25',
        )}
      >
        {alias.replace('src_', '')}
      </button>,
    );
    lastIndex = CITE_RE.lastIndex;
  }
  if (lastIndex < answer.length) parts.push(<span key={key++}>{answer.slice(lastIndex)}</span>);
  return <p className="whitespace-pre-wrap leading-relaxed text-sm">{parts}</p>;
}

function Stage({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <h2 className="text-xs font-semibold">{title}</h2>
        <span className="text-[11px] text-muted-foreground">{hint}</span>
      </div>
      <div className="rounded border border-border p-2.5">{children}</div>
    </section>
  );
}

/** 生产 evidence 展示项：书内取书名/章节，联网取标题/URL——与 CitationList 读的是同一批字段 */
function EvidenceLine({ item, no }: { item: Evidence; no: number }) {
  if (item.sourceType === 'book') {
    return (
      <div className="text-[11px]">
        <span className="font-mono text-muted-foreground">[C{no}]</span>{' '}
        {item.bookTitle}{item.chapterTitle ? ` · ${item.chapterTitle}` : ''}
        <div className="text-muted-foreground whitespace-pre-wrap">{item.quote}</div>
      </div>
    );
  }
  return (
    <div className="text-[11px]">
      <span className="font-mono text-muted-foreground">[C{no}]</span> {item.title}
      <div className="text-muted-foreground break-all">{item.url}</div>
    </div>
  );
}

export function FinalAnswerPanel({
  answerText,
  evidence,
  finalize,
  exitCheck,
  onCiteClick,
}: {
  /** 驱动器交出的答案原文（流式期间为已到达的增量拼接） */
  answerText: string;
  evidence: AgentEvidence[];
  /** 生产收尾链产物；跑之前 / 模型调用失败时缺省 */
  finalize?: FinalizeAgentAnswerOutcome;
  exitCheck?: ExitCheckResult;
  onCiteClick: (alias: string) => void;
}) {
  const finalAnswer = finalize?.finalAnswer;
  const uiBody = useMemo(() => {
    if (!finalAnswer) return '';
    const { citations, webCitations } = buildV1Citations(finalAnswer.evidence ?? []);
    return injectCitationMarkers(finalAnswer.body, citations, webCitations);
  }, [finalAnswer]);

  const ledger = useMemo(() => {
    const written = answerText.match(CITE_RE)?.length ?? 0;
    const aliases = exitCheck?.citedAliases.length ?? 0;
    const promoted = finalize?.promotion.citations.length ?? 0;
    const rendered = uiBody.match(/<sup /g)?.length ?? 0;
    return { written, aliases, promoted, rendered };
  }, [answerText, exitCheck, finalize, uiBody]);

  return (
    <div className="space-y-3">
      {/* 角标账目：三态之间每一次损耗的账，一行看完 */}
      <div className="rounded border border-border bg-muted/50 p-2.5 text-[11px] space-y-1">
        <div className="font-medium">
          模型写了 {ledger.written} 个引用（{ledger.aliases} 个不同别名） → 晋升 {ledger.promoted} 个 → UI 渲染 {ledger.rendered} 个
        </div>
        <div className="text-muted-foreground">
          exitCheck.zeroCitation：{exitCheck ? String(exitCheck.zeroCitation) : '—'}
          {exitCheck && exitCheck.invalidIds.length > 0 && ` · 非法别名：${exitCheck.invalidIds.join('、')}`}
          {exitCheck && exitCheck.mismatchedAliases.length > 0 && ` · 对不上原文：${exitCheck.mismatchedAliases.join('、')}`}
          {finalAnswer && ` · evidenceIds：${finalAnswer.evidenceIds.length} · coverage：${finalAnswer.coverage}`}
        </div>
        {finalize && finalize.promotion.issues.length > 0 && (
          <ul className="text-destructive space-y-0.5">
            {finalize.promotion.issues.map((issue, i) => (
              <li key={i} className="font-mono">{issue.alias} · {issue.code} · {issue.message}</li>
            ))}
          </ul>
        )}
      </div>

      <Stage title="① 模型原始输出" hint="驱动器交出的正文，[[cite:src_N]] 原样；红色 = 引用了不存在的证据">
        <AnswerView answer={answerText} evidence={evidence} onCiteClick={onCiteClick} />
      </Stage>

      <Stage title="② 生产 FinalAnswer.body" hint="收尾链晋升后的正文（用户在生产看到的这一份），[C n] 角标">
        {finalAnswer ? (
          <div className="space-y-2">
            <p className="whitespace-pre-wrap leading-relaxed text-sm">{finalAnswer.body}</p>
            {finalAnswer.evidence && finalAnswer.evidence.length > 0 ? (
              <div className="space-y-1 border-t border-border pt-2">
                {finalAnswer.evidence.map((item, i) => (
                  <EvidenceLine key={item.id} item={item} no={i + 1} />
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-muted-foreground border-t border-border pt-2">无已晋升证据。</div>
            )}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">收尾链未产出（尚未运行，或模型调用失败）。</div>
        )}
      </Stage>

      <Stage
        title="③ UI 层再剥一层"
        hint="buildV1Citations + injectCitationMarkers（生产真转换）：剩下的 <sup> 才是用户看得见的角标"
      >
        {finalAnswer ? (
          <div
            className="whitespace-pre-wrap leading-relaxed text-sm [&_sup]:mx-0.5 [&_sup]:rounded [&_sup]:bg-brand/15 [&_sup]:px-1 [&_sup]:text-brand"
            dangerouslySetInnerHTML={{ __html: uiBody }}
          />
        ) : (
          <div className="text-xs text-muted-foreground">收尾链未产出。</div>
        )}
      </Stage>
    </div>
  );
}
