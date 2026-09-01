export interface ReaderHandle {
  jumpTo(position: string): Promise<void>;
  removeHighlight(): void;
  getProgress(): number;
  getCurrentPosition(): string;
}

export type PositionFormat =
  | { type: 'page'; page: number }
  | { type: 'para'; para: number }
  | { type: 'cfi'; cfi: string }
  | { type: 'unknown' };

export function parsePosition(position: string): PositionFormat {
  if (position.startsWith('page:')) {
    const page = parseInt(position.slice(5), 10);
    return isNaN(page) ? { type: 'unknown' } : { type: 'page', page };
  }
  if (position.startsWith('para:')) {
    const para = parseInt(position.slice(5), 10);
    return isNaN(para) ? { type: 'unknown' } : { type: 'para', para };
  }
  if (position.startsWith('epubcfi(')) {
    return { type: 'cfi', cfi: position };
  }
  return { type: 'unknown' };
}

export function formatPagePosition(page: number): string {
  return `page:${page}`;
}

export function formatParaPosition(para: number): string {
  return `para:${para}`;
}

/**
 * 阅读器外壳能力：形态、放大缩小、拖窗把手——ReaderPage 与 TranscriptReaderPage 同款。
 * 阅读器自己不持有摆放状态，只把这几件事转成按钮和把手；状态在承载页
 * （FullScreenReaderPage）那边。
 */
export interface ReaderShell {
  /** 内容库侧栏收起：顶栏最左让开 macOS overlay 标题栏的红绿灯 */
  trafficLightInset?: boolean;
  /** 放大态：阅读栏铺满画布主体 */
  maximized: boolean;
  /** 浮窗态：阅读栏浮在画布上（顶栏据此给「贴回左栏」） */
  floating: boolean;
  /** 放大 / 缩小 */
  onToggleMaximize: () => void;
  /** 浮窗贴回左栏（拖到左边缘吸附是另一条路，这里是按钮那条） */
  onDockBack: () => void;
  /** 顶栏 = 拖窗把手：按下开始拖，贴边态越过阈值即转浮窗 */
  onHeaderMouseDown: (e: React.MouseEvent) => void;
  /** 关闭阅读栏 → 画布全宽（顶栏 ✕ 与 Esc 共用） */
  onClose: () => void;
  /**
   * 关闭键的表达：'close'（默认）= ✕「关闭阅读栏」；'back' = ← 「返回」。
   * 整屏阅读没有「收起阅读栏」的语义，onClose 就是弹栈回来时那一屏，顶栏也得这么说。
   */
  closeLabel?: 'close' | 'back';
}
