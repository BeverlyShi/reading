import { ChevronLeft, List, Settings2, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { SettingsContent } from '@/components/SettingsContent';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { ReaderViewProps } from '../viewTypes';

/** EPUB 顶栏：返回 / 目录 / 研究助手 / 设置 / 关闭。 */
export function EpubTopBar({ vm }: ReaderViewProps) {
  const { embedded, trafficLightInset, theme, themeBg, themeFg, glassIconStyle } = vm;
  // 研究助手开关：面板已是全局浮层，顶栏这枚按钮只切开合
  const toggleAgent = useAgentShellStore(s => s.togglePanel);
  const titleCenterNode = (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{vm.book.title}</span>
  );

  return (
    <div
      {...(embedded ? {} : { 'data-tauri-drag-region': true })}
      className={cn(
        'h-11 flex items-center relative shrink-0 border-b border-border/40 pr-3 gap-2 select-none',
        'transition-all duration-300 ease-in-out overflow-hidden',
        // 侧栏收起时主舞台顶到窗口左上角，最左那枚按钮要排到 macOS 红绿灯右侧
        trafficLightInset ? 'pl-12' : 'pl-3',
        theme === 'dark' && 'dark',
        vm.immersive && 'h-0 opacity-0 pointer-events-none'
      )}
      style={{ backgroundColor: themeBg }}
    >
      {/* 返回书架：仅独立全屏阅读。嵌入画布时冗余（右上 ✕ 已可关阅读，且目录树已退役），故隐藏 */}
      {!embedded && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          style={glassIconStyle}
          onClick={vm.onClose}
          title="返回书架"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
      )}

      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 shrink-0"
        style={glassIconStyle}
        data-toc-trigger
        onClick={() => { vm.setTocOpen(o => !o); vm.setSettingsOpen(false); }}
      >
        <List className="h-[15px] w-[15px]" />
      </Button>

      {!embedded && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          style={glassIconStyle}
          data-agent-trigger
          onClick={toggleAgent}
          title="研究助手"
        >
          <Sparkles className="h-[15px] w-[15px]" />
        </Button>
      )}

      <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
        {titleCenterNode}
      </div>

      <div className="absolute right-3 flex items-center gap-1">
        <Sheet
          open={vm.settingsOpen}
          onOpenChange={(open) => {
            vm.setSettingsOpen(open);
            if (open) vm.setTocOpen(false);
          }}
        >
          <SheetTrigger render={
            <Button variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle}>
              <Settings2 className="h-[15px] w-[15px]" />
            </Button>
          } />
          <SheetContent
            className={cn('backdrop-blur-2xl', theme === 'dark' && 'dark')}
            style={{ backgroundColor: `${themeBg}dd`, color: themeFg }}
          >
            <SettingsContent
              fontFamily={vm.fontFamily}
              fontSize={vm.fontSize}
              theme={theme}
              apiKeyDraft={vm.apiKeyDraft}
              proxyTokenDraft={vm.proxyTokenDraft}
              onFontFamily={vm.handleFontFamily}
              onFontSize={vm.handleFontSize}
              onTheme={vm.handleTheme}
              onApiKeyDraft={vm.setApiKeyDraft}
              onSaveApiKey={vm.handleSaveApiKey}
              onProxyTokenDraft={vm.setProxyTokenDraft}
              onSaveProxyToken={vm.handleSaveProxyToken}
            />
          </SheetContent>
        </Sheet>
        {/* BEV-270：嵌入态「✕ 关闭」= 收起整条侧边栏（画布全宽）。EPUB 设置保留（字体/主题刚需）。 */}
        {embedded && vm.onCloseSidebar && (
          <Button variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle} onClick={vm.onCloseSidebar} title="关闭（收起侧边栏）">
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
