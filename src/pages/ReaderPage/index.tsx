import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import type { CanvasScope } from '@/services/canvasService';
import type { ReaderEmbedded, ReaderShell } from '@/types/reader';
import { useReaderPage } from './useReaderPage';
import { EpubReaderView } from './components/EpubReaderView';
import { NonEpubReaderView } from './components/NonEpubReaderView';

/**
 * 阅读器（EPUB / PDF / 文章 / 纯文本）。
 *
 * 两种装法，尺寸一律撑满父容器（h-full）：
 * - 整屏：FullScreenReaderPage 渲染，顶栏（面包屑 / 返回钮）归 App 那条统一顶栏，本组件只认外壳给的「怎么离开」。
 * - 嵌入（传 embedded）：装在主题工作区的标签里。不沉浸、Esc 不离开，工具按钮在自己的顶部工具行，书名与所在主题在正文上方的文档头（ReaderDocHead）。
 *
 * 整屏时设置面板没有自己的入口（顶栏不再投设置图标），开关交给外壳的 settingsRef——
 * 承载页的「···」菜单点「阅读设置」就是调它。
 */
export function ReaderPage(props: {
  bookId: string;
  /** 阅读栏所在画布的范围：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  /** 阅读器外壳能力（离开这一屏）：上下文在承载页那边 */
  shell: ReaderShell;
  /** 正文是不是屏幕上当前这一页；false 时 Esc 让给标签页（默认 true） */
  active?: boolean;
  /** 嵌入模式；不传 = 整屏阅读，行为照旧 */
  embedded?: ReaderEmbedded;
  /** 一次性指令：就绪后跳到这个位置（摘录页的「原文位置」、wiki 正文里的书角标），形状同 WikiEditor 的 locate */
  locate?: string;
  /** 跳完（或确定跳不了）回调，调用方据此清掉待跳转位置 */
  onLocated?: () => void;
}) {
  const vm = useReaderPage(props);

  // 整屏时把「打开设置」挂给外壳：面板本体照旧在各视图里渲染（受控，没有触发器）
  const settingsRef = props.shell.settingsRef;
  const { embedded, setSettingsOpen } = vm;
  useEffect(() => {
    if (!settingsRef || embedded) return;
    settingsRef.current = { open: () => setSettingsOpen(true) };
    return () => { settingsRef.current = null; };
  }, [settingsRef, embedded, setSettingsOpen]);

  // ── Edge cases ────────────────────────────────────────────────────────────
  if (vm.bookMissing) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <span className="text-muted-foreground text-[13px]">书籍不存在</span>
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
          <p className="text-[13px] text-muted-foreground">无法打开此书</p>
          <p className="text-[11px] text-muted-foreground/60">浏览器预览模式下，请在导入后立即打开</p>
          {/* 嵌入时没有「这一屏」可离开，返回钮不给 */}
          {!vm.embedded && (
            <Button variant="ghost" size="sm" className="mt-2" onClick={vm.shell.onClose}>返回</Button>
          )}
        </div>
      </div>
    );
  }

  return <EpubReaderView vm={vm} />;
}
