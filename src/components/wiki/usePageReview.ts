/**
 * usePageReview — 一页的审查态与三个动作（问题导向知识库 · 批 4b）
 *
 * 方向别搞反（口径见 reviewEngine 文件头）：
 *   · ✓ 保留 → acceptChange 得新快照 → saveSnapshot 落库，**磁盘文件一个字都不动**；
 *   · ✗ 撤销 → revertChange 得新全文 → writeFile 写盘 → markUserEdit 推指纹（否则下一轮
 *     对账会把用户的回滚当成 AI 改的）→ 把新全文交回给页面。
 * 每处理一条重算 diff 刷新批注；快照与当前内容收敛到一致时顺手把快照对齐到当前全文，
 * 三态自动翻绿——没有整页确认按钮。
 *
 * 审查只针对**应用外面**改的内容（Claude Code / MCP 那条路）。用户自己在编辑器里写的
 * 不进审查流——落盘后由 noteUserSave 把快照一并推到新内容，否则纯内容比对会把用户
 * 自己敲的字列成待审查条目（审查引擎不看是谁改的，见 reviewEngine）。
 *
 * 不参与审查的页面（摘录、主题总结、索引之外的页）整块静默：state 恒为 null，什么都不出。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import {
  acceptChange,
  getReviewRow,
  isReviewable,
  listChanges,
  markReviewed,
  pageReviewState,
  revertChange,
  saveSnapshot,
  type PageReviewState,
  type ReviewRow,
} from '@/services/wiki/reviewEngine';
import { writeFile } from '@/services/wiki/wikiService';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

export interface PageReview {
  /** null = 这一页不参与审查，或审查行还没读到 */
  state: PageReviewState | null;
  changes: ReviewChange[];
  busy: boolean;
  accept: (changeId: string) => void;
  revert: (changeId: string) => void;
  markSeen: () => void;
  /** 用户自己存了盘：把快照一并推到这一版，自己的改动不进审查流 */
  noteUserSave: (content: string) => void;
}

/** 处理到只差块间空白时直接把快照对齐到当前全文：逐字节一致，reviewedAt 也跟着推到现在 */
function settleSnapshot(snapshot: string, current: string): string {
  return pageReviewState({ reviewSnapshot: snapshot }, current) === 'clean' ? current : snapshot;
}

export function usePageReview(
  rel: string,
  content: string,
  type: WikiPageType | undefined,
  onContentChange?: (next: string) => void,
): PageReview {
  const root = useWikiStore(s => s.root);
  const setReviewState = useWikiIndexStore(s => s.setReviewState);
  const reviewable = type !== undefined && isReviewable(type);
  // undefined = 还没读到审查行（区别于 null = 库里没有这一页 = 从未审查）
  const [row, setRow] = useState<ReviewRow | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setRow(undefined);
    if (!root || !reviewable) return;
    let alive = true;
    getReviewRow(root, rel)
      .then(r => { if (alive) setRow(r); })
      .catch(() => { /* 读不到审查行就整块静默，正文照常看 */ });
    return () => { alive = false; };
  }, [root, rel, reviewable]);

  const state = useMemo(
    () => (row === undefined ? null : pageReviewState(row, content)),
    [row, content],
  );
  const changes = useMemo(
    () => (row === undefined ? [] : listChanges(row, content)),
    [row, content],
  );

  /** 一次动作之后：记下新快照，并把这一页的三态推给全库徽标 */
  const applySnapshot = useCallback((snapshot: string, current: string) => {
    setRow({ rel, reviewSnapshot: snapshot, reviewedAt: Date.now() });
    setReviewState(rel, pageReviewState({ reviewSnapshot: snapshot }, current));
  }, [rel, setReviewState]);

  const accept = useCallback((changeId: string) => {
    const snapshot = row?.reviewSnapshot;
    if (!root || busy || snapshot === null || snapshot === undefined) return;
    setBusy(true);
    void (async () => {
      try {
        const next = settleSnapshot(acceptChange(snapshot, content, changeId), content);
        await saveSnapshot(root, rel, next);
        applySnapshot(next, content);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : i18n.t('editor:review.keepFailed'));
      } finally {
        setBusy(false);
      }
    })();
  }, [root, rel, content, row, busy, applySnapshot]);

  const revert = useCallback((changeId: string) => {
    const snapshot = row?.reviewSnapshot;
    if (!root || busy || snapshot === null || snapshot === undefined) return;
    setBusy(true);
    void (async () => {
      try {
        const next = revertChange(content, snapshot, changeId);
        await writeFile(root, rel, next);
        // 指纹要赶在下一轮对账之前推到刚写下去的这一版，否则回滚会被当成 AI 改的
        await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响回滚 */ });
        const settled = settleSnapshot(snapshot, next);
        if (settled !== snapshot) await saveSnapshot(root, rel, settled);
        applySnapshot(settled, next);
        onContentChange?.(next);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : i18n.t('editor:review.revertFailed'));
      } finally {
        setBusy(false);
      }
    })();
  }, [root, rel, content, row, busy, applySnapshot, onContentChange]);

  /**
   * 用户自己存盘之后调：把快照推到刚写下去的这一版。
   *
   * 只在这一页**已经审查过**（有快照）时才推——从未审查的页面保持 never，
   * 不能因为用户改了个错别字就把整页当成已审查。
   * 有待审查改动时正文是只读的，所以这里不会把 AI 的改动顺手吞掉。
   */
  const noteUserSave = useCallback((next: string) => {
    if (!root) return;
    const snapshot = row?.reviewSnapshot;
    if (snapshot === null || snapshot === undefined) return;
    // 先同步推本地行：content 与 row 在同一次渲染里一起变，
    // 否则中间会闪一帧 dirty，正文被切成只读批注视图、编辑器连同光标一起没了
    applySnapshot(next, next);
    void saveSnapshot(root, rel, next).catch(() => { /* 落库失败下次保存再推 */ });
  }, [root, rel, row, applySnapshot]);

  const markSeen = useCallback(() => {
    if (!root || busy) return;
    setBusy(true);
    void (async () => {
      try {
        await markReviewed(root, rel, content);
        applySnapshot(content, content);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : i18n.t('editor:review.markFailed'));
      } finally {
        setBusy(false);
      }
    })();
  }, [root, rel, content, busy, applySnapshot]);

  return { state, changes, busy, accept, revert, markSeen, noteUserSave };
}
