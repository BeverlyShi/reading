import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { getSiliconflowKey } from '@/services/embeddingService';
import { hasProviderKey } from '@/services/llm/llmClient';

/**
 * 首次启动引导（BYOK）：两把必填 Key 一把都没有时弹一次，告诉用户「这个 app 不带 AI 账号」。
 * 「看过」标记落 localStorage——settings 表没有通用 kv，而这只是个一次性提示，
 * 丢了大不了再弹一次（填上任意一把必填 Key 后也不再弹）。
 */
const SEEN_KEY = 'wenji.onboarding.keys.seen';

/** 必填两把 + 可选三把，与 ApiKeySettingsDialog 的说明同一口径 */
const REQUIRED_KEYS = ['deepseek', 'siliconflow'] as const;
const OPTIONAL_KEYS = ['dashscope', 'tavily', 'bocha'] as const;

export function OnboardingKeyDialog({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useTranslation('app');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (localStorage.getItem(SEEN_KEY) === '1') return;
    let cancelled = false;

    // 探测放在启动之后异步跑：读钥匙串要走 invoke，不该挡住首屏
    const check = async () => {
      const [deepseek, siliconflow] = await Promise.all([
        hasProviderKey('deepseek').catch(() => false),
        getSiliconflowKey().then(k => !!k).catch(() => false),
      ]);
      if (cancelled || deepseek || siliconflow) return;
      setOpen(true);
    };

    void check();
    return () => { cancelled = true; };
  }, []);

  const dismiss = () => {
    localStorage.setItem(SEEN_KEY, '1');
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) dismiss(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('onboarding.title')}</DialogTitle>
          <DialogDescription>
            {t('onboarding.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground">{t('onboarding.required')}</p>
            {REQUIRED_KEYS.map(k => (
              <div key={k} className="flex items-baseline gap-2">
                <span className="text-[11px] text-foreground">{t(`onboarding.providers.${k}.label`)}</span>
                <span className="text-[11px] text-muted-foreground">{t(`onboarding.providers.${k}.desc`)}</span>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground">{t('onboarding.optional')}</p>
            {OPTIONAL_KEYS.map(k => (
              <div key={k} className="flex items-baseline gap-2">
                <span className="text-[11px] text-foreground">{t(`onboarding.providers.${k}.label`)}</span>
                <span className="text-[11px] text-muted-foreground">{t(`onboarding.providers.${k}.desc`)}</span>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={dismiss}>{t('onboarding.later')}</Button>
          <Button onClick={() => { dismiss(); onOpenSettings(); }}>{t('onboarding.goToSettings')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
