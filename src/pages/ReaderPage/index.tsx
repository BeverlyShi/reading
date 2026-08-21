import { Button } from '@/components/ui/button';
import type { CanvasScope } from '@/services/canvasService';
import { useReaderPage } from './useReaderPage';
import { EpubReaderView } from './components/EpubReaderView';
import { NonEpubReaderView } from './components/NonEpubReaderView';

/**
 * 阅读器（EPUB / PDF / 文章 / 纯文本）。
 *
 * 阅读栏改版：独立整屏阅读路由已退役——本组件只在画布主壳 CanvasWorkspacePage 的
 * 阅读栏里渲染，尺寸一律撑满父容器（h-full）。全局助手环境与引用跳转由主壳统一发布。
 */
export function ReaderPage(props: {
  bookId: string;
  /** 阅读栏所在画布的范围：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  /** 关闭阅读栏 → 画布全宽（顶栏 ✕ 与 Esc 共用） */
  onClose: () => void;
  /** 放大态：阅读栏铺满主体、盖住画布 */
  maximized?: boolean;
  /** 顶栏放大 / 缩小（Esc 在放大态也走它） */
  onToggleMaximize?: () => void;
  /** 内容库侧栏收起：顶栏最左让开 macOS overlay 标题栏的红绿灯 */
  trafficLightInset?: boolean;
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
          <Button variant="ghost" size="sm" className="mt-2" onClick={vm.onClose}>关闭</Button>
        </div>
      </div>
    );
  }

  return <EpubReaderView vm={vm} />;
}
