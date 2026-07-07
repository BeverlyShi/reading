import { Sparkles } from 'lucide-react';
import type { ResearchScope } from '@/services/aiChatService';
import { buildSuggestedPrompts } from '../chatUtils';

/* ── 空状态（冷启动）──
   画布工作台（有 researchScope）：主题口径引导 + 建议问题 chips（点击即发送）；
   阅读器（无 scope）：保持原「向本书提问 + 灵感按钮」文案，零回归。 */
export function ChatEmptyState({ scope, onAsk }: {
  scope?: ResearchScope;
  onAsk: (text: string) => void;
}) {
  const multi = !!scope && scope.books.length > 1;
  const prompts = buildSuggestedPrompts(scope);

  return (
    <div className="flex flex-col items-center justify-center h-full text-center">
      <div className="w-12 h-12 rounded-xl bg-[var(--canvas-accent-tint)] flex items-center justify-center mb-3">
        <Sparkles className="h-5 w-5 text-[var(--canvas-accent)]" />
      </div>
      <h3 className="text-sm font-medium text-foreground/80 mb-1">
        {scope ? `和我一起研究「${scope.topicName}」` : '向本书提问'}
      </h3>
      <p className="text-xs text-muted-foreground leading-relaxed max-w-[240px]">
        {scope
          ? (multi
              ? `我会检索主题里的 ${scope.books.length} 本书作答，回答可一键提炼成画布上的结论卡。`
              : '我会检索这本书作答，回答可一键提炼成画布上的结论卡。')
          : '可以自由输入问题，或选中书中文字后点击灵感按钮，将选中内容作为上下文进行提问。'}
      </p>
      {prompts.length > 0 && (
        <div className="mt-4 flex w-full max-w-[280px] flex-col gap-2">
          {prompts.map(p => (
            <button
              key={p}
              type="button"
              onClick={() => onAsk(p)}
              className="flex items-start gap-2 rounded-lg border border-border/60 bg-foreground/[0.03] px-3 py-2
                         text-left text-xs leading-relaxed text-foreground/80 transition-colors
                         hover:border-[var(--canvas-accent)]/30 hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent)]"
            >
              <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-[var(--canvas-accent)]/70" />
              {p}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
