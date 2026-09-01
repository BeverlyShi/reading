import type { BreadcrumbItem } from '@/components/Breadcrumb';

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
 * 阅读器外壳能力：顶栏面包屑与返回——ReaderPage 与 TranscriptReaderPage 同款。
 * 阅读器自己不知道自己在哪一层，只把外壳给的面包屑摆到顶栏上；上下文（书库 / 主题）
 * 在承载页（FullScreenReaderPage）那边。
 */
export interface ReaderShell {
  /** 内容库侧栏收起：顶栏最左让开 macOS overlay 标题栏的红绿灯 */
  trafficLightInset?: boolean;
  /** 顶栏面包屑：书库 / 主题名 / 书名（最后一项是当前这本书，不可点） */
  breadcrumb: BreadcrumbItem[];
  /** 返回来时那一屏（顶栏返回钮与 Esc 共用） */
  onClose: () => void;
}
