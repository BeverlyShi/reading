import { List, Maximize2, Minimize2, Settings2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { SettingsContent } from '@/components/SettingsContent';
import type { ReaderViewProps } from '../viewTypes';

/** EPUB 顶栏：目录 / 标题 / 设置 / 放大缩小 / 关闭。 */
export function EpubTopBar({ vm }: ReaderViewProps) {
  const { trafficLightInset, theme, themeBg, themeFg, glassIconStyle } = vm;
  const titleCenterNode = (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{vm.book.title}</span>
  );

  return (
    <div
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
        {/* 放大 = 阅读栏铺满主体、盖住画布；再点一下（或 Esc）缩回阅读栏 */}
        {vm.onToggleMaximize && (
          <Button
            variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle}
            onClick={vm.onToggleMaximize}
            title={vm.maximized ? '缩小' : '放大'}
          >
            {vm.maximized ? <Minimize2 className="h-[15px] w-[15px]" /> : <Maximize2 className="h-[15px] w-[15px]" />}
          </Button>
        )}
        {/* 「✕ 关闭」= 收起整条阅读栏（画布全宽） */}
        <Button variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle} onClick={vm.onClose} title="关闭阅读栏">
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
