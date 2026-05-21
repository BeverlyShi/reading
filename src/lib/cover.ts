import { Book } from "@/types/book";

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

export function getStatusLabel(book: Book): string {
  if (!book.progress || book.progress.progressPercent === 0) {
    return '未读';
  }
  const { lastReadAt, currentChapter } = book.progress;
  if (!lastReadAt) return '未读';

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const lastReadDate = new Date(lastReadAt);
  const lastReadDayStart = new Date(
    lastReadDate.getFullYear(),
    lastReadDate.getMonth(),
    lastReadDate.getDate()
  );
  const daysDiff = Math.floor(
    (todayStart.getTime() - lastReadDayStart.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (daysDiff === 0) return currentChapter ? `今天 · ${currentChapter}` : '今天';
  if (daysDiff === 1) return '昨天';
  if (daysDiff < 30) return `${daysDiff}天前`;
  return '很久前';
}
