import { Sparkles, Plus } from 'lucide-react';
import type { ResearchScope } from '@/services/aiChatService';
import { buildSuggestedPrompts } from '../chatUtils';

/* ── 空状态（冷启动）──
   画布工作台（有 researchScope）：主题口径引导 + 建议问题 chips（点击即发送）；
   空主题（scope 但无成员书）：如实说明「还没有素材、先聊」+ 保留导入入口；
   阅读器（无 scope）：保持原「向本书提问 + 灵感按钮」文案，零回归。 */
export function ChatEmptyState({ scope, onAsk, onImport }: {
  scope?: ResearchScope;
  onAsk: (text: string) => void;
  onImport?: () => void;
}) {
  const multi = !!scope && scope.books.length > 1;
  const empty = !!scope && scope.books.length === 0;
  const prompts = buildSuggestedPrompts(scope);

  return (
    // 视觉中心：上 2 / 下 3 弹性留白把整块抬到约 40% 高度处——几何正中在高面板里读作「偏沉」
    <div className="flex h-full flex-col items-center text-center">
      <span aria-hidden className="flex-[2]" />
      <div className="w-12 h-12 rounded-xl bg-[var(--canvas-accent-tint)] flex items-center justify-center mb-3">
        <Sparkles className="h-5 w-5 text-[var(--canvas-accent)]" />
      </div>
      <h3 className="text-sm font-medium text-foreground/80 mb-1">
        {scope ? `和我一起研究「${scope.topicName}」` : '向本书提问'}
      </h3>
      <p className="text-xs text-muted-foreground leading-relaxed max-w-[240px]">
        {scope
          ? (empty
              ? '这个主题还没有素材，我们可以先聊——需要外部事实时我会联网查证。导入书或文章后，我就能带着原文出处回答。'
              : multi
                ? `我会检索主题里的 ${scope.books.length} 本书作答，回答可一键提炼成画布上的结论卡。`
                : '我会检索这本书作答，回答可一键提炼成画布上的结论卡。')
          : '可以自由输入问题，或选中书中文字后点击灵感按钮，将选中内容作为上下文进行提问。'}
      </p>
      {empty && onImport && (
        <button
          type="button"
          onClick={onImport}
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5
                     text-xs text-foreground/80 transition-colors
                     hover:border-[var(--canvas-accent)]/30 hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent)]"
        >
          <Plus className="h-3.5 w-3.5" /> 去导入内容
        </button>
      )}
      {prompts.length > 0 && (
        <div className="mt-4 flex w-full max-w-[280px] flex-col gap-2">
          {prompts.map(p => (
            <button
              key={p}
              type="button"
              onClick={() => onAsk(p)}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-foreground/[0.03] px-3 py-2
                         text-center text-xs leading-relaxed text-foreground/80 transition-colors
                         hover:border-[var(--canvas-accent)]/30 hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent)]"
            >
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--canvas-accent)]/70" />
              {p}
            </button>
          ))}
        </div>
      )}
      <span aria-hidden className="flex-[3]" />
    </div>
  );
}
