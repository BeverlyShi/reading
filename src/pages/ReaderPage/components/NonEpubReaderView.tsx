import { useTranslation } from 'react-i18next';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { ExternalLink } from '@/components/ui/icons';
import { CHIP_LINK } from '@/components/wiki/docLayout';
import { openUrl } from '@/platform';
import { MOTION, usePresence } from '@/lib/motion';
import type { Book } from '@/types/book';
import { ReaderCornerTools } from './ReaderDocHead';
import { SelectionOverlay } from './SelectionOverlay';
import { NotesPanel } from './highlights/NotesPanel';
import type { ReaderViewProps } from '../viewTypes';

/** 原链接显示成站点名（去掉 www.）；解析不了就原样 */
function siteLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** 文章页头的元信息行：作者 + 原链接（点开用系统浏览器），照总结页的 DOC_META 摆法 */
function ArticleMeta({ book }: { book: Book }) {
  const { t } = useTranslation('reader');
  const sourceUrl = book.sourceUrl;
  if (!book.author && !sourceUrl) return null;
  return (
    <>
      {book.author && <span className="text-meta text-muted-foreground">{book.author}</span>}
      {sourceUrl && (
        <button
          type="button"
          title={sourceUrl}
          aria-label={t('article.openSource')}
          className={CHIP_LINK}
          onClick={() => { void openUrl(sourceUrl).catch(() => {}); }}
        >
          <ExternalLink aria-hidden="true" className="size-2.5" />
          <span className="truncate">{siteLabel(sourceUrl)}</span>
        </button>
      )}
    </>
  );
}

/**
 * PDF / 文章 / 纯文本分支。没有文档头。
 * 文章打开就是一张页面：页面名 + 元信息 + 正文，排版与总结页一致，没有字体设置与进度胶囊（进度照记，只是不显示）。
 * 文章与 PDF 上能高亮、写笔记：文章右上角、PDF 工具栏上的「笔记」打开这本的全部高亮与笔记。
 * PDF 保留页码 / 进度胶囊。
 */
export function NonEpubReaderView({ vm }: ReaderViewProps) {
  const { t } = useTranslation('reader');
  const { book, highlights: hl } = vm;
  // 笔记面板收起时多挂 100ms 播退场
  const notes = usePresence(hl.panelOpen, MOTION.exitMicro);

  return (
    // 阅读栏：尺寸一律撑满父容器
    <div className="flex flex-col h-full bg-background text-foreground">
      {/* ── Content area ───────────────────────────────────────────────── */}
      <div
        ref={vm.contentAreaRef}
        className="relative flex flex-1 min-h-0 overflow-hidden"
        // 点空白收起划选操作条 / 「引用到…」菜单 / 翻译气泡（同订阅正文与 EPUB）：它们自己拦了 mousedown，
        // 点它们不会关；按下即关旧的，松开新选区再弹
        onMouseDown={() => { if (vm.bubble.visible || vm.bubble.showActionBar) vm.closeBubble(); }}
      >
        {/* PDF 没有目录 / 设置图标；外刊一期（PDF 兜底）的「收录 ⌄」照样挂在右上角 */}
        {book.format === 'pdf' && <ReaderCornerTools extra={vm.embedded.cornerTools} />}
        {book.format === 'article' && hl.supported && (
          <ReaderCornerTools notes={{ open: hl.panelOpen, count: hl.highlights.length, onToggle: () => hl.setPanelOpen(open => !open) }} />
        )}
        {notes.mounted && <NotesPanel state={notes.state} highlights={hl.highlights} onSelect={hl.reveal} onClose={() => hl.setPanelOpen(false)} />}
        <div className="min-w-0 overflow-hidden relative flex-1">
          {book.format === 'pdf' && (
            <PdfReader
              ref={vm.nonEpubReaderRef}
              book={book}
              onProgress={vm.handleNonEpubProgress}
              onSelect={vm.handleSelected}
              highlights={hl.supported ? hl.highlights : undefined}
              activeHighlightId={hl.card?.id}
              onHighlightClick={hl.openMenu}
              onNoteMarkerClick={hl.openNote}
              // PDF 有自己的工具栏，「笔记 N」放在那一排，不再浮一组右上角图标（会压住查找按钮）
              notes={hl.supported ? { open: hl.panelOpen, count: hl.highlights.length, onToggle: () => hl.setPanelOpen(open => !open) } : undefined}
            />
          )}
          {book.format === 'article' && (
            <ArticleReader
              ref={vm.nonEpubReaderRef}
              book={book}
              title={book.title}
              meta={<ArticleMeta book={book} />}
              onProgress={vm.handleNonEpubProgress}
              onSelect={vm.handleSelected}
              highlights={hl.highlights}
              activeHighlightId={hl.card?.id}
              onHighlightClick={hl.openMenu}
              onNoteMarkerClick={hl.openNote}
            />
          )}
          {book.format !== 'pdf' && book.format !== 'article' && (
            <PlainTextReader book={book} />
          )}

          {/* Progress pill：只给 PDF / 纯文本，文章是页面不出 */}
          {book.format !== 'article' && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
              <div className="rounded-full px-4 py-1.5 text-center bg-background/80 backdrop-blur-sm border border-border-soft shadow-sm">
                {book.format === 'pdf' && vm.nonEpubCurPage > 0 && (
                  <p className="text-meta truncate max-w-[16rem] leading-none text-fg-2">
                    {t('pdf.pageN', { page: vm.nonEpubCurPage })}
                  </p>
                )}
                <p className="text-meta tabular-nums leading-none mt-0.5 text-muted-foreground">
                  {vm.nonEpubProgress > 0 ? `${vm.nonEpubProgress}%` : '--'}
                </p>
              </div>
            </div>
          )}

          {/* Selection action bar + Translation bubble */}
          <SelectionOverlay vm={vm} sizeRef={vm.contentAreaRef} />

        </div>
      </div>
    </div>
  );
}
