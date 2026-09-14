import { List, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 在 App 统一顶栏右侧的动作：整屏只剩目录（设置收进了承载页的「···」→ 阅读设置，
 * 面板本体由 EpubSettingsSheet 受控渲染）；嵌入模式动作行在阅读器自己的顶部工具行里，目录与设置都给，
 * 两者互斥（开一个关另一个）。面包屑 / 返回不归这里管。
 */
export function EpubTopBarActions({ vm }: ReaderViewProps) {
  const glassIconStyle = vm.embedded ? undefined : vm.glassIconStyle;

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

      {vm.embedded && <EpubSettingsSheet vm={vm} withTrigger />}
    </>
  );
}

/** EPUB 设置抽屉。整屏时没有触发器（受控，从「···」开），嵌入时自带那枚齿轮 */
export function EpubSettingsSheet({ vm, withTrigger }: ReaderViewProps & { withTrigger?: boolean }) {
  const { themeBg, themeFg } = vm;

  return (
    <Sheet
      open={vm.settingsOpen}
      onOpenChange={(open) => {
        vm.setSettingsOpen(open);
        if (open) vm.setTocOpen(false);
      }}
    >
      {withTrigger && (
        <SheetTrigger render={
          <Button variant="ghost" size="icon" className="h-7 w-7" style={vm.embedded ? undefined : vm.glassIconStyle}>
            <Settings2 className="h-[15px] w-[15px]" />
          </Button>
        } />
      )}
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
