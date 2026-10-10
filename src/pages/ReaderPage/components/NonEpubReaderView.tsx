import { Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { SelectionOverlay } from './SelectionOverlay';
import { EmbeddedToolbar } from './EmbeddedToolbar';
import { ReaderDocHead } from './ReaderDocHead';
import type { ReaderViewProps } from '../viewTypes';

/**
 * PDF / 文章 / 纯文本分支。整屏时顶栏是 App 那条常驻的，本视图什么都不往它右侧投——
 * 文章的设置面板受控渲染在这儿，入口收在承载页的「···」→ 阅读设置。
 * 嵌入时设置进自己的顶部工具行；文档头（书名 + 作者 · 格式 · 所在主题）放进正文的滚动容器顶上，随正文滚走。
 */
export function NonEpubReaderView({ vm }: ReaderViewProps) {
  const { book, embedded } = vm;

  /* 文章的字体 / 字号设置：嵌入时自带齿轮，整屏时没有触发器（由 shell.settingsRef 开） */
  const articleSettings = book.format === 'article' && (
    <Sheet open={vm.settingsOpen} onOpenChange={vm.setSettingsOpen}>
      {embedded && (
        <SheetTrigger render={
          <Button variant="ghost" size="icon" className="size-7">
            <Settings2 className="size-3" />
          </Button>
        } />
      )}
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
          actions={articleSettings || undefined}
          onOpenFullScreen={vm.openFullScreen}
        />
      ) : (
        articleSettings || null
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
              header={embedded ? <ReaderDocHead book={book} embedded={embedded} className="px-2 pt-4" /> : undefined}
            />
          )}
          {book.format === 'article' && (
            <ArticleReader
              ref={vm.nonEpubReaderRef}
              book={book}
              settings={vm.readerSettings}
              onProgress={vm.handleNonEpubProgress}
              onSelect={vm.handleSelected}
              header={embedded ? <ReaderDocHead book={book} embedded={embedded} /> : undefined}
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
              <p className="text-[11px] tabular-nums leading-none mt-0.5 text-foreground/60">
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
