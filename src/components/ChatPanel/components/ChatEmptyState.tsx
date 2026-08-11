import { Sparkles, Plus } from 'lucide-react';
import type { ResearchScope } from '@/services/aiChatService';
import type { AgentEnvKind } from '@/stores/agentShellStore';

/* ── 空状态（冷启动）──
   画布工作台（有 researchScope）：主题口径引导；
   空主题（scope 但无成员书）：如实说明「还没有素材、先聊」+ 保留导入入口；
   单书镜头但书还没就位（工作台、无 scope 无 book）：原 AgentPanel 的「去导入」引导态；
   阅读器（无 scope）：保持原「向本书提问 + 灵感按钮」文案，零回归；
   书架（无 scope 无 book）：如实说明「这里可以随便问，进书/进主题才有原文出处」。
   建议问题已改为输入框上方常驻（ChatInput.examples），空状态不再重复一份。 */
export function ChatEmptyState({ scope, kind, hasBook, onImport }: {
  scope?: ResearchScope;
  /** 当前环境（来自 agentShellStore）：区分同样「无 scope」的书架 / 工作台 / 阅读器 */
  kind?: AgentEnvKind;
  /** 是否有锚点书 */
  hasBook?: boolean;
  onImport?: () => void;
}) {
  const multi = !!scope && scope.books.length > 1;
  const empty = !!scope && scope.books.length === 0;
  // 工作台单书镜头下书还没就位：保留 BEV-240 的「去导入」引导态（原 AgentPanel）
  const noMaterial = !scope && !hasBook && kind === 'workspace';

  if (noMaterial) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-7 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent)]">
          <Sparkles className="h-6 w-6" />
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-foreground">这个主题还没有素材</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            导入一本书或一篇文章，<br />我就能陪你一起把它研究透。
          </p>
        </div>
        {onImport && (
          <button
            type="button"
            onClick={onImport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5
                       text-xs text-foreground/80 transition-colors
                       hover:border-[var(--canvas-accent)]/30 hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent)]"
          >
            <Plus className="h-3.5 w-3.5" /> 去导入内容
          </button>
        )}
      </div>
    );
  }

  return (
    // 视觉中心：上 2 / 下 3 弹性留白把整块抬到约 40% 高度处——几何正中在高面板里读作「偏沉」
    <div className="flex h-full flex-col items-center text-center">
      <span aria-hidden className="flex-[2]" />
      <div className="w-12 h-12 rounded-xl bg-[var(--canvas-accent-tint)] flex items-center justify-center mb-3">
        <Sparkles className="h-5 w-5 text-[var(--canvas-accent)]" />
      </div>
      <h3 className="text-sm font-medium text-foreground/80 mb-1">
        {scope ? `和我一起研究「${scope.topicName}」` : (hasBook ? '向本书提问' : '随时开始')}
      </h3>
      <p className="text-xs text-muted-foreground leading-relaxed max-w-[240px]">
        {scope
          ? (empty
              ? '这个主题还没有素材，我们可以先聊——需要外部事实时我会联网查证。导入书或文章后，我就能带着原文出处回答。'
              : multi
                ? `我会检索主题里的 ${scope.books.length} 本书作答，回答可一键提炼成画布上的结论卡。`
                : '我会检索这本书作答，回答可一键提炼成画布上的结论卡。')
          : (hasBook
              ? '可以自由输入问题，或选中书中文字后点击灵感按钮，将选中内容作为上下文进行提问。'
              : '可以自由输入问题——需要外部事实时我会联网查证。进入某本书或某个主题后，我就能带着原文出处回答。')}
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
      <span aria-hidden className="flex-[3]" />
    </div>
  );
}
