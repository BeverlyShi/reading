import { Button } from '@/components/ui/button';
import type { CanvasScope } from '@/services/canvasService';
import type { ReaderShell } from '@/types/reader';
import { useReaderPage } from './useReaderPage';
import { EpubReaderView } from './components/EpubReaderView';
import { NonEpubReaderView } from './components/NonEpubReaderView';

/**
 * 阅读器（EPUB / PDF / 文章 / 纯文本）。
 *
 * 画布退役后只剩整屏一条路径：本组件由 FullScreenReaderPage 渲染，尺寸一律撑满父容器
 * （h-full），顶栏（面包屑 / 返回钮）归 App 那条统一顶栏，本组件只认外壳给的「怎么离开」。
 */
export function ReaderPage(props: {
  bookId: string;
  /** 阅读栏所在画布的范围：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  /** 阅读器外壳能力（离开这一屏）：上下文在承载页那边 */
  shell: ReaderShell;
  /** 正文是不是屏幕上当前这一页；false 时 Esc 让给标签页（默认 true） */
  active?: boolean;
}) {
  const vm = useReaderPage(props);

  // ── Edge cases ────────────────────────────────────────────────────────────
  if (vm.bookMissing) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <span className="text-muted-foreground text-sm">书籍不存在</span>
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
          <p className="text-sm text-muted-foreground">无法打开此书</p>
          <p className="text-xs text-muted-foreground/60">浏览器预览模式下，请在导入后立即打开</p>
          <Button variant="ghost" size="sm" className="mt-2" onClick={vm.shell.onClose}>返回</Button>
        </div>
      </div>
    );
  }

  return <EpubReaderView vm={vm} />;
}
