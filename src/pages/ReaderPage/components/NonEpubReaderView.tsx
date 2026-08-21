import { ChevronLeft, Settings2, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { SelectionOverlay } from './SelectionOverlay';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { ReaderViewProps } from '../viewTypes';

/** PDF / 文章 / 纯文本分支。 */
export function NonEpubReaderView({ vm }: ReaderViewProps) {
  const { book, embedded, trafficLightInset } = vm;
  // 研究助手开关：面板已是全局浮层，顶栏这枚按钮只切开合
  const toggleAgent = useAgentShellStore(s => s.togglePanel);
  const titleCenterNode = (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{book.title}</span>
  );

  return (
    // 界面重构 · 批1：全屏态也渲染在侧栏右侧的主舞台里，尺寸一律撑满父容器
    <div className="flex flex-col h-full bg-background text-foreground">
      {/* ── Top bar ────────────────────────────────────────────────────── */}
      <div
        {...(embedded ? {} : { 'data-tauri-drag-region': true })}
        className={cn(
          'h-11 flex items-center relative shrink-0 pr-3 gap-2 select-none',
          // 侧栏收起时主舞台顶到窗口左上角，最左那枚按钮要排到 macOS 红绿灯右侧
          trafficLightInset ? 'pl-12' : 'pl-3',
        )}
      >
        {/* 返回书架：仅独立全屏阅读。嵌入画布时冗余（右上 ✕ 已可关阅读，且目录树已退役），故隐藏 */}
        {!embedded && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            onClick={vm.onClose}
            title="返回书架"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        )}
        {!embedded && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            data-agent-trigger
            onClick={toggleAgent}
            title="研究助手"
          >
            <Sparkles className="h-[15px] w-[15px]" />
          </Button>
        )}
        <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
          {titleCenterNode}
        </div>
        <div className="absolute right-3 flex items-center gap-1">
          {/* BEV-270：嵌入态右上「✕ 关闭」= 收起整条侧边栏（画布全宽）。设置入口在嵌入态移除（文章）。 */}
          {embedded && vm.onCloseSidebar ? (
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={vm.onCloseSidebar} title="关闭（收起侧边栏）">
              <X className="h-4 w-4" />
            </Button>
          ) : book.format === 'article' && (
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
                  theme={vm.readerSettings.theme}
                  apiKeyDraft={vm.apiKeyDraft}
                  proxyTokenDraft={vm.proxyTokenDraft}
                  onFontFamily={f => vm.updateSettings({ fontFamily: f })}
                  onFontSize={s => vm.updateSettings({ fontSize: s })}
                  onTheme={t => vm.updateSettings({ theme: t })}
                  onApiKeyDraft={vm.setApiKeyDraft}
                  onSaveApiKey={vm.handleSaveApiKey}
                  onProxyTokenDraft={vm.setProxyTokenDraft}
                  onSaveProxyToken={vm.handleSaveProxyToken}
                />
              </SheetContent>
            </Sheet>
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
