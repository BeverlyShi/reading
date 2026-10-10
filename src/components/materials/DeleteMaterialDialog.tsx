/**
 * DeleteMaterialDialog — 删除资料确认（照原型 materials.js 的 `P.modals.delBook`）。
 *
 * 真正删除资料只在资料列表与整屏阅读里有。确认后先把它从所在主题的 book_ids 摘掉（setBooksTopics），
 * 再删资料本身；删除不可撤销，toast 不带撤销。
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
import { Trans, useTranslation } from 'react-i18next';

export function DeleteMaterialDialog({ book, skipTopicRels, onOpenChange, onDeleted }: {
  /** 待删资料；null = 不开 */
  book: Book | null;
  /** 这些主题的 book_ids 不从盘上改：调用方正开着它、会走打开中文档的写入链路自己摘（在 onDeleted 里） */
  skipTopicRels?: string[];
  onOpenChange: (open: boolean) => void;
  onDeleted?: (bookId: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const removeBook = useBookStore(s => s.removeBook);
  const [busy, setBusy] = useState(false);
  const { t } = useTranslation('materials');

  const topics = useMemo(() => (book ? buildBookTopicIndex(index).get(book.id) ?? [] : [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page !== undefined), [book, index]);

  const confirm = async () => {
    if (!book || busy) return;
    setBusy(true);
    try {
      const onDisk = topics.map(page => page.rel).filter(topicRel => !skipTopicRels?.includes(topicRel));
      if (root && onDisk.length > 0) await setBooksTopics(root, [book.id], [], onDisk);
      await removeBook(book.id);
      onOpenChange(false);
      toast(t('deleteDialog.deleted'));
      onDeleted?.(book.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('deleteDialog.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={book !== null} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>{t('deleteDialog.title')}</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {book && t('deleteDialog.bookTitle', { title: truncateTitle(book.title, 40) })}
          {topics.length > 0 ? (
            <>
              <Trans
                t={t}
                i18nKey="deleteDialog.inTopics"
                count={topics.length}
                values={{ titles: topics.map(page => truncateTitle(page.title, 16)).join(t('listSeparator')) }}
                components={{ b: <b /> }}
              />
              <br />
              {t('deleteDialog.removeHint')}
            </>
          ) : t('deleteDialog.notInTopics')}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>{t('cancel')}</AlertDialogCancel>
          <Button variant="outline" disabled={busy} onClick={() => void confirm()} className={DANGER}>
            {busy ? t('deleteDialog.deleting') : t('deleteDialog.confirm')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
