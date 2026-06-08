export interface Translation {
  id: string;
  bookId: string;
  sourceText: string;
  targetText: string;
  contextSentence?: string;
  cfiPosition?: string;
  highlightType: 'word' | 'sentence';
  provider: string;
  createdAt: number;
  isFlashcard: boolean;
}

export interface TranslationResult {
  translation: string;
  partOfSpeech?: string;
  explanation?: string;
  /** true → 译文因长度上限被截断，仅返回了前半部分 */
  truncated?: boolean;
}

export interface SelectionParams {
  cfiRange: string;
  selectedText: string;
  contextSentence: string;
  x: number;
  y: number;
  yBottom: number;
}

export interface BubbleState {
  visible: boolean;
  /** true → 显示选中操作条；false → 不显示（visible 控制翻译气泡，二者互斥） */
  showActionBar: boolean;
  x: number;
  y: number;
  yBottom: number;
  selectedText: string;
  cfiRange: string;
  contextSentence: string;
  result: TranslationResult | null;
  loading: boolean;
  error: string | null;
  savedId: string | null;
}
