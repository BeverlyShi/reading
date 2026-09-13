/**
 * QuestionsPage — 学习主题 tab（学习主题知识库 · 批 2b）
 *
 * wiki 根 `questions/` 下的学习主题页，按状态分待研究 / 研究中 / 阶段完成三列（见 QuestionColumns），
 * 点卡片进 WikiPage 读/改。
 *
 * 三列上方是审查入口（批 4b）：全库有未审查改动的页面在这里报数，覆盖问题/概念/实体三类
 * （不止学习主题页）；一个都没有时整条不占位。
 */

import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { setQuestionStatus, type QuestionStatus } from '@/services/wiki/frontmatter';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { createFile, deleteFile, readFile, seedWiki, writeFile } from '@/services/wiki/wikiService';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { InputDialog } from '@/components/InputDialog';
import { WikiRootPrompt, useWikiTree } from '@/components/wiki/WikiTabShared';
import { QuestionColumns } from '@/components/wiki/QuestionColumns';
import { ReviewBanner } from '@/components/wiki/ReviewAnnotation';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';

const QUESTIONS_DIR = 'questions';

/** 文件名里不能出现的字符：路径分隔符与各平台保留符号 */
const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

/** 新学习主题页的初始正文：frontmatter 口径见 wiki 根的 CLAUDE.md */
function questionTemplate(status: QuestionStatus): string {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `---
status: ${status}
created_at: ${today}
book_ids: []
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
  const [creating, setCreating] = useState<QuestionStatus | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** 待确认删除的学习主题页；非空即弹二次确认 */
  const [pending, setPending] = useState<WikiPage | null>(null);

  const dirtyPages = useMemo(
    () => [...reviewStates]
      .filter(([, state]) => state === 'dirty')
      .map(([rel]) => index.byRel.get(rel))
      .filter((p): p is NonNullable<typeof p> => p !== undefined),
    [reviewStates, index],
  );

  // 新建 = 在 questions/ 下落一个带页头的原生空文档，逻辑 .md 身份由 Rust 映射到 JSON。
  // 标题非法或落盘失败返回 false，弹窗留着不关，用户改一改就能重试。
  const createQuestion = useCallback(async (title: string): Promise<boolean> => {
    if (!root || !creating) return false;
    if (ILLEGAL_TITLE_CHARS.test(title) || title.startsWith('.')) {
      toast.error('标题不能包含 / \\ : * ? " < > | ，也不能以 . 开头');
      return false;
    }
    const rel = `${QUESTIONS_DIR}/${title}.md`;
    const content = serializeNativeTopic(migrateTopicMarkdown(questionTemplate(creating)));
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
      toast.error(e instanceof Error ? e.message : '新建学习主题失败，请重试');
      return false;
    }
  }, [root, creating, refreshTree, refreshIndex, onOpenPage]);

  // 删除 = 删原生文档及旧迁移备份（git 历史里还留着），指向它的链接会变悬空
  const doDelete = useCallback(async (page: WikiPage) => {
    if (!root || deleting) return;
    setDeleting(true);
    try {
      await deleteFile(root, page.rel);
      useTopicPinsStore.getState().removeRel(root, page.rel);
      await refreshTree();
      await refreshIndex();
      setPending(null);
      toast.success(`已删除「${page.title}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除学习主题失败，请重试');
    } finally {
      setDeleting(false);
    }
  }, [root, deleting, refreshTree, refreshIndex]);

  // 菜单选择或拖到别的列 = 人工改这一页 frontmatter 的 status（纠偏 AI 的判定）。
  // 归属与 createQuestion 同一口径：自己改的要记成人工编辑，否则对账会当成 AI 写的。
  const handleMoveStatus = useCallback(async (rel: string, status: QuestionStatus) => {
    if (!root) return;
    try {
      const text = await readFile(root, rel);
      const next = setQuestionStatus(text, status);
      await writeFile(root, rel, next);
      await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响改状态 */ });
      await refreshIndex();
      toast.success(`已标记为「${STATUS_LABEL[status]}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改状态失败，请重试');
    }
  }, [root, refreshIndex]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 三列各自滚，整屏不滚：状态之间的对比要一眼看全 */}
      <div className="flex-1 min-h-0 p-6 flex flex-col">
        {!root ? (
          <WikiRootPrompt hint="选择知识库目录后，这里会列出你的学习主题。" />
        ) : (
          <>
            <ReviewBanner pages={dirtyPages} onOpenPage={onOpenPage} />
            <div className="flex-1 min-h-0">
              <QuestionColumns
                questions={questions}
                attribution={attribution}
                reviewStates={reviewStates}
                onOpen={onOpenPage}
                onDelete={setPending}
                onCreate={setCreating}
                onMoveStatus={(rel, status) => { void handleMoveStatus(rel, status); }}
              />
            </div>
          </>
        )}
      </div>

      {/* WKWebView 不支持 window.prompt，标题一律走这枚弹窗要（见 InputDialog） */}
      <InputDialog
        open={creating !== null}
        title={`新建主题 · ${creating ? STATUS_LABEL[creating] : ''}`}
        submitLabel="创建主题"
        placeholder="例如：理解长期利率如何影响估值"
        onSubmit={title => { void createQuestion(title).then(ok => { if (ok) setCreating(null); }); }}
        onCancel={() => setCreating(null)}
      />

      <AlertDialog open={pending !== null} onOpenChange={open => { if (!open && !deleting) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除主题「{pending?.title}」？</AlertDialogTitle>
            <AlertDialogDescription>
              会删除这份主题文档，其他页面中指向它的链接会失效。不会删除「全部资料」中的资料。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={deleting} onClick={() => { if (pending) void doDelete(pending); }}>
              {deleting ? '删除中…' : '删除主题'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
