/**
 * QuestionsPage — 问题 tab（问题导向知识库 · 批 1a，过渡版）
 *
 * 列出 wiki 根 `questions/` 下的问题页，点开进 WikiPage 读/改。
 * 批 2 会把这一屏升级成「问题 / 论据 / 来源」三列视图，这版只做能进得去的清单。
 */

import { useEffect } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { WikiRootPrompt, filesUnder, pageTitle, useWikiTree } from '@/components/wiki/WikiTabShared';

const QUESTIONS_DIR = 'questions';

export function QuestionsPage({ onOpenPage }: { onOpenPage: (rel: string) => void }) {
  const { root, tree } = useWikiTree();
  const questions = filesUnder(tree, QUESTIONS_DIR);

  // 全局 Agent 环境：没有锚点书、没有画布镜头，与旧书架页同一档（提炼类动作整体不出）
  useEffect(() => {
    useAgentShellStore.getState().publishEnv({ kind: 'bookshelf' });
    return () => useAgentShellStore.getState().clearEnv();
  }, []);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* pt-8 让开 macOS overlay 标题栏的红绿灯（导航收起时窗口按钮会压到正文这一侧） */}
      <div data-tauri-drag-region className="px-6 pt-8 pb-3 shrink-0 flex items-center gap-3">
        <h1 className="text-base font-bold flex-1">问题</h1>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-10">
        {!root ? (
          <WikiRootPrompt hint="问题页是磁盘上的 markdown 文件，选一个目录当 wiki 根，这里就会列出 questions/ 下的问题。" />
        ) : questions.length === 0 ? (
          <div className="max-w-[420px] rounded-2xl border border-dashed border-border p-6 flex flex-col items-start gap-2">
            <div className="text-sm font-semibold">还没有问题页</div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              在 wiki 根的 questions/ 目录下新建 markdown，一个问题一页，这里就会列出来。
            </p>
          </div>
        ) : (
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
            {questions.map(entry => (
              <div
                key={entry.relPath}
                onClick={() => onOpenPage(entry.relPath)}
                title={entry.relPath}
                className="group cursor-pointer flex items-start gap-3 rounded-xl border border-border bg-card px-4 py-3.5 hover:border-primary/30 hover:bg-muted/40 transition-colors"
              >
                <MessageCircleQuestion className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground/70 group-hover:text-primary" />
                <span className="min-w-0 text-[13px] font-semibold leading-snug line-clamp-2">
                  {pageTitle(entry)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
