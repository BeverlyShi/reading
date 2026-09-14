import { createPortal } from 'react-dom';
import { Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { BookInfoBar } from '@/components/materials/BookInfoBar';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { SelectionOverlay } from './SelectionOverlay';
import { EmbeddedToolbar } from './EmbeddedToolbar';
import type { ReaderViewProps } from '../viewTypes';

/**
 * PDF / 文章 / 纯文本分支。整屏时顶栏是 App 那条常驻的，本视图只有文章会往它右侧投一枚设置。
 * 嵌入时设置进自己的顶部工具行；资料信息条文章放正文顶部（随正文滚），其余放工具行左侧。
 */
export function NonEpubReaderView({ vm }: ReaderViewProps) {
  const { book, embedded } = vm;
  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);

  /* 文章的字体 / 字号设置。整屏阅读路由退役后这是唯一入口，故顶栏里也给。 */
  const articleSettings = book.format === 'article' && (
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
  );

  return (
    // 阅读栏：尺寸一律撑满父容器
    <div className="flex flex-col h-full bg-background text-foreground">
      {embedded ? (
        <EmbeddedToolbar
          info={book.format === 'article' ? undefined : <BookInfoBar book={book} variant="inline" />}
          actions={articleSettings || undefined}
          onOpenFullScreen={embedded.onOpenFullScreen}
        />
      ) : (
        topBarSlot && articleSettings && createPortal(articleSettings, topBarSlot)
      )}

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
              header={embedded ? <BookInfoBar book={book} className="mb-6" /> : undefined}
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
