/**
 * DeleteMaterialDialog — 删除资料确认（照原型 materials.js 的 `P.modals.delBook`）。
 *
 * 真正删除资料只在资料列表与整屏阅读里有。确认后先把它从所在主题的 book_ids 摘掉（setBooksTopics），
 * 再删资料本身；删除不可撤销，toast 不带撤销。资料列表勾选后的批量删除也走这里（传 books）。
 */

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { setBooksTopics } from '@/services/topics/setBooksTopics';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { DANGER, DIALOG, FOOT, GHOST, SUB, TITLE } from '@/components/topics/TopicDialogs';
import { truncateTitle } from '@/components/topics/topicVisuals';

export function DeleteMaterialDialog({ book, books, skipTopicRels, onOpenChange, onDeleted }: {
  /** 待删资料；null = 不开 */
  book: Book | null;
  /** 批量删除：给了且非空就按这一批删，忽略 book */
  books?: Book[] | null;
  /** 这些主题的 book_ids 不从盘上改：调用方正开着它、会走打开中文档的写入链路自己摘（在 onDeleted 里） */
  skipTopicRels?: string[];
  onOpenChange: (open: boolean) => void;
  onDeleted?: (bookId: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const removeBook = useBookStore(s => s.removeBook);
  const [busy, setBusy] = useState(false);

  const targets = useMemo(() => (books && books.length > 0 ? books : book ? [book] : []), [book, books]);
  const bulk = targets.length > 1;
  const one = targets.length === 1 ? targets[0] : null;

  const topics = useMemo(() => {
    const bookTopics = buildBookTopicIndex(index);
    const rels = new Set(targets.flatMap(target => bookTopics.get(target.id) ?? []));
    return [...rels].map(rel => index.byRel.get(rel)).filter((page): page is WikiPage => page !== undefined);
  }, [targets, index]);

  const confirm = async () => {
    if (targets.length === 0 || busy) return;
    setBusy(true);
    try {
      const ids = targets.map(target => target.id);
      const onDisk = topics.map(page => page.rel).filter(topicRel => !skipTopicRels?.includes(topicRel));
      if (root && onDisk.length > 0) await setBooksTopics(root, ids, [], onDisk);
      for (const id of ids) await removeBook(id);
      onOpenChange(false);
      toast('资料已删除');
      for (const id of ids) onDeleted?.(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={targets.length > 0} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>{bulk ? '删除选中的资料？' : '删除这份资料？'}</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {bulk ? (
            <>
              选中的资料会从各自所在的主题里一起消失，删除后无法恢复。
              <br />
              只想让它们离开主题，用「放进主题…」里的「移出主题」就行。
            </>
          ) : (
            <>
              {one && `「${truncateTitle(one.title, 40)}」`}
              {topics.length > 0
                ? <>还在主题<b>「{truncateTitle(topics[0].title, 16)}」</b>里，删除后会从这个主题里一起消失。</>
                : '不在任何主题里。'}
              删除后无法恢复。
              {topics.length > 0 && (
                <>
                  <br />
                  只想让它离开主题，到那个主题里点「移出」就行。
                </>
              )}
            </>
          )}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>取消</AlertDialogCancel>
          <Button variant="outline" disabled={busy} onClick={() => void confirm()} className={DANGER}>
            {busy ? '删除中…' : '删除资料'}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
