export interface TocItem {
  id: string;
  label: string;
  href: string;
  subitems: TocItem[];
}

export interface BookProgress {
  progressPercent: number;
  currentChapter?: string;
  lastReadAt?: number;
  cfiPosition?: string;
}

export interface Book {
  id: string;
  filePath: string;
  title: string;
  author: string;
  language: string;
  coverData?: string;
  format: 'epub' | 'pdf' | 'article';
  totalChars?: number;
  toc?: TocItem[];
  createdAt: number;
  progress?: BookProgress;
  aiSummary?: string;
  tags?: string[];
  topicId?: string | null;
}

export type SortOption = 'recent' | 'created' | 'title' | 'progress';

export type ReadingStatus = 'unread' | 'reading' | 'done';

export interface Topic {
  id: string;
  name: string;
}

// ── Reader settings ────────────────────────────────────────────────────────

export type ReaderTheme = 'light' | 'warm' | 'dark';

export interface ReaderSettings {
  fontFamily: string;
  fontSize: number;
  theme: ReaderTheme;
}

export const READER_FONTS = [
  { label: 'Georgia',        value: '"Georgia", serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif' },
  { label: 'System',         value: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' },
  { label: 'Arial',          value: '"Arial", Helvetica, sans-serif' },
] as const;

export const READER_FONT_SIZES = [12, 14, 16, 18, 20, 22, 24] as const;

export const READER_SETTINGS_DEFAULTS: ReaderSettings = {
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontSize: 16,
  theme: 'light',
};
