import { useTranslation } from 'react-i18next';
import type { CanvasScope } from '@/services/canvasService';
import type { ReaderEmbedded } from '@/types/reader';
import { useReaderPage, type TransientBook } from './useReaderPage';
import { EpubReaderView } from './components/EpubReaderView';
import { NonEpubReaderView } from './components/NonEpubReaderView';

/**
 * 阅读器（EPUB / PDF / 文章 / 纯文本），尺寸一律撑满父容器（h-full）。
 *
 * 整屏阅读页已退役：阅读器只装在主题工作区的原文标签里（整屏阅读 = 主题页的专注态，同一个标签换外壳、
 * 阅读器不重挂），以及未归类原文的阅读壳（ReaderFocusPage）。不沉浸、Esc 不离开这一屏；
 * 正文上方没有文档头；EPUB 的目录 / 阅读设置是正文右上角浮着的图标（ReaderCornerTools），文章是一张页面（页面名 + 元信息 + 正文，同总结页），没有设置。
 */
export function ReaderPage(props: {
  bookId: string;
  /** 阅读栏所在画布的范围：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  /** 正文是不是屏幕上当前这一页；false 时 Esc 让给标签页（默认 true） */
  active?: boolean;
  /** 装在哪个屏里：所在主题、专注开关 */
  embedded: ReaderEmbedded;
  /** 一次性指令：就绪后跳到这个位置（摘录页的「原文位置」、wiki 正文里的书角标），形状同 WikiEditor 的 locate */
  locate?: string;
  /** 跳完（或确定跳不了）回调，调用方据此清掉待跳转位置 */
  onLocated?: () => void;
  /** 不在库里的书（订阅里外刊的一期）：书与文件来源直接给，只看不留痕，见 useReaderPage */
  transient?: TransientBook;
  /** 从这里开始读（epub 内的 href 或 CFI），盖过存下的进度 */
  startAt?: string;
  /** 读到哪了（每次翻页的起点 CFI） */
  onPositionChange?: (cfi: string) => void;
}) {
  const { t } = useTranslation('reader');
  const vm = useReaderPage(props);

  // ── Edge cases ────────────────────────────────────────────────────────────
  if (vm.bookMissing) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <span className="text-muted-foreground text-ui">{t('page.bookMissing')}</span>
      </div>
    );
  }

  if (vm.book.format !== 'epub') {
    return <NonEpubReaderView vm={vm} />;
  }

  if (!vm.source) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <div className="text-center space-y-2">
          <p className="text-ui text-muted-foreground">{t('page.cannotOpen')}</p>
          <p className="text-meta text-fg-4">{t('page.browserPreviewHint')}</p>
        </div>
      </div>
    );
  }

  return <EpubReaderView vm={vm} />;
}
