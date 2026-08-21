import { Button } from '@/components/ui/button';
import type { CanvasScope } from '@/services/canvasService';
import { useReaderPage } from './useReaderPage';
import { EpubReaderView } from './components/EpubReaderView';
import { NonEpubReaderView } from './components/NonEpubReaderView';

export function ReaderPage(props: {
  bookId: string;
  /**
   * 嵌入模式（BEV-190 / 阶段一）：作为画布主壳 CanvasWorkspacePage 的右侧阅读面板渲染。
   * 隐藏与画布主壳职责重叠的 UI；容器尺寸从 h-screen 改 h-full 适配父容器。
   * onClose 在嵌入模式下 = 返回目录树（回左栏侧边栏）。
   */
  embedded?: boolean;
  /** 嵌入模式下左栏对话的画布范围（BEV-190）：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  onClose: () => void;
  /** BEV-270：嵌入态右上「✕ 关闭」= 收起整条侧边栏 → 画布全宽（与 onClose 返回目录区分） */
  onCloseSidebar?: () => void;
  /** 全屏态且侧栏收起：顶栏最左让开 macOS overlay 标题栏的红绿灯 */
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
          <Button variant="ghost" size="sm" className="mt-2" onClick={vm.onClose}>返回书架</Button>
        </div>
      </div>
    );
  }

  return <EpubReaderView vm={vm} />;
}
