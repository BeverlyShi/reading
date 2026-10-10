import { useTranslation } from 'react-i18next';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { SelectionOverlay } from './SelectionOverlay';
import { ReaderDocHead } from './ReaderDocHead';
import type { ReaderViewProps } from '../viewTypes';

/**
 * PDF / 文章 / 纯文本分支。一行文档头（作者 · 格式 · 所在主题 + 设置 / 专注）钉在正文滚动容器上方，
 * 不随正文滚走；文章的设置面板受控渲染在这儿，入口是文档头的「阅读设置」。PDF / 纯文本没有设置、没有目录。
 */
export function NonEpubReaderView({ vm }: ReaderViewProps) {
  const { t } = useTranslation('reader');
  const { book, embedded } = vm;

  /* 文章的字体 / 字号设置：受控，由文档头的「阅读设置」打开 */
  const articleSettings = book.format === 'article' && (
    <Sheet open={vm.settingsOpen} onOpenChange={vm.setSettingsOpen}>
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
      <ReaderDocHead
        book={book}
        embedded={embedded}
        onOpenSettings={book.format === 'article' ? () => vm.setSettingsOpen(true) : undefined}
      />
      {articleSettings || null}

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

                  {t('pdf.pageN', { page: vm.nonEpubCurPage })}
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
