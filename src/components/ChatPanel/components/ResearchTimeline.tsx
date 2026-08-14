import { useMemo, useState } from 'react';
import { ChevronRight, Search, ShieldAlert, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AgentProgressEvent } from '@/services/aiChatService';
import { buildResearchTimeline, countTimelineTools } from '../researchTimeline';

/**
 * 研究过程详情（可展开）：三阶段卡（ResearchStageCard）底部的「详情」折叠区——
 * 卡面只说到哪一步，这里是本条回答完整的轮次/工具留痕，答案上屏后仍可回看。
 * 外边距由卡负责，这里不带 mb / 宽度。
 *
 * transient：数据来自本轮进展事件，不落库——刷新后消失是接受的取舍（完整 trace 另有归档）。
 */
export function ResearchTimeline({ events }: { events: AgentProgressEvent[] }) {
  const rounds = useMemo(() => buildResearchTimeline(events), [events]);
  const [open, setOpen] = useState(false);
  if (rounds.length === 0) return null;

  const toolCount = countTimelineTools(rounds);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        title={open ? '收起研究过程' : '展开本次研究过程'}
        className="-ml-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground/70
                   hover:text-foreground hover:bg-foreground/[0.04] transition-colors"
      >
        <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
        {/* 次数后缀只报检索（countTimelineTools 已把导入排除）：纯导入的一轮就只剩「详情」 */}
        详情{toolCount > 0 ? ` · ${toolCount} 次检索` : ''}
      </button>
      {open && (
        <div className="mt-1 ml-2 flex flex-col gap-1.5 border-l border-border/60 pl-2.5">
          {rounds.map((round, ri) => (
            <div key={ri} className="flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-foreground/70">{round.label}</span>
              {round.steps.map((step, si) => (
                <span key={si} className="flex items-start gap-1 text-[11px] leading-relaxed text-muted-foreground/70">
                  {step.kind === 'tool' && <Search className="mt-[3px] h-2.5 w-2.5 shrink-0" />}
                  {step.kind === 'guard' && <ShieldAlert className="mt-[3px] h-2.5 w-2.5 shrink-0" />}
                  {step.kind === 'note' && <Info className="mt-[3px] h-2.5 w-2.5 shrink-0" />}
                  <span className="min-w-0">
                    {step.text}
                    {step.detail && <span className="text-muted-foreground/50">（{step.detail}）</span>}
                  </span>
                </span>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
