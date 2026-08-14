import { useMemo } from 'react';
import { ShieldAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AgentProgressEvent } from '@/services/aiChatService';
import { deriveResearchStage, type ResearchStageStatus } from '../researchTimeline';
import { ResearchTimeline } from './ResearchTimeline';

/**
 * 研究过程卡（三阶段）：理解问题 → 检索证据 → 组织回答。
 * 回答上屏前它就是这条消息的全部可见内容（空占位的宿主），上屏后保留在回答上方，
 * 圆点全绿 + 检索次数，底部「详情」仍可展开完整轮次留痕。
 *
 * 纯展示：状态全部由 deriveResearchStage 从进展事件 + 回答自身状态归约而来。
 */
export function ResearchStageCard({
  events, streaming, hasContent,
}: {
  events: AgentProgressEvent[];
  /** 该条回答正在流式生成中 */
  streaming: boolean;
  /** 该条回答已有正文（首个 token 即为真） */
  hasContent: boolean;
}) {
  const view = useMemo(
    () => deriveResearchStage(events, { streaming, hasContent }),
    [events, streaming, hasContent],
  );
  const done = view.stages.every(s => s.status === 'complete');

  return (
    <div className="mb-1.5 w-full rounded-xl border border-border/60 px-3 py-2">
      {(done || view.scopeText) && (
        <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground/60">
          {/* 完成后的首行由 deriveResearchStage 按本轮工具类型给定（研究 / 导入 / 混合各一套措辞） */}
          <span className="min-w-0 truncate">{done ? view.doneText : view.scopeText}</span>
        </div>
      )}
      {view.stages.map(stage => (
        <div key={stage.key} className="flex items-center gap-2 py-[3px] text-[11px]">
          <span className={cn('h-[7px] w-[7px] shrink-0 rounded-full', dotClass(stage.status))} />
          <span className={cn('shrink-0', textClass(stage.status))}>{stage.label}</span>
          {stage.countText && (
            <span className="shrink-0 text-muted-foreground/50">{stage.countText}</span>
          )}
          {/* 当前动作只挂在「正在做的那一步」上（归约时已按工具类别选好，混合时不会两行都显示） */}
          {stage.status === 'active' && stage.activeText && (
            <span className="min-w-0 truncate text-muted-foreground/60">{stage.activeText}</span>
          )}
        </div>
      ))}
      {view.guardText && (
        <div className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground/60">
          <ShieldAlert className="mt-[3px] h-2.5 w-2.5 shrink-0" />
          <span className="min-w-0">{view.guardText}</span>
        </div>
      )}
      <ResearchTimeline events={events} />
    </div>
  );
}

function dotClass(status: ResearchStageStatus): string {
  if (status === 'active') return 'bg-[var(--canvas-accent)] stage-dot-breath';
  if (status === 'complete') return 'bg-success';
  return 'bg-border';
}

function textClass(status: ResearchStageStatus): string {
  if (status === 'active') return 'font-medium text-[var(--canvas-accent)]';
  if (status === 'complete') return 'text-muted-foreground/70';
  return 'text-muted-foreground/50';
}
