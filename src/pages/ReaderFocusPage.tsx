/**
 * ReaderFocusPage — 不在主题工作区里的原文阅读壳（整屏阅读页退役后剩下的那一屏）。
 *
 * 整屏阅读 = 主题页的专注态（见 WikiPageShell）：书归了主题，从哪打开都落到那个主题里读。
 * 这一屏只接主题工作区接不住的：未归类的原文（面包屑「主题 / 未归类 / 书名」，「未归类」主题壳）、
 * 转写稿（标签里读不了）、窄屏（没有标签页）。长相与专注态一致——侧栏折起、只有正文，文档头的 ⤢ 是按下态，
 * 再点、面包屑的 ⤢、Esc 都是返回来时那一屏。顶栏右侧留一个「···」（放进主题 / 复制 ID / 删除资料）。
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { EmbeddedBookReader } from '@/components/wiki/EmbeddedBookReader';
import { AssignTopicsDialog } from '@/components/topics/AssignTopicsDialog';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { MaterialMenu } from '@/components/materials/MaterialActions';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import { topicOf, type ReaderFrom } from '@/types/navigation';

const NOOP = () => {};

export function ReaderFocusPage({ bookId, from, locate, onLocated, onBack, onOpenTopic, onDeleted }: {
  bookId: string;
  /** 从哪进来的：从某个主题页进来（窄屏）时文档头把它当当前主题 */
  from?: ReaderFrom;
  /** 一次性指令：正文就绪后跳到这个位置（知识页里点书角标带过来的） */
  locate?: string;
  /** 跳完（或确定跳不了）回调，外壳据此把这一屏的 locate 抹掉 */
  onLocated?: () => void;
  /** 退出（⤢ / Esc / 顶栏返回）：回来时那一屏 */
  onBack: () => void;
  /** 文档头的所在主题 chip */
  onOpenTopic: (rel: string) => void;
  /** 资料删掉之后（回资料列表） */
  onDeleted: () => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);
  const [assigning, setAssigning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const topicRel = topicOf(from) ?? undefined;
  const transcript = book?.format === 'transcript';
  // 转写稿阅读器接不住位置，当场回调让外壳把它抹掉
  useEffect(() => { if (transcript && locate) onLocated?.(); }, [transcript, locate, onLocated]);

  const menu = book && topBarSlot && createPortal(
    <MaterialMenu
      bookId={book.id}
      title={book.title}
      onAssign={() => setAssigning(true)}
      onDelete={() => setDeleting(true)}
    />,
    topBarSlot,
  );

  return (
    <div className="h-full min-w-0 bg-background">
      {menu}
      {transcript ? (
        <TranscriptReaderPage key={bookId} bookId={bookId} />
      ) : (
        <EmbeddedBookReader
          key={bookId}
          bookId={bookId}
          active
          onFocusIn={NOOP}
          focused
          onToggleFocus={onBack}
          topicRel={topicRel}
          onOpenTopic={onOpenTopic}
          locate={locate}
          onLocated={onLocated}
        />
      )}
      {book && (
        <>
          <AssignTopicsDialog bookIds={assigning ? [book.id] : null} onOpenChange={setAssigning} />
          <DeleteMaterialDialog book={deleting ? book : null} onOpenChange={setDeleting} onDeleted={onDeleted} />
        </>
      )}
    </div>
  );
}
