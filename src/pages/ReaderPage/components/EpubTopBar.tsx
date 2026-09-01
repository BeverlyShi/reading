import { List, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { Breadcrumb } from '@/components/Breadcrumb';
import { SettingsContent } from '@/components/SettingsContent';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 顶栏：目录 / 面包屑（书库 / 主题名 / 书名）/ 设置。
 * 文字颜色跟主题走——外层 EpubReaderView 把 themeFg 灌进了 --foreground。
 */
export function EpubTopBar({ vm }: ReaderViewProps) {
  const { shell, themeBg, themeFg, glassIconStyle } = vm;
  const { trafficLightInset } = shell;

  return (
    <div
      className={cn(
        'h-11 flex items-center shrink-0 border-b border-border/40 pr-3 gap-2 select-none',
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

      <Breadcrumb items={shell.breadcrumb} onBack={shell.onClose} className="flex-1" />

      <div className="flex items-center gap-1 shrink-0">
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
      </div>
    </div>
  );
}
