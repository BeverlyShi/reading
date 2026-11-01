/**
 * DeleteMaterialDialog — 删除资料确认（照原型 materials.js 的 `P.modals.delBook`）。
 *
 * 真正删除资料只在资料列表与整屏阅读里有。确认后先把它从所在主题的 book_ids 摘掉（setBooksTopics），
 * 再删资料本身；删除不可撤销，toast 不带撤销。资料列表勾选后的批量删除也走这里（传 books）。
 * 单删一个照片集换专门的文案：里面的照片一起删（连 app 数据目录里的文件），引用它们的总结页会显示「照片已删除」。
 */

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { setBooksTopics } from '@/services/topics/setBooksTopics';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { useBookStore } from '@/stores/bookStore';
import { usePhotoStore } from '@/stores/photoStore';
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
  const { t } = useTranslation('materials');
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const removeBook = useBookStore(s => s.removeBook);
  const [busy, setBusy] = useState(false);

  const targets = useMemo(() => (books && books.length > 0 ? books : book ? [book] : []), [book, books]);
  const bulk = targets.length > 1;
  const one = targets.length === 1 ? targets[0] : null;
  const album = one?.format === 'photos' ? one : null;
  const albumCount = usePhotoStore(s => (album ? s.summaries[album.id]?.count : undefined));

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
      // 新布局：归属就是文件所在的文件夹，删书时文件一起删，不必先挪出主题
      if (root && onDisk.length > 0 && !isWikiLayoutV2(root)) await setBooksTopics(root, ids, [], onDisk);
      for (const id of ids) await removeBook(id);
      usePhotoStore.getState().forgetAlbums(targets.filter(target => target.format === 'photos').map(target => target.id));
      onOpenChange(false);
      toast(t('deleteDialog.deleted'));
      for (const id of ids) onDeleted?.(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('deleteDialog.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={targets.length > 0} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>
          {bulk ? t('deleteDialog.bulkTitle') : album ? t('deleteDialog.albumTitle', { title: truncateTitle(album.title, 40) }) : t('deleteDialog.title')}
        </AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {album ? (
            <>
              {albumCount !== undefined ? t('deleteDialog.albumBody', { count: albumCount }) : t('deleteDialog.albumBodyNoCount')}
              {t('deleteDialog.irreversible')}
            </>
          ) : bulk ? (
            <>
              {t('deleteDialog.bulkBody')}
              <br />
              {t('deleteDialog.bulkHint')}
            </>
          ) : (
            <>
              {one && t('deleteDialog.bookTitle', { title: truncateTitle(one.title, 40) })}
              {topics.length > 0
                ? <Trans t={t} i18nKey="deleteDialog.inTopic" values={{ title: truncateTitle(topics[0].title, 16) }} components={{ b: <b /> }} />
                : t('deleteDialog.notInTopics')}
              {t('deleteDialog.irreversible')}
              {topics.length > 0 && (
                <>
                  <br />
                  {t('deleteDialog.removeHint')}
                </>
              )}
            </>
          )}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>{t('cancel')}</AlertDialogCancel>
          <Button variant="outline" disabled={busy} onClick={() => void confirm()} className={DANGER}>
            {busy ? t('deleteDialog.deleting') : album ? t('deleteDialog.albumConfirm') : t('deleteDialog.confirm')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
