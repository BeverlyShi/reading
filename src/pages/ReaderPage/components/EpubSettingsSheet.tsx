import { Sheet, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import type { ReaderViewProps } from '../viewTypes';

/** EPUB 设置抽屉：受控、没有自己的触发器，由文档头的「阅读设置」打开；开它顺手关掉目录 */
export function EpubSettingsSheet({ vm }: ReaderViewProps) {
  const { themeBg, themeFg } = vm;

  return (
    <Sheet
      open={vm.settingsOpen}
      onOpenChange={(open) => {
        vm.setSettingsOpen(open);
        if (open) vm.setTocOpen(false);
      }}
    >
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
  );
}
