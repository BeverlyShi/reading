import { Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { Breadcrumb, breadcrumbHeaderPl } from '@/components/Breadcrumb';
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

  return (
    // 阅读栏：尺寸一律撑满父容器
    <div className="flex flex-col h-full bg-background text-foreground">
      {/* ── Top bar：面包屑（书库 / 主题名 / 书名）+ 设置 ───────────────── */}
      <div
        className={cn(
          'h-11 flex items-center shrink-0 pr-3 gap-2 select-none',
          // 侧栏收起时主舞台顶到窗口左上角，面包屑要排到 macOS 红绿灯右侧
          breadcrumbHeaderPl(trafficLightInset),
        )}
      >
        <Breadcrumb items={shell.breadcrumb} onBack={shell.onClose} className="flex-1" />
        <div className="flex items-center gap-1 shrink-0">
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
