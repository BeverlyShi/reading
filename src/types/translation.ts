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
  /**
   * x/y/yBottom 一律是**阅读器根元素（= 阅读区 relative 容器）坐标系**，不是视口坐标：
   * 选区操作条和翻译气泡都 absolute 挂在那个容器里（定位算法见 lib/bubblePosition.ts）。
   * 上报前用 lib/selectionCoords.ts 的 toContainerCoords 把 range 的视口坐标换算过去，
   * 否则阅读器一旦嵌在侧栏 / 页头之后（订阅阅读面板、主题工作区原文标签），弹层会整体偏移。
   */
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
