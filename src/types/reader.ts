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
 * 阅读器外壳能力——ReaderPage 与 TranscriptReaderPage 同款。
 * 顶栏（面包屑 / 返回钮 / 红绿灯让位）已收归 App 的统一顶栏（见 AppTopBar），
 * 阅读器这边只剩「怎么离开这一屏」这一件事：Esc 与打不开书时的兜底返回都走它。
 */
export interface ReaderShell {
  /** 返回来时那一屏 */
  onClose: () => void;
}
