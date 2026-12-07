/**
 * usePageReview — 一页的审查态与三个动作（问题导向知识库 · 批 4b）
 *
 * 只审「用户写过的页被外部改了正文」（口径见 reviewEngine 文件头）。方向别搞反：
 *   · ✓ 保留 → acceptChange 得新快照 → saveSnapshot 落库，**磁盘文件一个字都不动**；
 *   · ✗ 撤销 → revertChange 得新全文 → writeFile 写盘 → markUserEdit 推指纹（否则下一轮
 *     对账会把用户的回滚当成 AI 改的）→ 把新全文交回给页面；
 *   · 全部保留 → 快照直接对齐到当前全文；
 *   · 全部撤销（只有速递页给这个按钮）→ 快照整份写回磁盘 → markUserEdit，页面回到用户最后存的那一版。
 * 每处理一条重算 diff 刷新批注；快照与当前内容收敛到一致时顺手把快照对齐到当前全文，状态自动翻绿。
 *
 * 用户自己在编辑器里写的不进审查流——落盘后由 noteUserSave 把用户这次的修改并进快照，否则纯内容
 * 比对会把用户自己敲的字列成待审查条目（审查引擎不看是谁改的，见 reviewEngine）。待审查时不锁页，
 * 2026-10-18 起批注展开时也能直接编辑（Word / 飞书那样）：保存不再等于全部保留——用户改在 AI 没动过的地方，
 * AI 的批注留着；改在 AI 改过的那一段里，那一条算保留（三方合并，见 liveReview）。
 *
 * 不参与审查的页面（摘录、索引之外的页、用户没写过的页）整块静默：state 恒为 null，什么都不出。
 * 速递不在索引里、没有页面类型，由调用方传 `{ always: true }` 显式开启（审查行照样按路径记在 wiki_page_state）。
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
import { mergeOnSave } from '@/services/wiki/liveReviewDocs';
import { writeFile } from '@/services/wiki/wikiService';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

export interface PageReview {
  /** null = 这一页不参与审查，或审查行还没读到 */
  state: PageReviewState | null;
  changes: ReviewChange[];
  /** 审查快照（用户最后认可的版本）；不审或还没读到是 null */
  snapshot: string | null;
  busy: boolean;
  accept: (changeId: string) => void;
  revert: (changeId: string) => void;
  /** 全部保留：快照对齐到当前全文 */
  acceptAll: () => void;
  /** 全部撤销：快照整份写回磁盘 */
  revertAll: () => void;
  /** 用户自己存了盘：把这次的修改并进快照，自己的改动不进审查流（AI 的待审改动留着） */
  noteUserSave: (content: string) => void;
  /** 边看批注边编辑时点了 ✓：编辑器算好的新快照直接落库 */
  acceptSnapshot: (snapshot: string) => void;
}

/** 处理到只差块间空白时直接把快照对齐到当前全文：逐字节一致，reviewedAt 也跟着推到现在 */
function settleSnapshot(snapshot: string, current: string): string {
  return pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, current) === 'clean' ? current : snapshot;
}

const NO_CHANGES: ReviewChange[] = [];

export function usePageReview(
  rel: string,
  content: string,
  type: WikiPageType | undefined,
  onContentChange?: (next: string) => void,
  opts?: { always?: boolean },
): PageReview {
  const root = useWikiStore(s => s.root);
  const setReviewState = useWikiIndexStore(s => s.setReviewState);
  const reviewable = !!opts?.always || (type !== undefined && isReviewable(type));
  // undefined = 还没读到审查行（区别于 null = 库里没有这一页 = 不审）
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

  // 没读到行、库里没这一页、用户没写过、类型不审 → 整块静默
  const active = reviewable && !!row?.editedByUser;
  // 状态与条目一次算出：快照与全文逐字节相同（用户自己存盘后的常态）就不 diff——
  // 整篇按块比一遍在 200 节的页面上要 20ms，每次存盘都白算一遍
  const { state, changes } = useMemo((): { state: PageReviewState | null; changes: ReviewChange[] } => {
    if (!active || !row) return { state: null, changes: NO_CHANGES };
    if (row.reviewSnapshot === null || row.reviewSnapshot === content) return { state: 'clean', changes: NO_CHANGES };
    const list = listChanges(row, content);
    return { state: list.length === 0 ? 'clean' : 'dirty', changes: list.length === 0 ? NO_CHANGES : list };
  }, [active, row, content]);

  /** 一次动作之后：记下新快照，并把这一页的审查态推给全库徽标 */
  const applySnapshot = useCallback((snapshot: string, current: string) => {
    setRow({ rel, reviewSnapshot: snapshot, reviewedAt: Date.now(), editedByUser: true });
    setReviewState(rel, pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, current));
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
   * 用户自己存盘之后调，这一页从此算「用户写过」。没有待审改动时快照直接推到这一版；
   * 有的话把用户这次的修改（content → next）并进快照，AI 的批注留着（mergeOnSave）。
   */
  const noteUserSave = useCallback((next: string) => {
    if (!root) return;
    const snapshot = row?.editedByUser && row.reviewSnapshot !== null ? row.reviewSnapshot : null;
    let merged = next;
    if (snapshot !== null) {
      try {
        merged = mergeOnSave(snapshot, content, next, rel);
      } catch {
        merged = next;
      }
    }
    // 先同步推本地行：content 与 row 在同一次渲染里一起变，
    // 否则中间会闪一帧 dirty，正文被切成批注视图、编辑器连同光标一起没了
    applySnapshot(merged, next);
    void saveSnapshot(root, rel, merged).catch(() => { /* 落库失败下次保存再推 */ });
  }, [root, rel, row, content, applySnapshot]);

  const acceptSnapshot = useCallback((next: string) => {
    if (!root) return;
    applySnapshot(next, content);
    void saveSnapshot(root, rel, next).catch(() => { toast.error(i18n.t('editor:review.keepFailed')); });
  }, [root, rel, content, applySnapshot]);

  const acceptAll = useCallback(() => {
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

  const revertAll = useCallback(() => {
    const snapshot = row?.reviewSnapshot;
    if (!root || busy || snapshot === null || snapshot === undefined) return;
    setBusy(true);
    void (async () => {
      try {
        await writeFile(root, rel, snapshot);
        // 同 revert：指纹推到写回的这一版，免得被当成外部改的
        await markUserEdit(root, rel, snapshot).catch(() => { /* 归属记不上不影响回滚 */ });
        applySnapshot(snapshot, snapshot);
        onContentChange?.(snapshot);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : i18n.t('editor:review.revertFailed'));
      } finally {
        setBusy(false);
      }
    })();
  }, [root, rel, row, busy, applySnapshot, onContentChange]);

  const snapshot = active && row ? row.reviewSnapshot : null;
  return { state, changes, snapshot, busy, accept, revert, acceptAll, revertAll, noteUserSave, acceptSnapshot };
}
