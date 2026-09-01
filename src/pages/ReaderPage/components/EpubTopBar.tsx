import { ArrowLeft, List, Maximize2, Minimize2, PanelLeft, Settings2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { SettingsContent } from '@/components/SettingsContent';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 顶栏：目录 / 标题 / 贴回左栏 / 设置 / 放大缩小 / 关闭。
 * 整条顶栏同时是拖窗把手（按下即拖，贴边态越过阈值就变浮窗；按钮上按下不触发，见 shell 注释）。
 */
export function EpubTopBar({ vm }: ReaderViewProps) {
  const { shell, themeBg, themeFg, glassIconStyle } = vm;
  const { trafficLightInset } = shell;
  const titleCenterNode = (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{vm.book.title}</span>
  );

  return (
    <div
      onMouseDown={shell.onHeaderMouseDown}
      className={cn(
        'h-11 flex items-center relative shrink-0 border-b border-border/40 pr-3 gap-2 select-none',
        // 顶栏是拖窗把手：放大态没得拖（已经铺满），光标就别装了
        !shell.maximized && 'cursor-grab active:cursor-grabbing',
        'transition-all duration-300 ease-in-out overflow-hidden',
        // 侧栏收起时主舞台顶到窗口左上角，最左那枚按钮要排到 macOS 红绿灯右侧
        trafficLightInset ? 'pl-12' : 'pl-3',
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
        {/* 浮窗态才给「贴回左栏」：拖到左边缘吸附是另一条路，这里是按钮那条 */}
        {shell.floating && !shell.maximized && (
          <Button
            variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle}
            onClick={shell.onDockBack}
            title="贴回左栏"
          >
            <PanelLeft className="h-[15px] w-[15px]" />
          </Button>
        )}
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
            className="backdrop-blur-2xl"
            style={{ backgroundColor: `${themeBg}dd`, color: themeFg }}
          >
            <SettingsContent
              fontFamily={vm.fontFamily}
              fontSize={vm.fontSize}
              apiKeyDraft={vm.apiKeyDraft}
              proxyTokenDraft={vm.proxyTokenDraft}
              onFontFamily={vm.handleFontFamily}
              onFontSize={vm.handleFontSize}
              onApiKeyDraft={vm.setApiKeyDraft}
              onSaveApiKey={vm.handleSaveApiKey}
              onProxyTokenDraft={vm.setProxyTokenDraft}
              onSaveProxyToken={vm.handleSaveProxyToken}
            />
          </SheetContent>
        </Sheet>
        {/* 放大 = 阅读栏铺满主体、盖住画布；再点一下（或 Esc）缩回阅读栏 */}
        <Button
          variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle}
          onClick={shell.onToggleMaximize}
          title={shell.maximized ? '缩小' : '放大'}
        >
          {shell.maximized ? <Minimize2 className="h-[15px] w-[15px]" /> : <Maximize2 className="h-[15px] w-[15px]" />}
        </Button>
        {/* 「✕ 关闭」= 收起整条阅读栏（画布全宽）；整屏阅读走 back 表达，说清楚是「返回」 */}
        {shell.closeLabel === 'back' ? (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2" style={glassIconStyle} onClick={shell.onClose} title="返回">
            <ArrowLeft className="h-4 w-4" />
            返回
          </Button>
        ) : (
          <Button variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle} onClick={shell.onClose} title="关闭阅读栏">
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
