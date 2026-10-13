/**
 * ArticleSettingsSheet — 文章的阅读设置抽屉（字体 / 字号 + 两把 API Key），自己管草稿与存取。
 *
 * 资料阅读器的同一块面板由 useReaderPage 的 vm 喂（NonEpubReaderView）；订阅正文没有 vm，用这一只。
 * 字体字号写的是同一份 settingsStore.reader：订阅正文与资料阅读器读同一套设置。
 */

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { SettingsContent } from '@/components/SettingsContent';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTranslationStore } from '@/stores/translationStore';

export function ArticleSettingsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation('settings');
  const settings = useSettingsStore(s => s.reader);
  const updateSettings = useSettingsStore(s => s.update);
  const apiKey = useTranslationStore(s => s.apiKey);
  const setApiKey = useTranslationStore(s => s.setApiKey);
  const [apiKeyDraft, setApiKeyDraft] = useState(apiKey);
  const [proxyTokenDraft, setProxyTokenDraft] = useState('');

  useEffect(() => { setApiKeyDraft(apiKey); }, [apiKey]);
  useEffect(() => {
    if (!open) return;
    getSiliconflowKey().then(v => { if (v) setProxyTokenDraft(v); }).catch(() => {});
  }, [open]);

  const saveProxyToken = useCallback(async () => {
    try {
      await saveSiliconflowKey(proxyTokenDraft);
    } catch (e) {
      console.error('[feed] failed to save SiliconFlow API key:', e);
      toast.error(t('keychainSaveFailed'));
    }
  }, [proxyTokenDraft, t]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SettingsContent
          fontFamily={settings.fontFamily}
          fontSize={settings.fontSize}
          apiKeyDraft={apiKeyDraft}
          proxyTokenDraft={proxyTokenDraft}
          onFontFamily={f => updateSettings({ fontFamily: f })}
          onFontSize={s => updateSettings({ fontSize: s })}
          onApiKeyDraft={setApiKeyDraft}
          onSaveApiKey={() => {
            void setApiKey(apiKeyDraft);
            setTimeout(() => onOpenChange(false), 1000);
          }}
          onProxyTokenDraft={setProxyTokenDraft}
          onSaveProxyToken={() => void saveProxyToken()}
        />
      </SheetContent>
    </Sheet>
  );
}
