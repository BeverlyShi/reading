/**
 * WorkspacePage — 三栏学习工作区外壳（B-1 mock）
 * 左 AI 对话 ｜ 中 书页 ｜ 右 画布；读书页 ↔ 看全景 折叠切换（看全景=中栏折叠、画布铺满）。
 * 顶栏：返回（回进入来源页）/ 目录 / 面包屑三态（不挂范围徽标）。
 * 复用：panelWidthStore + ResizeHandle + TocPanel。三栏内容为 mock，B-2 接真实组件/数据。
 */

import { useEffect, useState } from 'react';
import { ChevronLeft, List } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResizeHandle } from '@/components/ResizeHandle';
import { TocPanel } from '@/components/TocPanel';
import { usePanelWidthStore, PANEL_DEFAULT } from '@/stores/panelWidthStore';
import { useWorkspaceLayout } from '@/stores/workspaceMockStore';
import { WorkspaceBreadcrumb } from '@/components/Workspace/WorkspaceBreadcrumb';
import { WorkspaceChatMock } from '@/components/Workspace/WorkspaceChatMock';
import { MockBookPage } from '@/components/Workspace/MockBookPage';
import { WorkspaceCanvasMock } from '@/components/Workspace/WorkspaceCanvasMock';
import type { TocItem } from '@/types/book';

const MOCK_TOC: TocItem[] = [
  { id: '1', label: '1 · Are You Stuck on the Stress-Success Cycle?', href: 'ch1', subitems: [] },
  { id: '2', label: '2 · The Collapse of Our Attention', href: 'ch2', subitems: [] },
  { id: '3', label: '3 · Rewiring the Busy Brain', href: 'ch3', subitems: [] },
];

export function WorkspacePage({ onClose }: { onClose: () => void }) {
  const { view } = useWorkspaceLayout();
  const { leftWidth, rightWidth, loaded, load, setLeftWidth, setRightWidth, persist } = usePanelWidthStore();
  const [tocOpen, setTocOpen] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => { if (!loaded) void load(); }, [loaded, load]);

  const pano = view === 'pano';
  const transition = dragging ? '' : 'transition-[width,flex] duration-300 ease-out';

  return (
    <div className="fixed inset-0 flex flex-col bg-background select-none">
      {/* topbar */}
      <div data-tauri-drag-region className="h-11 shrink-0 border-b border-border flex items-center gap-2 px-3">
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="返回">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button
          data-toc-trigger
          variant="ghost"
          size="icon-sm"
          aria-label="目录"
          onClick={() => setTocOpen(o => !o)}
        >
          <List className="h-4 w-4" />
        </Button>
        <div className="ml-1 min-w-0">
          <WorkspaceBreadcrumb />
        </div>
      </div>

      {/* body：三栏 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左：AI 对话 */}
        <div className={`shrink-0 border-r border-border ${transition}`} style={{ width: leftWidth }}>
          <WorkspaceChatMock />
        </div>
        <ResizeHandle
          panel="left"
          width={leftWidth}
          onResize={setLeftWidth}
          onCommit={persist}
          onReset={() => { setLeftWidth(PANEL_DEFAULT); void persist(); }}
          onActiveChange={setDragging}
        />

        {/* 中：书页（看全景折叠为 0） */}
        <div className={`min-w-0 overflow-hidden border-r border-border ${transition} ${pano ? 'w-0 flex-none border-r-0' : 'flex-1'}`}>
          <MockBookPage />
        </div>

        {/* 右栏左侧手柄：只在读书页（右栏定宽）时可拖 */}
        {!pano && (
          <ResizeHandle
            panel="right"
            width={rightWidth}
            onResize={setRightWidth}
            onCommit={persist}
            onReset={() => { setRightWidth(PANEL_DEFAULT); void persist(); }}
            onActiveChange={setDragging}
          />
        )}

        {/* 右：画布（看全景铺满） */}
        <div className={`min-w-0 ${transition} ${pano ? 'flex-1' : 'shrink-0'}`} style={pano ? undefined : { width: rightWidth }}>
          <WorkspaceCanvasMock />
        </div>
      </div>

      {tocOpen && (
        <TocPanel
          toc={MOCK_TOC}
          activeHref="ch1"
          onSelect={() => { /* mock：跳章占位 */ }}
          onClose={() => setTocOpen(false)}
        />
      )}
    </div>
  );
}
