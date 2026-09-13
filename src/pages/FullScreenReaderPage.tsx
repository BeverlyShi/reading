/**
 * FullScreenReaderPage — 整屏阅读（阅读器三栏 · 批 2）
 *
 * 宽屏是三栏：左边「相关知识」可收起，右边是阅读区——浏览器式标签页，第一个标签恒是正文
 * （钉住、关不掉、永远在首位），左栏点开的知识页在同一个阅读区里开成新标签，与主题工作台同构。
 * 这一批不开分栏（TabStrip 传 split=false、不接拖拽），分栏留到 EPUB 重新分页验证之后。
 *
 * **正文那棵子树始终挂载，切标签只改可见性**：EPUB / PDF 重挂会丢阅读位置、重新分页。
 * 沉浸模式下左栏与标签条一起隐去，并在渲染层强制显示正文——标签条一藏，屏幕上留着知识页
 * 就没有任何切回正文的入口了；退出沉浸自然回到原来激活的那个标签，状态本身不动。
 *
 * 窄屏（<1024px）不启用标签页：退回正文 + 右侧 ReaderKnowledgePanel 的老版面。
 * 面包屑由 App 的统一顶栏按导航状态算；本页把返回动作交给 ReaderShell。
 */

import { useCallback, useMemo, useState } from 'react';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { ReaderKnowledgePanel } from '@/components/wiki/ReaderKnowledgePanel';
import { ReaderSidePanel, loadSideCollapsed, saveSideCollapsed } from '@/components/wiki/ReaderSidePanel';
import { PeekColumn } from '@/components/wiki/PeekColumn';
import { TabStrip } from '@/components/wiki/TabStrip';
import { usePageTabs } from '@/components/wiki/usePageTabs';
import { mainPane, type PageTab } from '@/components/wiki/pageTabs';
import type { PeekOpenOptions } from '@/components/wiki/peekContext';
import { buildNameIndex } from '@/services/wiki/pageView';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import type { ReaderShell } from '@/types/reader';

export function FullScreenReaderPage({ bookId, onBack, onOpenPage }: {
  bookId: string;
  onBack: () => void;
  onOpenPage: (rel: string) => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const { index } = useWikiIndex();
  const immersive = useAppTopBarStore(s => s.immersive);
  const names = useMemo(() => buildNameIndex(index), [index]);
  const [collapsed, setCollapsed] = useState(loadSideCollapsed);

  // 整屏阅读的外壳能力：返回钮（顶栏那枚归 App）与 Esc 共用同一个动作
  const shell = useMemo<ReaderShell>(() => ({ onClose: onBack }), [onBack]);

  // 正文不是 wiki 页，拿一个哨兵 rel 占 main 标签那一格
  const bookRel = `book:${bookId}`;
  // 恢复标签时拿它筛掉删掉/改名的页面；哨兵 rel 必须认，否则 usePageTabs 那道门禁会一直挡着不读盘
  const pageExists = useCallback((rel: string) => rel === bookRel || index.byRel.has(rel), [bookRel, index]);
  const tabs = usePageTabs(bookRel, { storageKey: `readerTabs:${bookId}`, pageExists });
  const { state, dispatch } = tabs;
  // 本批不分栏，只有一栏
  const pane = mainPane(state);
  const openRels = new Set(pane.tabs.filter(tab => !tab.main).map(tab => tab.rel));

  const changeCollapsed = (value: boolean) => {
    setCollapsed(value);
    saveSideCollapsed(value);
  };

  /** 知识页正文里点了 wiki 链接：钉住的开新标签，没钉住的在本标签内换页；一律只读 */
  function openFrom(tab: PageTab, rel: string, opts?: PeekOpenOptions) {
    if (opts?.background || tab.pinned) {
      dispatch({ type: 'open', rel, readOnly: true, blockId: opts?.blockId, background: opts?.background, pane: pane.id });
    } else {
      dispatch({ type: 'navigate', tabId: tab.id, rel, blockId: opts?.blockId });
    }
  }

  const reader = book?.format === 'transcript'
    ? <TranscriptReaderPage key={bookId} bookId={bookId} />
    : <ReaderPage key={bookId} bookId={bookId} shell={shell} />;

  // 窄屏：退回正文 + 右侧相关知识栏的老版面
  if (!tabs.enabled) {
    return (
      <div className="relative flex h-full min-w-0 bg-background">
        <div className="min-w-0 flex-1">{reader}</div>
        <ReaderKnowledgePanel key={bookId} bookId={bookId} onOpenPage={onOpenPage} />
      </div>
    );
  }

  // 沉浸只在渲染层强制显示正文：状态不动，退出后还回到原来激活的标签
  const activeId = immersive ? (pane.tabs.find(tab => tab.main)?.id ?? pane.activeId) : pane.activeId;

  return (
    <div className="flex h-full min-w-0 bg-background">
      {!immersive && (
        <ReaderSidePanel
          key={bookId}
          bookId={bookId}
          collapsed={collapsed}
          onCollapsedChange={changeCollapsed}
          onOpenPage={rel => tabs.openPeek(rel, { readOnly: true })}
          openRels={openRels}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 阅读区不套栏卡片：正文是主体，标签条直接压在内容上方，不白吃正文宽度 */}
        {!immersive && (
          <TabStrip
            pane={pane}
            index={index}
            mainTitle={book?.title ?? '正文'}
            drag={null}
            split={false}
            allowSplit={false}
            onActivate={tabId => dispatch({ type: 'activate', pane: pane.id, tabId })}
            onClose={tabId => dispatch({ type: 'close', tabId })}
            onCloseOthers={tabId => dispatch({ type: 'closeOthers', tabId })}
            onCloseRight={tabId => dispatch({ type: 'closeRight', tabId })}
            onTogglePin={tabId => dispatch({ type: 'togglePin', tabId })}
            onSplit={() => {}}
            onOpenPage={onOpenPage}
            onDragStart={() => {}}
            onBack={() => dispatch({ type: 'back', tabId: pane.activeId })}
            onForward={() => dispatch({ type: 'forward', tabId: pane.activeId })}
          />
        )}
        <div className="min-h-0 flex-1">
          {pane.tabs.map(tab => (
            <div key={tab.id} hidden={tab.id !== activeId} className="h-full">
              {tab.main ? reader : (
                <PeekColumn
                  rel={tab.rel}
                  page={index.byRel.get(tab.rel)}
                  names={names}
                  readOnly
                  locate={state.anchor?.rel === tab.rel
                    ? { blockId: state.anchor.blockId, seq: state.anchor.seq }
                    : undefined}
                  onLocated={() => dispatch({ type: 'clearAnchor' })}
                  onOpenPeek={(target, opts) => openFrom(tab, target, opts)}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
