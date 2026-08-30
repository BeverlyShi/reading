/**
 * QuestionsPage — 问题 tab（问题导向知识库 · 批 2b）
 *
 * wiki 根 `questions/` 下的问题页，按状态分未解答 / 部分回答 / 已回答三列（见 QuestionColumns），
 * 点卡片进 WikiPage 读/改。
 *
 * 三列上方是审查入口（批 4b）：全库有未审查改动的页面在这里报数，覆盖问题/概念/实体三类
 * （不止问题页）；一个都没有时整条不占位。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { createFile, seedWiki } from '@/services/wiki/wikiService';
import { InputDialog } from '@/components/InputDialog';
import { WikiRootPrompt, useWikiTree } from '@/components/wiki/WikiTabShared';
import { QuestionColumns } from '@/components/wiki/QuestionColumns';
import { ReviewBanner } from '@/components/wiki/ReviewAnnotation';

const QUESTIONS_DIR = 'questions';

/** 文件名里不能出现的字符：路径分隔符与各平台保留符号 */
const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

/** 新问题页的初始正文：frontmatter 口径见 wiki 根的 CLAUDE.md */
function questionTemplate(): string {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `---
status: 未解答
created_at: ${today}
relations:
  parent: []
  children: []
  related: []
  depends_on: []
  conflicts_with: []
---

`;
}

export function QuestionsPage({ onOpenPage }: { onOpenPage: (rel: string) => void }) {
  const { root } = useWikiTree();
  const refreshTree = useWikiStore(s => s.refreshTree);
  // 清单吃全库索引的问题组（页头与链接后面几屏都要用，读一遍到底）
  const { index, attribution, reviewStates, refresh: refreshIndex } = useWikiIndex();
  const questions = index.byType.question;
  const [creating, setCreating] = useState(false);

  const dirtyPages = useMemo(
    () => [...reviewStates]
      .filter(([, state]) => state === 'dirty')
      .map(([rel]) => index.byRel.get(rel))
      .filter((p): p is NonNullable<typeof p> => p !== undefined),
    [reviewStates, index],
  );

  // 新建 = 在 questions/ 下落一个带 frontmatter 的空页，随即进编辑页写正文。
  // 标题非法或落盘失败返回 false，弹窗留着不关，用户改一改就能重试。
  const createQuestion = useCallback(async (title: string): Promise<boolean> => {
    if (!root) return false;
    if (ILLEGAL_TITLE_CHARS.test(title) || title.startsWith('.')) {
      toast.error('标题不能包含 / \\ : * ? " < > | ，也不能以 . 开头');
      return false;
    }
    const rel = `${QUESTIONS_DIR}/${title}.md`;
    const content = questionTemplate();
    try {
      // 老 wiki 根可能还没有 questions/：先补播一次骨架（幂等，不动存量）
      await seedWiki(root);
      await createFile(root, rel, content);
      // 归属要赶在索引刷新（内含对账）之前落库，否则新建的页会被对账当成 AI 凭空写出来的
      await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
      await refreshTree();
      await refreshIndex();
      onOpenPage(rel);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建问题失败，请重试');
      return false;
    }
  }, [root, refreshTree, refreshIndex, onOpenPage]);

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
        {root && (
          <button
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            新建问题
          </button>
        )}
      </div>

      {/* 三列各自滚，整屏不滚：状态之间的对比要一眼看全 */}
      <div className="flex-1 min-h-0 px-6 pb-6 flex flex-col">
        {!root ? (
          <WikiRootPrompt hint="问题页是磁盘上的 markdown 文件，选一个目录当 wiki 根，这里就会列出 questions/ 下的问题。" />
        ) : (
          <>
            <ReviewBanner pages={dirtyPages} onOpenPage={onOpenPage} />
            <div className="flex-1 min-h-0">
              <QuestionColumns
                questions={questions}
                attribution={attribution}
                reviewStates={reviewStates}
                onOpen={onOpenPage}
              />
            </div>
          </>
        )}
      </div>

      {/* WKWebView 不支持 window.prompt，标题一律走这枚弹窗要（见 InputDialog） */}
      <InputDialog
        open={creating}
        title="新问题的标题"
        placeholder="想弄清楚的那个问题"
        onSubmit={title => { void createQuestion(title).then(ok => { if (ok) setCreating(false); }); }}
        onCancel={() => setCreating(false)}
      />
    </div>
  );
}
