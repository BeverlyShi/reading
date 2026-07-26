/**
 * DecisionCard.tsx — clarify / restricted 内联决策卡（BEV-361 §6）
 *
 * 定位：Agent 当前无法继续，只等用户补一个必要决定。固定在主输入框上方，
 * **不用阻塞式模态**——阅读内容不该被遮住，主输入框也保持可用。
 *
 * 只用于解除当前任务的阻塞，不用于展示或确认普通 ResearchPlan，也不是来源模式设置。
 */

import { CircleHelp, FileSearch } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PendingDecision } from '@/services/agentV2';
import type { ResolvedDecisionRecord } from '@/stores/agentDecisionStore';

/** 需求 §6：上传/粘贴补充材料的完整流程上线前，不展示「我来补充材料」 */
const HIDDEN_OPTION_IDS = new Set(['provide_material']);

const COPY = {
  clarify: {
    title: '需要确认一下',
    hint: undefined,
    footnote: '也可以直接在下方输入框里说明',
  },
  restricted: {
    title: '需要更多依据',
    hint: '你要求不要检索，但现有内容不足以可靠回答这个问题。',
    footnote: '此选择只对本次问题生效',
  },
} as const;

interface DecisionCardProps {
  pending: PendingDecision | null;
  resolved: ResolvedDecisionRecord | null;
  resolving: boolean;
  onChoose: (optionId: string) => void;
  onDismiss: () => void;
}

/** 解决后折叠成的一行记录：保留问的是什么、用户选了哪个方向 */
function ResolvedRecord({ record }: { record: ResolvedDecisionRecord }) {
  return (
    <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg border border-border/50
                    bg-foreground/[0.02] px-3 py-1.5 text-xs text-muted-foreground">
      <span className="truncate">{record.question}</span>
      <span aria-hidden className="text-muted-foreground/50">·</span>
      <span className="shrink-0 font-medium text-foreground/70">{record.choiceLabel}</span>
    </div>
  );
}

export function DecisionCard({
  pending,
  resolved,
  resolving,
  onChoose,
  onDismiss,
}: DecisionCardProps) {
  if (!pending) return resolved ? <ResolvedRecord record={resolved} /> : null;

  const copy = COPY[pending.kind];
  const Icon = pending.kind === 'restricted' ? FileSearch : CircleHelp;
  const options = pending.options.filter(option => !HIDDEN_OPTION_IDS.has(option.id));

  return (
    <div
      role="group"
      aria-label={copy.title}
      className="chat-suggest-in mx-4 mb-2 rounded-lg border border-[var(--canvas-accent)]/30
                 bg-[var(--canvas-accent)]/[0.06] px-3 py-2.5"
    >
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 shrink-0 text-[var(--canvas-accent)]" />
        <span className="flex-1 text-[13px] font-medium text-foreground/85">{copy.title}</span>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-foreground/5"
        >
          暂不处理
        </button>
      </div>

      {/* restricted 先说明冲突；clarify 的问题本身就是标题下那句 */}
      <p className="mt-1.5 text-[13px] leading-relaxed text-foreground/75">
        {copy.hint ?? pending.question}
      </p>

      <div className="mt-2.5 flex flex-col gap-1.5">
        {options.map(option => (
          <button
            key={option.id}
            type="button"
            disabled={resolving}
            // 点击候选项后立即带着所选 ref 重新探测，不要求再点发送（需求 §6）
            onClick={() => onChoose(option.id)}
            className={cn(
              'rounded-md border border-border/60 bg-background/60 px-3 py-1.5 text-left',
              'text-xs leading-relaxed text-foreground/85 transition-colors',
              'hover:border-[var(--canvas-accent)]/40 hover:bg-[var(--canvas-accent-tint)]',
              'disabled:pointer-events-none disabled:opacity-60',
            )}
          >
            <span className="font-medium">{option.label}</span>
            {option.description && (
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {option.description}
              </span>
            )}
          </button>
        ))}
      </div>

      <p className="mt-2 text-[11px] text-muted-foreground">{copy.footnote}</p>
    </div>
  );
}
