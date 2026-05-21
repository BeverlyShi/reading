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
