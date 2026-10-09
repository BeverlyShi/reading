import type { RefObject } from 'react';

export interface ReaderHandle {
  /** 跳到某个位置；跳成了返回 true，位置不认或目标还没渲染出来返回 false（调用方可以过一会儿再试） */
  jumpTo(position: string): Promise<boolean>;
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

/** 阅读设置面板的遥控器：整屏阅读把它挂进外壳，「···」菜单里的「阅读设置」照它开面板 */
export interface ReaderSettingsHandle {
  open: () => void;
}

/**
 * 阅读器外壳能力——ReaderPage 与 TranscriptReaderPage 同款。
 * 顶栏（面包屑 / 返回钮 / 红绿灯让位）已收归 App 的统一顶栏（见 AppTopBar），
 * 阅读器这边只剩「怎么离开这一屏」这一件事：Esc 与打不开书时的兜底返回都走它。
 */
export interface ReaderShell {
  /** 返回来时那一屏 */
  onClose: () => void;
  /**
   * 整屏阅读的设置面板遥控器：阅读器整屏时不再往顶栏投设置图标，改由承载页的「···」菜单开，
   * 所以得把「打开设置」交出去。嵌入模式不用（设置按钮就在自己的工具行里）。
   */
  settingsRef?: RefObject<ReaderSettingsHandle | null>;
}

/**
 * 嵌入模式：阅读器装在别的屏里（主题工作区的「原文」标签），不占整屏。
 * 不进沉浸、Esc 不离开这一屏、工具按钮渲染在阅读器自己的顶部工具行里，书名与所在主题在正文上方的文档头里。
 */
export interface ReaderEmbedded {
  /** 工具行右端「整屏阅读」 */
  onOpenFullScreen: () => void;
  /** 所在的主题工作区（主题 rel）：给了，文档头在书不属于它时出「放进「主题」」 */
  topicRel?: string;
  /** 文档头里的所在主题 chip：打开那个主题；不给则 chip 只显示不可点 */
  onOpenTopic?: (rel: string) => void;
}
