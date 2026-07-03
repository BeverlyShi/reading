import type { RefObject } from 'react';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { TranslationBubble } from '@/components/TranslationBubble';
import { getReaderWidth, getReaderHeight } from '../helpers';
import type { ReaderViewModel } from '../viewTypes';

/**
 * 选区操作条 + 翻译气泡（EPUB / 非 EPUB 两分支共用）。
 * sizeRef 指向用于测量弹层定位边界的容器（epub=阅读区，非 epub=内容区）。
 */
export function SelectionOverlay({ vm, sizeRef }: { vm: ReaderViewModel; sizeRef: RefObject<HTMLDivElement | null> }) {
  const containerWidth  = getReaderWidth(sizeRef.current);
  const containerHeight = getReaderHeight(sizeRef.current);
  return (
    <>
      {/* Selection Action Bar：选区稳定后弹出，用户主动点击才触发翻译/收藏 */}
      {vm.bubble.showActionBar && (
        <SelectionActionBar
          x={vm.bubble.x}
          y={vm.bubble.y}
          yBottom={vm.bubble.yBottom}
          containerWidth={containerWidth}
          containerHeight={containerHeight}
          theme={vm.theme}
          onTranslate={vm.handleActionBarTranslate}
          onInspire={vm.embedded ? undefined : () => vm.handleInspire(vm.bubble.selectedText)}
          onSave={vm.handleActionBarSave}
        />
      )}

      {/* Translation bubble */}
      <TranslationBubble
        bubble={vm.bubble}
        containerWidth={containerWidth}
        containerHeight={containerHeight}
        onSave={vm.handleSaveTranslation}
        onClose={vm.closeBubble}
        onRetry={vm.handleRetryTranslation}
      />
    </>
  );
}
