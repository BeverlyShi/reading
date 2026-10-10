/**
 * LegacyGroupsBanner — 书库里还留着合并前的旧分组时，主题区顶上的一条提示（照原型 home.js 的 P.banner）。
 */

import { History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Trans, useTranslation } from 'react-i18next';

export function LegacyGroupsBanner({ onPick, onDismiss }: {
  onPick: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation('topics');
  return (
    <div role="region" aria-label={t('legacyBanner.label')} className="mb-[22px] flex items-center gap-3 rounded-xl border border-primary/14 bg-primary/8 px-3.5 py-3 text-xs">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-primary">
        <History className="size-3.5" />
      </span>
      <div className="flex-1 leading-[1.55] text-foreground/80">
        <Trans t={t} i18nKey="legacyBanner.body" components={{ b: <b className="font-semibold text-foreground" /> }} />
      </div>
      <Button size="sm" onClick={onPick} className="h-7 rounded-md bg-primary/10 px-2.5 text-[11px] text-primary hover:bg-primary/16">{t('legacyBanner.pick')}</Button>
      <Button size="sm" variant="ghost" onClick={onDismiss} className="h-7 rounded-md px-2.5 text-[11px] text-foreground/70">{t('legacyBanner.later')}</Button>
    </div>
  );
}
