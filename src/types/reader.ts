import type { ReactNode } from 'react';
export interface ReaderHandle {
  /** 跳到某个位置；跳成了返回 true，位置不认或目标还没渲染出来返回 false（调用方可以过一会儿再试） */
  jumpTo(position: string): Promise<boolean>;
  removeHighlight(): void;
  getProgress(): number;
  getCurrentPosition(): string;
  /** 一处高亮此刻在哪（阅读区容器坐标）；不在当前视图里返回 null。只有能画高亮的阅读器（文章、PDF）实现 */
  highlightAnchor?(id: string): HighlightAnchor | null;
  /** 滚到这处高亮并闪一下；落不回正文返回 false */
  revealHighlight?(id: string): boolean;
  /** 视口坐标上压着的是哪一处高亮（没有返回 null） */
  highlightAt?(x: number, y: number): string | null;
  /** 清掉阅读器自己画的选区（PDF 的选区不是浏览器选区，removeAllRanges 管不着） */
  clearSelection?(): void;
}

/**
 * 高亮的弹层锚点（阅读区容器坐标）：x 水平中心、y 顶、yBottom 底，同 SelectionParams；
 * left / right 是正文列的左右边——弹层不超出正文。
 */
export interface HighlightAnchor {
  x: number;
  y: number;
  yBottom: number;
  /** 最后一行的左端：笔记卡片从这里起 */
  lastLineLeft: number;
  left: number;
  right: number;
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

/**
 * PDF 里一段字的位置：`page:<页>:<起>-<止>`，跨页时 `page:<页>:<起>-<止页>:<止>`。
 * 页从 1 起；起止是 PDFium 文字页里的字序号（止不含）。前缀仍是 `page:<页>`，
 * 只认页的老代码（parsePosition、摘录分段）照样当成「第几页」。
 */
export interface PdfTextRange {
  startPage: number;
  start: number;
  endPage: number;
  end: number;
}

export function formatPdfRange(r: PdfTextRange): string {
  const tail = r.endPage === r.startPage ? `${r.end}` : `${r.endPage}:${r.end}`;
  return `page:${r.startPage}:${r.start}-${tail}`;
}

/** 认不出字区间（老的整页 `page:N`、别的格式）返回 null */
export function parsePdfRange(position: string): PdfTextRange | null {
  const m = /^page:(\d+):(\d+)-(?:(\d+):)?(\d+)$/.exec(position);
  if (!m) return null;
  const startPage = Number(m[1]);
  const endPage = m[3] ? Number(m[3]) : startPage;
  const range = { startPage, start: Number(m[2]), endPage, end: Number(m[4]) };
  if (startPage < 1 || endPage < startPage || (endPage === startPage && range.end <= range.start)) return null;
  return range;
}

export function formatParaPosition(para: number): string {
  return `para:${para}`;
}

/**
 * 嵌入模式：阅读器装在别的屏里（主题工作区的「原文」标签、专注态、未归类的阅读壳），不占整屏。
 * 不进沉浸、Esc 不离开这一屏；书名之外的信息（作者 · 格式 · 所在主题）与目录 / 设置 / 专注三枚图标在正文上方的一行文档头里。
 */
export interface ReaderEmbedded {
  /** 正处于专注态（整屏阅读）：文档头的 ⤢ 是按下态，Esc 链用完阅读器自己的东西后退出专注 */
  focused?: boolean;
  /** 文档头的 ⤢：进 / 出专注态 */
  onToggleFocus: () => void;
  /** 所在的主题工作区（主题 rel）：给了，文档头在书不属于它时出「放进「主题」」，属于它时这枚 chip 排第一、实底 */
  topicRel?: string;
  /** 文档头里的所在主题 chip：打开那个主题；不给则 chip 只显示不可点 */
  onOpenTopic?: (rel: string) => void;
  /** 阅读区右上角那组图标最前面再挂的东西（订阅里外刊一期的「收录 ⌄」） */
  cornerTools?: ReactNode;
}
