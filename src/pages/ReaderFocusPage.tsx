/**
 * ReaderFocusPage — 不在主题工作区里的原文阅读壳（整屏阅读页退役后剩下的那一屏）。
 *
 * 书归了主题，从哪打开都落到那个主题里读（见 WikiPageShell）。这一屏只接主题工作区接不住的：
 * 未归类的原文（面包屑「主题 / 未归类」，「未归类」主题壳）、转写稿（标签里读不了）、窄屏（没有标签页）。
 * 长相与主题页一致：打开是普通态——侧栏照旧、宽屏有一个书名标签（✕ = 返回来时那一屏）；正文上方不再有文档头。
 * 专注态（藏标签、书名进面包屑；侧栏不动）的入口随文档头一起去掉了，面包屑的 ⤢、Esc 仍能退出。
 * 专注与否记在 appTopBarStore.readerFocus（顶栏据此画面包屑），离开这一屏复位。
 * 转写稿接得住时间位置（`t:<ms>`）：交给播放器跳过去。
 * 顶栏右侧留一个「···」（放进主题 / 复制 ID / 删除资料）；转写稿的「提取文字 / 重新提取」在页面自己的文字稿一栏里。
 */

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { PhotoAlbumPage } from '@/pages/PhotoAlbumPage';
import { EmbeddedBookReader } from '@/components/wiki/EmbeddedBookReader';
import { ImageFileTab, PlainFileTab } from '@/components/wiki/FileMaterialTabs';
import { AssignTopicsDialog } from '@/components/topics/AssignTopicsDialog';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { MaterialMenu } from '@/components/materials/MaterialActions';
import { SingleTabStrip } from '@/components/wiki/SingleTabStrip';
import { useIsWide } from '@/components/wiki/usePageTabs';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import { topicOf, type ReaderFrom } from '@/types/navigation';
import type { ReaderEmbedded } from '@/types/reader';

const NOOP = () => {};

export function ReaderFocusPage({ bookId, from, locate, onLocated, onBack, onOpenTopic, onOpenBook, onDeleted }: {
  bookId: string;
  /** 从哪进来的：从某个主题页进来（窄屏）时文档头把它当当前主题 */
  from?: ReaderFrom;
  /** 一次性指令：正文就绪后跳到这个位置（知识页里点书角标带过来的） */
  locate?: string;
  /** 跳完（或确定跳不了）回调，外壳据此把这一屏的 locate 抹掉 */
  onLocated?: () => void;
  /** 离开（关掉书名标签）：回来时那一屏 */
  onBack: () => void;
  /** 文档头的所在主题 chip */
  onOpenTopic: (rel: string) => void;
  /** 照片集里的视频卡片：打开那条音视频原文 */
  onOpenBook?: (bookId: string) => void;
  /** 资料删掉之后（回资料列表） */
  onDeleted: () => void;
}) {
  const { t } = useTranslation('reader');
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);
  const focused = useAppTopBarStore(s => s.readerFocus);
  const setReaderFocus = useAppTopBarStore(s => s.setReaderFocus);
  const wide = useIsWide();
  // 打开是普通态；离开这一屏把专注复位（侧栏跟着回来）
  useEffect(() => {
    setReaderFocus(false);
    return () => setReaderFocus(false);
  }, [setReaderFocus]);
  const [assigning, setAssigning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const topicRel = topicOf(from) ?? undefined;
  const transcript = book?.format === 'transcript';
  const photos = book?.format === 'photos';
  // 照片集接不住位置，当场回调让外壳把它抹掉
  useEffect(() => { if (photos && locate) onLocated?.(); }, [photos, locate, onLocated]);
  // 照片集与音视频页的文档头（⤢ 专注、所在主题）
  const docHeadEmbedded = useMemo<ReaderEmbedded>(() => ({
    focused,
    onToggleFocus: () => setReaderFocus(!focused),
    topicRel,
    onOpenTopic,
  }), [focused, setReaderFocus, topicRel, onOpenTopic]);
  // 转写稿的位置是时间（`t:<ms>`，书角标带过来的）：交给播放器跳，外壳当场把 locate 抹掉；认不出的位置直接抹掉
  const [seek, setSeek] = useState<{ bookId: string; ms: number } | null>(null);
  useEffect(() => {
    if (!transcript || !locate) return;
    const m = /^t:(\d+)/.exec(locate);
    if (m) setSeek({ bookId, ms: Number(m[1]) });
    onLocated?.();
  }, [transcript, locate, onLocated, bookId]);

  const menu = book && topBarSlot && createPortal(
    <>
      <MaterialMenu
        bookId={book.id}
        title={book.title}
        onAssign={() => setAssigning(true)}
        onDelete={() => setDeleting(true)}
      />
    </>,
    topBarSlot,
  );

  return (
    <div className="flex h-full min-w-0 flex-col bg-background">
      {menu}
      {wide && !focused && <SingleTabStrip title={book?.title ?? t('focus.sourceFallback')} mark={photos ? 'photos' : 'book'} onClose={onBack} />}
      <div className="min-h-0 flex-1">
      {book?.format === 'image' ? (
        <ImageFileTab key={bookId} book={book} active onFocusIn={NOOP} />
      ) : book?.format === 'file' ? (
        <PlainFileTab key={bookId} book={book} onFocusIn={NOOP} />
      ) : transcript ? (
        <TranscriptReaderPage key={bookId} bookId={bookId} initialSeekMs={seek?.bookId === bookId ? seek.ms : null} />
      ) : photos ? (
        <PhotoAlbumPage key={bookId} bookId={bookId} embedded={docHeadEmbedded} onOpenBook={onOpenBook} />
      ) : (
        <EmbeddedBookReader
          key={bookId}
          bookId={bookId}
          active
          onFocusIn={NOOP}
          focused={focused}
          onToggleFocus={() => setReaderFocus(!focused)}
          topicRel={topicRel}
          onOpenTopic={onOpenTopic}
          locate={locate}
          onLocated={onLocated}
        />
      )}
      </div>
      {book && (
        <>
          <AssignTopicsDialog bookIds={assigning ? [book.id] : null} onOpenChange={setAssigning} />
          <DeleteMaterialDialog book={deleting ? book : null} onOpenChange={setDeleting} onDeleted={onDeleted} />
        </>
      )}
    </div>
  );
}
