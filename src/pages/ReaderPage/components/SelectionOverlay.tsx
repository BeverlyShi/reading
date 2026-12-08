import { useEffect, useState, type RefObject } from 'react';
import type { JSONContent } from '@tiptap/react';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { TranslationBubble } from '@/components/TranslationBubble';
import { CiteMenu } from '@/components/wiki/CiteMenu';
import { bookTabRel } from '@/components/wiki/DocCard';
import { bookExcerptBlock } from '@/services/wiki/refClipboard';
import { citeIntoSession } from '@/services/wiki/citeTo';
import { bookShortId } from '@reading/core/tools';
import { aiCompanionAvailable, askAiAbout } from '@/services/aiCompanion';
import { getReaderWidth, getReaderHeight } from '../helpers';
import { HighlightCard } from './highlights/HighlightCard';
import type { ReaderViewModel } from '../viewTypes';

/** 「引用到…」菜单的宽度：照它算左右钳位 */
const CITE_MENU_W = 280;

/**
 * 选区操作条 + 翻译气泡 + 高亮的浮条 / 笔记卡片（EPUB / 非 EPUB 两分支共用）。
 * sizeRef 指向用于测量弹层定位边界的容器（epub=阅读区，非 epub=内容区）。
 *
 * 「引用」排第一：选中的原文裹成引用块（出处 = 这本书 + 选区位置）。正在引用选取态（右栏亮着光环）
 * 就直接插进正在写的那篇总结；否则在操作条下方展开「引用到…」菜单（本主题的总结 / 新建总结并引用）。
 * 能画高亮的（文章 / EPUB）给「高亮」「笔记」，高亮本身就记进摘录页；画不了的给「摘录」。
 */
export function SelectionOverlay({ vm, sizeRef }: { vm: ReaderViewModel; sizeRef: RefObject<HTMLDivElement | null> }) {
  const containerWidth  = getReaderWidth(sizeRef.current);
  const containerHeight = getReaderHeight(sizeRef.current);
  const { book, bubble, closeBubble, embedded, highlights } = vm;
  /** 菜单开着时要落下去的那块；换了选区就收起 */
  const [citeNode, setCiteNode] = useState<JSONContent | null>(null);
  useEffect(() => { setCiteNode(null); }, [bubble.selectedText, bubble.showActionBar]);

  const cite = () => {
    if (!book || !bubble.selectedText?.trim()) return;
    const node = bookExcerptBlock(book.id, bubble.cfiRange || null, bubble.selectedText);
    if (citeIntoSession(node, bookTabRel(book.id))) {
      closeBubble();
      return;
    }
    setCiteNode(current => (current ? null : node));
  };

  // AI 伴读：选中的这段连同这本书交给助手（short_id 让它能读全文）
  const askAi = aiCompanionAvailable() && book ? () => {
    if (askAiAbout(bubble.selectedText ?? '', { kind: 'book', title: book.title, short_id: bookShortId(book.id), ...(book.relPath ? { path: book.relPath } : {}) })) closeBubble();
  } : undefined;

  const menuLeft = Math.max(8, Math.min(bubble.x - CITE_MENU_W / 2, containerWidth - CITE_MENU_W - 8));

  return (
    <>
      {/* Selection Action Bar：选区稳定后弹出，用户主动点击才触发翻译/收藏 */}
      {bubble.showActionBar && (
        <SelectionActionBar
          x={bubble.x}
          y={bubble.y}
          yBottom={bubble.yBottom}
          containerWidth={containerWidth}
          containerHeight={containerHeight}
          onCite={cite}
          onHighlight={highlights.supported ? highlights.highlightSelection : undefined}
          onNote={highlights.supported ? highlights.noteSelection : undefined}
          onTranslate={vm.handleActionBarTranslate}
          onSave={highlights.supported ? undefined : vm.handleActionBarSave}
          onCopy={vm.handleActionBarCopy}
          onAskAi={askAi}
        />
      )}

      {bubble.showActionBar && citeNode && (
        <CiteMenu
          node={citeNode}
          topicRel={embedded.topicRel}
          onDone={() => { setCiteNode(null); closeBubble(); }}
          className="absolute z-30"
          style={{ left: menuLeft, top: bubble.yBottom + 8 }}
        />
      )}

      {highlights.supported && <HighlightCard hl={highlights} containerRef={sizeRef} />}

      {/* Translation bubble */}
      <TranslationBubble
        bubble={bubble}
        containerWidth={containerWidth}
        containerHeight={containerHeight}
        onSave={vm.handleSaveTranslation}
        onClose={vm.closeBubble}
        onRetry={vm.handleRetryTranslation}
      />
    </>
  );
}
