import { List, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 在 App 统一顶栏右侧的动作：目录与设置，两者互斥（开一个关另一个）。
 * 由 EpubReaderView portal 进顶栏的动作区（见 appTopBarStore），面包屑/返回不归这里管。
 */
export function EpubTopBarActions({ vm }: ReaderViewProps) {
  const { themeBg, themeFg, glassIconStyle } = vm;

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        style={glassIconStyle}
        data-toc-trigger
        onClick={() => { vm.setTocOpen(o => !o); vm.setSettingsOpen(false); }}
      >
        <List className="h-[15px] w-[15px]" />
      </Button>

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
    </>
  );
}
