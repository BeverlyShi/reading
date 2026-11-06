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
  /**
   * 'photos' = 照片集（原文）：photos 表挂在它下面，file_path 见迁移 v108。
   * 'image' = 一张图片、'file' = 其余任何格式：只存放和打开，不解析正文；file_path 指向 wiki 里的副本。
   */
  format: 'epub' | 'pdf' | 'article' | 'transcript' | 'photos' | 'image' | 'file';
  /** 视频/音频转写（BEV-209/transcript）：原媒体文件路径，仅引用、不复制进 App */
  mediaPath?: string;
  /** 来源页面 URL：article = 原文链接；transcript 播客（BEV-250）= 单集页链接（provenance + 转写重解析锚点） */
  sourceUrl?: string;
  /** transcript 是否已转写完成（有 transcript_segments）——决定卡片「待解析」是否消除（BEV-215） */
  transcriptReady?: boolean;
  totalChars?: number;
  toc?: TocItem[];
  createdAt: number;
  progress?: BookProgress;
  aiSummary?: string;
  tags?: string[];
  topicId?: string | null;
  /** 归类来源（BEV-159）：'user' = 手动归类（钉住 📌，AI 不挪），'ai' = AI 自动归类 */
  topicSource?: TopicSource | null;
  /** 首次打开时间（见迁移 v100）：null = 还没点开过，即「未读」，资料列表与侧栏「未归类」要在这份上亮红点 */
  firstOpenedAt?: number | null;
  /** 原文文件相对 wiki 根的路径（迁移 v110，主题即文件夹）：null = 还没落盘 */
  relPath?: string | null;
  /** 原文文件内容的 sha1（迁移 v110）：Finder 里挪了文件靠它认回来 */
  fileHash?: string | null;
}

export type SortOption = 'recent' | 'created' | 'title' | 'progress';

export type ReadingStatus = 'unread' | 'reading' | 'done';

/** 主题/归类的来源标识（BEV-159 / AC3）：'user' = 手动管理（AI 永不覆盖），'ai' = AI 自动归类 */
export type TopicSource = 'ai' | 'user';

export interface Topic {
  id: string;
  name: string;
  source: TopicSource;
  /** 主题摘要（AI 归类时写入，可能为空）。主题视图不展示，MCP 的 browse_library 要用 */
  summary?: string;
}

// ── Reader settings ────────────────────────────────────────────────────────

export interface ReaderSettings {
  fontFamily: string;
  fontSize: number;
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
};
