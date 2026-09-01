import { ArrowLeft, Maximize2, Minimize2, PanelLeft, Settings2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { SelectionOverlay } from './SelectionOverlay';
import type { ReaderViewProps } from '../viewTypes';

/** PDF / 文章 / 纯文本分支。 */
export function NonEpubReaderView({ vm }: ReaderViewProps) {
  const { book, shell } = vm;
  const { trafficLightInset } = shell;
  const titleCenterNode = (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{book.title}</span>
  );

  return (
    // 阅读栏：尺寸一律撑满父容器（画布工作台的阅读栏 / 放大后的主舞台都走这一套）
    <div className="flex flex-col h-full bg-background text-foreground">
      {/* ── Top bar ────────────────────────────────────────────────────── */}
      {/* 顶栏同时是拖窗把手：按下即拖，贴边态越过阈值就变浮窗 */}
      <div
        onMouseDown={shell.onHeaderMouseDown}
        className={cn(
          'h-11 flex items-center relative shrink-0 pr-3 gap-2 select-none',
          !shell.maximized && 'cursor-grab active:cursor-grabbing',
          // 侧栏收起时主舞台顶到窗口左上角，最左那枚按钮要排到 macOS 红绿灯右侧
          trafficLightInset ? 'pl-12' : 'pl-3',
        )}
      >
        <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
          {titleCenterNode}
        </div>
        <div className="absolute right-3 flex items-center gap-1">
          {/* 浮窗态才给「贴回左栏」：拖到左边缘吸附是另一条路，这里是按钮那条 */}
          {shell.floating && !shell.maximized && (
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={shell.onDockBack} title="贴回左栏">
              <PanelLeft className="h-[15px] w-[15px]" />
            </Button>
          )}
          {/* 文章的字体 / 字号设置。整屏阅读路由退役后这是唯一入口，故阅读栏里也给。 */}
          {book.format === 'article' && (
            <Sheet open={vm.settingsOpen} onOpenChange={vm.setSettingsOpen}>
              <SheetTrigger render={
                <Button variant="ghost" size="icon" className="h-7 w-7">
                  <Settings2 className="h-[15px] w-[15px]" />
                </Button>
              } />
              <SheetContent>
                <SettingsContent
                  fontFamily={vm.readerSettings.fontFamily}
                  fontSize={vm.readerSettings.fontSize}
                  apiKeyDraft={vm.apiKeyDraft}
                  proxyTokenDraft={vm.proxyTokenDraft}
                  onFontFamily={f => vm.updateSettings({ fontFamily: f })}
                  onFontSize={s => vm.updateSettings({ fontSize: s })}
                  onApiKeyDraft={vm.setApiKeyDraft}
                  onSaveApiKey={vm.handleSaveApiKey}
                  onProxyTokenDraft={vm.setProxyTokenDraft}
                  onSaveProxyToken={vm.handleSaveProxyToken}
                />
              </SheetContent>
            </Sheet>
          )}
          {/* 放大 = 阅读栏铺满主体、盖住画布；再点一下（或 Esc）缩回阅读栏 */}
          <Button
            variant="ghost" size="icon" className="h-7 w-7"
            onClick={shell.onToggleMaximize}
            title={shell.maximized ? '缩小' : '放大'}
          >
            {shell.maximized ? <Minimize2 className="h-[15px] w-[15px]" /> : <Maximize2 className="h-[15px] w-[15px]" />}
          </Button>
          {/* 「✕ 关闭」= 收起整条阅读栏（画布全宽）；整屏阅读走 back 表达，说清楚是「返回」 */}
          {shell.closeLabel === 'back' ? (
            <Button variant="ghost" size="sm" className="h-7 gap-1 px-2" onClick={shell.onClose} title="返回">
              <ArrowLeft className="h-4 w-4" />
              返回
            </Button>
          ) : (
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={shell.onClose} title="关闭阅读栏">
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* ── Content area ───────────────────────────────────────────────── */}
      <div ref={vm.contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        <div className="min-w-0 overflow-hidden relative flex-1">
          {book.format === 'pdf' && (
            <PdfReader
              ref={vm.nonEpubReaderRef}
              book={book}
              onProgress={vm.handleNonEpubProgress}
              onSelect={vm.handleSelected}
            />
          )}
          {book.format === 'article' && (
            <ArticleReader
              ref={vm.nonEpubReaderRef}
              book={book}
              settings={vm.readerSettings}
              onProgress={vm.handleNonEpubProgress}
              onSelect={vm.handleSelected}
            />
          )}
          {book.format !== 'pdf' && book.format !== 'article' && (
            <PlainTextReader book={book} />
          )}

          {/* Progress pill */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
            <div className="rounded-full px-4 py-1.5 text-center bg-background/80 backdrop-blur-sm border border-border/40 shadow-sm">
              {book.format === 'pdf' && vm.nonEpubCurPage > 0 && (
                <p className="text-[11px] truncate max-w-[16rem] leading-none text-foreground/70">
                  第 {vm.nonEpubCurPage} 页
                </p>
              )}
              <p className="text-xs tabular-nums leading-none mt-0.5 text-foreground/60">
                {vm.nonEpubProgress > 0 ? `${vm.nonEpubProgress}%` : '--'}
              </p>
            </div>
          </div>

          {/* Selection action bar + Translation bubble */}
          <SelectionOverlay vm={vm} sizeRef={vm.contentAreaRef} />

        </div>
      </div>
    </div>
  );
}
