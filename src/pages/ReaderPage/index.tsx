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
 * （h-full），摆放状态不归自己管（只认传进来的 ReaderShell）。
 */
export function ReaderPage(props: {
  bookId: string;
  /** 阅读栏所在画布的范围：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  /** 阅读栏外壳能力（形态 / 放大 / 拖窗把手 / 关闭）：状态在画布主壳那边 */
  shell: ReaderShell;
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
          <Button variant="ghost" size="sm" className="mt-2" onClick={vm.shell.onClose}>
            {vm.shell.closeLabel === 'back' ? '返回' : '关闭'}
          </Button>
        </div>
      </div>
    );
  }

  return <EpubReaderView vm={vm} />;
}
