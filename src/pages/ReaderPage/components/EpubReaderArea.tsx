import { ChevronLeft, ChevronRight } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { CoverLoading } from '@/components/CoverLoading';
import { ResizeOverlay } from '@/components/ResizeOverlay';
import { SelectionOverlay } from './SelectionOverlay';
import type { ReaderViewProps } from '../viewTypes';

/** 翻页钮只过渡透明度、位移与 visibility（visibility 在淡出结束时才切到 hidden）；减少动态效果时 100ms 且不位移 */
const EDGE_BTN_MOTION = 'transition-[opacity,translate,visibility] motion-reduce:transition-[opacity,visibility] motion-reduce:duration-100';

/** EPUB 阅读区：容器 / 感应条 / 翻页钮 / 遮罩 / 封面 / 选区弹层 / 信息条。 */
export function EpubReaderArea({ vm }: ReaderViewProps) {
  const { t } = useTranslation('reader');
  const { book, themeBg, glass, glassIconStyle, glassBarStyle, location, ready, immersive } = vm;
  // 沉浸模式下翻页钮一律当作隐藏（仍挂载，好播淡出）
  const leftShown = !immersive && vm.leftBtnVisible;
  const rightShown = !immersive && vm.rightBtnVisible;

  return (
    <div
      // 拖拽对话面板时给阅读区（含 epub iframe）禁用指针事件，让鼠标穿透回 window
      className={cn('relative overflow-hidden min-w-0 flex-1', vm.resizing && 'pointer-events-none')}
      style={{ backgroundColor: themeBg }}
      onMouseMove={e => {
        // 此事件仅在 host DOM 区域（sensing strips、进度条等）触发。
        // 左右按钮由左右 sensing strip 的 onMouseEnter/onMouseLeave 驱动，无需在此重复。
        const rect = e.currentTarget.getBoundingClientRect();
        const relY = (e.clientY - rect.top) / rect.height;
        if (relY > 0.72) vm.showNav(); else vm.scheduleHide();
      }}
      onMouseLeave={() => {
        vm.scheduleHide();
        // 鼠标离开整个阅读区域时立即隐藏左右按钮
        vm.hideLeftBtn();
        vm.hideRightBtn();
      }}
      ref={vm.readerAreaRef}
    >
      {/* Error */}
      {vm.error && vm.coverPhase === 'done' && (
        <div className="absolute inset-0 flex items-center justify-center z-10">
          <span className="text-ui text-destructive">{t('loadFailed', { error: vm.error })}</span>
        </div>
      )}

      {/* epubjs container — inset 60px on each side so the iframe never covers the
          left/right sensing strips.  bottom-[60px] reserves space for the floating
          info bar.  epubjs reads offsetWidth/offsetHeight from this element at
          renderTo() time, so layout and pagination are always within the visible area. */}
      {/* ready 后不写 visibility（留空继承），不能写 'visible'：子元素显式 visible 会反盖祖先的
          hidden——研究侧栏切 Tab 时正是用 visibility:hidden 收起非激活面板，写死 visible 会让
          epub 封面漏在大纲上。 */}
      <div
        ref={vm.containerRef}
        className="absolute top-0 left-[40px] right-[40px] bottom-[60px]"
        style={{ visibility: ready ? undefined : 'hidden' }}
      />

      {/* Bottom sensing strip: reliably triggers nav bar even when iframe captures mouse events.
          This works because the iframe stops at bottom-[60px] and never covers this strip. */}
      <div
        className="absolute bottom-0 left-0 right-0 z-[5]"
        style={{ height: '60px' }}
        onMouseEnter={vm.showNav}
        onMouseLeave={vm.scheduleHide}
      />

      {/* Left sensing strip: 60px wide pure host DOM column.
          The iframe starts at left-[60px], so this strip is never covered by the iframe.
          onMouseEnter/onMouseLeave are 100% reliable — same mechanism as the bottom strip. */}
      {!immersive && (
        <div
          className="absolute top-0 left-0 w-[40px] bottom-[60px] z-[5]"
          onMouseEnter={vm.showLeftBtn}
          onMouseLeave={vm.hideLeftBtn}
        />
      )}

      {/* Right sensing strip: mirror of the left strip. */}
      {!immersive && (
        <div
          className="absolute top-0 right-0 w-[40px] bottom-[60px] z-[5]"
          onMouseEnter={vm.showRightBtn}
          onMouseLeave={vm.hideRightBtn}
        />
      )}

      {/* Left edge page button — shown on hover, hidden in immersive mode.
          z-[15] > sensing strip z-[5], so the button is always clickable.
          沉浸模式不卸载：淡出 100ms 后 invisible（visibility 随过渡结束才切，退出 Tab 序列），退出沉浸再淡入 150ms。 */}
      <button
        className={cn(
          'absolute left-3 top-1/2 -translate-y-1/2 z-[15]',
          'flex items-center justify-center w-7 h-16 rounded-full',
          EDGE_BTN_MOTION,
          leftShown
            ? 'translate-x-0 pointer-events-auto duration-(--motion-micro) ease-(--ease-out)'
            : '-translate-x-1.5 pointer-events-none duration-(--motion-exit-micro) ease-(--ease-in)',
          // opacity: hidden=0, visible+disabled=30%, visible+enabled=100%
          !leftShown
            ? 'opacity-0'
            : (!ready || !!location?.atStart) ? 'opacity-30' : 'opacity-100',
          immersive && 'invisible',
        )}
        style={{ ...glassIconStyle, color: glass.text }}
        onClick={vm.goPrev}
        disabled={!ready || !!location?.atStart}
        onMouseEnter={vm.showLeftBtn}
        onMouseLeave={vm.hideLeftBtn}
        aria-label={t('epub.prevPage')}
        aria-hidden={immersive || undefined}
      >
        <ChevronLeft className="size-3.5" />
      </button>

      {/* Right edge page button — shown on hover, hidden in immersive mode.
          z-[15] > sensing strip z-[5], so the button is always clickable. 沉浸模式同左。 */}
      <button
        className={cn(
          'absolute right-3 top-1/2 -translate-y-1/2 z-[15]',
          'flex items-center justify-center w-7 h-16 rounded-full',
          EDGE_BTN_MOTION,
          rightShown
            ? 'translate-x-0 pointer-events-auto duration-(--motion-micro) ease-(--ease-out)'
            : 'translate-x-1.5 pointer-events-none duration-(--motion-exit-micro) ease-(--ease-in)',
          !rightShown
            ? 'opacity-0'
            : (!ready || !!location?.atEnd) ? 'opacity-30' : 'opacity-100',
          immersive && 'invisible',
        )}
        style={{ ...glassIconStyle, color: glass.text }}
        onClick={vm.goNext}
        disabled={!ready || !!location?.atEnd}
        onMouseEnter={vm.showRightBtn}
        onMouseLeave={vm.hideRightBtn}
        aria-label={t('epub.nextPage')}
        aria-hidden={immersive || undefined}
      >
        <ChevronRight className="size-3.5" />
      </button>

      {/* Resize blur overlay (Apple Books style, BEV-19) */}
      {ready && <ResizeOverlay isResizing={vm.isResizing} style={vm.resizeOverlay} />}
      {/* Cover loading screen */}
      {vm.coverPhase !== 'done' && (
        <CoverLoading
          title={book.title}
          author={book.author}
          coverData={book.coverData}
          phase={vm.coverPhase}
        />
      )}

      {/* Selection Action Bar + Translation bubble */}
      <SelectionOverlay vm={vm} sizeRef={vm.readerAreaRef} />

      {/* Floating info bar — chapter name + progress only, no page buttons */}
      <div
        className={cn(
          'absolute bottom-4 left-1/2 -translate-x-1/2 z-10',
          // 只过渡透明度与位移：进 300 / 退 200
          'transition-[opacity,translate] motion-reduce:duration-100',
          vm.navVisible
            ? 'opacity-100 translate-y-0 pointer-events-auto duration-(--motion-panel) ease-(--ease-out)'
            : 'opacity-0 translate-y-2 pointer-events-none duration-(--motion-exit-panel) ease-(--ease-in)'
        )}
        onMouseEnter={vm.showNav}
        onMouseLeave={vm.scheduleHide}
      >
        <div className="rounded-full px-4 py-1.5 text-center" style={{ ...glassBarStyle, color: glass.text }}>
          {vm.chapterLabel && (
            <p className="text-meta truncate max-w-[16rem] leading-none">
              {vm.chapterLabel}
            </p>
          )}
          <p className="text-meta tabular-nums leading-none mt-0.5 opacity-70">
            {location ? `${location.percentage}%` : '--'}
          </p>
        </div>
      </div>
    </div>
  );
}
