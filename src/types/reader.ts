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
