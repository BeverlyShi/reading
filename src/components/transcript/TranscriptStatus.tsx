/**
 * 音视频条目的转写状态字：未转写 / 转写中 / 已转写 / 转写失败（PRD 5.1：首页卡片、表格、原文页页头口径一致）。
 * 非 transcript 格式返回 null。灰字展示，不用徽标。
 */
import { useTranslation } from 'react-i18next';
import { useBookStore } from '@/stores/bookStore';
import type { Book } from '@/types/book';

export type TranscriptStatus = 'none' | 'running' | 'ready' | 'failed';

export function useTranscriptStatus(book: Pick<Book, 'id' | 'format' | 'transcriptReady'> | undefined): TranscriptStatus | null {
  const id = book?.id ?? '';
  const media = book?.format === 'transcript';
  // 非音视频不去读转写状态（测试里常只 mock 一部分 store）
  const running = useBookStore(s => media && !!s.transcribingIds?.has(id));
  const failed = useBookStore(s => media && !!s.transcribeErrors?.[id]);
  if (!book || !media) return null;
  if (running) return 'running';
  if (failed) return 'failed';
  return book.transcriptReady ? 'ready' : 'none';
}

/** 状态字（随界面语言）；非音视频返回 null */
export function useTranscriptStatusLabel(book: Pick<Book, 'id' | 'format' | 'transcriptReady'> | undefined): string | null {
  const { t } = useTranslation('reader');
  const status = useTranscriptStatus(book);
  return status ? t(`transcript.status.${status}`) : null;
}

/** 行内灰字：「 · 已转写」这类，跟在类型 / 来源后面；非音视频不渲染 */
export function TranscriptStatusText({ book, className }: {
  book: Pick<Book, 'id' | 'format' | 'transcriptReady'> | undefined;
  className?: string;
}) {
  const label = useTranscriptStatusLabel(book);
  if (!label) return null;
  return <span data-transcript-status="" className={className}>{label}</span>;
}
