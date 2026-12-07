import { Book, ReadingStatus } from "@/types/book";
import { getProgress } from "@/stores/entityCache";

const COVER_COLORS = [
  '#1a1a2e', '#16213e', '#1a472a', '#2d1b69',
  '#4a1942', '#2c3e50', '#1b2a4a', '#3d2314',
];

export function getPlaceholderColor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash << 5) - hash + title.charCodeAt(i);
    hash = hash & hash;
  }
  return COVER_COLORS[Math.abs(hash) % COVER_COLORS.length];
}

export function getReadingStatus(book: Book): ReadingStatus {
  // 进度走 progress 实体（Book.progress 只是书库加载那一刻的快照）
  const pct = getProgress(book.id)?.progressPercent ?? book.progress?.progressPercent ?? 0;
  if (pct >= 100) return 'done';
  if (pct > 0) return 'reading';
  return 'unread';
}
